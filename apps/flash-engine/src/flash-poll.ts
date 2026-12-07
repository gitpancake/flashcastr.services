import type { Counter, Gauge } from "@flashcastr/metrics";
import type { Logger } from "@flashcastr/logger";
import type { FlashInvaderFlash, FlashInvaderResponse } from "./space-invaders-api.js";
import type { RecentFlashCache } from "./recent-flash-cache.js";
import { shouldPoll } from "./poll-gate.js";

const PEAK_START_HOUR = 6;
const PEAK_END_HOUR = 23;
const PARIS_HOUR_FORMAT = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Paris", hour: "numeric", hourCycle: "h23" });

function parisHour(now = new Date()): number {
  return parseInt(PARIS_HOUR_FORMAT.format(now), 10);
}

function isPeakFlashTime(): boolean {
  const hour = parisHour();
  return hour >= PEAK_START_HOUR && hour < PEAK_END_HOUR;
}

export interface FlashPollDeps {
  source: { getFlashes(): Promise<FlashInvaderResponse> };
  writeBatch(flashes: FlashInvaderFlash[]): Promise<number[]>;
  recentFlashCache: RecentFlashCache;
  registeredPlayers: {
    current(): ReadonlySet<string>;
    loadedAt(): number | null;
    refresh(): Promise<void>;
  };
  metrics: {
    apiCallsTotal: Pick<Counter<"result">, "inc">;
    lastSuccessfulFetchTimestamp: Pick<Gauge, "set">;
    lastFlashCount: Pick<Gauge, "set">;
    parisFlashesFiltered: Pick<Counter, "inc">;
    flashesPublished: Pick<Counter, "inc">;
  };
  log: Pick<Logger, "info" | "warn" | "error" | "debug">;
  offPeakMinIntervalMs: number;
  registeredPlayersMaxAgeMs: number;
}

export class FlashPoll {
  private lastFlashCountValue: string | null = null;
  private consecutiveNoChanges = 0;
  private lastAttemptAt: number | null = null;
  private succeededAt: number | null = null;

  constructor(private readonly deps: FlashPollDeps) {}

  get lastSuccessfulFetchAt(): number | null {
    return this.succeededAt;
  }

  async fetchAndPublish(): Promise<void> {
    const { source, recentFlashCache, registeredPlayers, metrics, log, offPeakMinIntervalMs } = this.deps;
    const now = Date.now();
    const gate = shouldPoll({ now, lastAttemptAt: this.lastAttemptAt, isPeak: isPeakFlashTime(), offPeakMinIntervalMs });
    if (!gate.poll) {
      const secondsUntilEligible = gate.nextEligibleAt ? Math.ceil((gate.nextEligibleAt - now) / 1000) : 0;
      log.info(`Skipping run (${gate.reason}); next eligible poll in ${secondsUntilEligible}s`);
      return;
    }
    this.lastAttemptAt = now;

    let flashes;
    try {
      flashes = await source.getFlashes();
      metrics.apiCallsTotal.inc({ result: "success" });
      this.succeededAt = Date.now();
      metrics.lastSuccessfulFetchTimestamp.set(this.succeededAt / 1000);
    } catch (error) {
      metrics.apiCallsTotal.inc({ result: "error" });
      log.error("Failed to fetch flashes:", error);
      return;
    }

    if (!flashes.with_paris.length && !flashes.without_paris.length) {
      log.warn("No flashes returned from API");
      return;
    }

    const currentFlashCount = flashes.flash_count;
    if (currentFlashCount) metrics.lastFlashCount.set(parseInt(currentFlashCount, 10) || 0);

    if (this.shouldSkipUnchanged(currentFlashCount)) {
      log.debug(`Backoff skip (${this.consecutiveNoChanges} consecutive unchanged)`);
      return;
    }

    log.info(`Flash count changed: ${this.lastFlashCountValue} → ${currentFlashCount}`);
    this.consecutiveNoChanges = 0;
    this.lastFlashCountValue = currentFlashCount;

    let parisFilteredCount = 0;
    const eligibleFlashes: FlashInvaderFlash[] = [];

    for (const flash of flashes.without_paris) {
      if (recentFlashCache.has(flash.flash_id)) continue;
      eligibleFlashes.push(flash);
    }

    const loadedAt = registeredPlayers.loadedAt();
    const registeredPlayersStale = loadedAt === null || Date.now() - loadedAt >= this.deps.registeredPlayersMaxAgeMs;
    if (registeredPlayersStale) {
      await registeredPlayers.refresh().catch((err) => log.error("Failed to refresh registered players before filtering:", err));
    }

    for (const flash of flashes.with_paris) {
      if (recentFlashCache.has(flash.flash_id)) continue;

      if (!registeredPlayers.current().has(flash.player.toLowerCase())) {
        parisFilteredCount++;
        recentFlashCache.remember(flash.flash_id);
        continue;
      }

      eligibleFlashes.push(flash);
    }

    if (parisFilteredCount > 0) {
      metrics.parisFlashesFiltered.inc(parisFilteredCount);
      log.info(`Filtered ${parisFilteredCount} Paris flashes (non-registered players)`);
    }

    if (eligibleFlashes.length > 0) {
      await this.writeAndRememberBatch(eligibleFlashes);
    }
  }

  private shouldSkipUnchanged(currentFlashCount: string): boolean {
    if (this.lastFlashCountValue !== currentFlashCount) return false;
    this.consecutiveNoChanges++;
    const skipChance = Math.min(this.consecutiveNoChanges, 10) * 0.1;
    return Math.random() < skipChance;
  }

  // Postgres is the sole correctness mechanism here: recentFlashCache is pure
  // read-avoidance, so a batch is only remembered once its transaction commits.
  // A rolled-back transaction writes nothing, so the whole batch is retried on
  // the next poll instead of being silently dropped.
  private async writeAndRememberBatch(eligibleFlashes: FlashInvaderFlash[]): Promise<void> {
    const { writeBatch, recentFlashCache, metrics, log } = this.deps;
    let insertedFlashIds: number[];
    try {
      insertedFlashIds = await writeBatch(eligibleFlashes);
    } catch (err) {
      log.error(`Failed to write flash batch of ${eligibleFlashes.length}:`, err);
      return;
    }

    for (const flash of eligibleFlashes) {
      recentFlashCache.remember(flash.flash_id);
    }

    if (insertedFlashIds.length > 0) {
      metrics.flashesPublished.inc(insertedFlashIds.length);
      log.info(`Wrote ${insertedFlashIds.length} new flashes`);
    }
  }
}
