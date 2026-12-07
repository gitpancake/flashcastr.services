import { config } from "dotenv";
config();

import { Cron } from "croner";
import { getPool, closePool, withTransaction, FlashcastrUsersDb, PostgresFlashesDb, FlashJobsDb } from "@flashcastr/database";
import { createMetricsRegistry, Counter, Gauge } from "@flashcastr/metrics";
import { runService } from "@flashcastr/runtime";
import { createLogger } from "@flashcastr/logger";
import { intEnv, optionalEnv } from "@flashcastr/config";
import SpaceInvadersAPI from "./space-invaders-api.js";
import { loadRegisteredPlayers } from "./users-loader.js";
import { loadRecentFlashIds } from "./seed-loader.js";
import { RecentFlashCache } from "./recent-flash-cache.js";
import { writeFlashBatch } from "./flash-writer.js";
import { FlashPoll } from "./flash-poll.js";

const log = createLogger("flash-engine");
const registry = createMetricsRegistry("flash-engine");

const flashesPublished = new Counter({
  name: "flash_engine_flashes_published_total",
  help: "Total new flashes written to Postgres",
  registers: [registry],
});

const apiCallsTotal = new Counter({
  name: "flash_engine_api_calls_total",
  help: "Total API calls to Space Invaders",
  labelNames: ["result"] as const,
  registers: [registry],
});

const lastFlashCount = new Gauge({
  name: "flash_engine_last_flash_count",
  help: "Last flash count from API",
  registers: [registry],
});

const parisFlashesFiltered = new Counter({
  name: "flash_engine_paris_flashes_filtered_total",
  help: "Paris flashes filtered (non-registered players)",
  registers: [registry],
});

const registeredPlayersGauge = new Gauge({
  name: "flash_engine_registered_players",
  help: "Current count of cached registered players",
  registers: [registry],
});

const usersRefreshedTotal = new Counter({
  name: "flash_engine_users_refreshed_total",
  help: "Times the registered players cache was refreshed from Postgres",
  registers: [registry],
});

const lastSuccessfulFetchTimestamp = new Gauge({
  name: "flash_engine_last_successful_fetch_timestamp_seconds",
  help: "Unix timestamp (seconds) of the last successful upstream fetch",
  registers: [registry],
});

const MAX_CACHE_SIZE = 10000;
const OFF_PEAK_MIN_INTERVAL_MS = intEnv("OFF_PEAK_MIN_INTERVAL_MS", 600000);
const USERS_REFRESH_SCHEDULE = "*/5 * * * *";
const USERS_REFRESH_INTERVAL_MS = 5 * 60_000;

const recentFlashCache = new RecentFlashCache(MAX_CACHE_SIZE);
let registeredPlayers = new Set<string>();
let registeredPlayersLoadedAt: number | null = null;

const api = new SpaceInvadersAPI();
const pool = getPool();
const usersDb = new FlashcastrUsersDb(pool);
const flashesDb = new PostgresFlashesDb(pool);
const flashJobsDb = new FlashJobsDb(pool);

let registeredPlayersRefresh: Promise<void> | null = null;

async function refreshRegisteredPlayers(): Promise<void> {
  if (registeredPlayersRefresh) return registeredPlayersRefresh;
  registeredPlayersRefresh = (async () => {
    registeredPlayers = await loadRegisteredPlayers(usersDb);
    registeredPlayersLoadedAt = Date.now();
    registeredPlayersGauge.set(registeredPlayers.size);
    usersRefreshedTotal.inc();
    log.info(`Refreshed registered players: ${registeredPlayers.size} from Postgres`);
  })().finally(() => {
    registeredPlayersRefresh = null;
  });
  return registeredPlayersRefresh;
}

const flashPoll = new FlashPoll({
  source: api,
  writeBatch: (flashes) => withTransaction(pool, (client) => writeFlashBatch(client, flashesDb, flashJobsDb, flashes)),
  recentFlashCache,
  registeredPlayers: {
    current: () => registeredPlayers,
    loadedAt: () => registeredPlayersLoadedAt,
    refresh: refreshRegisteredPlayers,
  },
  metrics: { apiCallsTotal, lastSuccessfulFetchTimestamp, lastFlashCount, parisFlashesFiltered, flashesPublished },
  log,
  offPeakMinIntervalMs: OFF_PEAK_MIN_INTERVAL_MS,
  registeredPlayersMaxAgeMs: USERS_REFRESH_INTERVAL_MS,
});

const schedule = optionalEnv("CRON_SCHEDULE", "*/5 * * * *");

function registeredPlayersHealth(): { status: "ok" | "degraded"; message: string } {
  if (registeredPlayersLoadedAt === null) {
    return { status: "degraded", message: `${registeredPlayers.size} cached, never loaded` };
  }
  const ageMs = Date.now() - registeredPlayersLoadedAt;
  const status = registeredPlayers.size > 0 ? "ok" : "degraded";
  return { status, message: `${registeredPlayers.size} cached, ${Math.round(ageMs / 1000)}s old` };
}

function sourcePollHealth(): { status: "ok" | "degraded"; message: string } {
  const { lastSuccessfulFetchAt } = flashPoll;
  if (lastSuccessfulFetchAt === null) {
    return { status: "degraded", message: "no successful fetch yet" };
  }
  const ageMs = Date.now() - lastSuccessfulFetchAt;
  const status = ageMs < 30 * 60_000 ? "ok" : "degraded";
  return { status, message: `last successful fetch ${Math.round(ageMs / 1000)}s ago` };
}

runService("flash-engine", {
  registry,
  metricsPort: intEnv("METRICS_PORT", 9090),
  healthChecks: {
    registeredPlayers: registeredPlayersHealth,
    sourcePoll: sourcePollHealth,
  },
  start: async (ctx) => {
    ctx.onShutdown("postgres", () => closePool());

    await refreshRegisteredPlayers();

    const seededFlashIds = await loadRecentFlashIds(flashesDb, MAX_CACHE_SIZE);
    recentFlashCache.seed(seededFlashIds);
    log.info(`seeded ${seededFlashIds.size} known flashes`);

    flashPoll.fetchAndPublish().catch((err) => log.error("Initial fetch failed:", err));

    const fetchJob = new Cron(schedule, { protect: true }, () => {
      flashPoll.fetchAndPublish().catch((err) => log.error("Scheduled fetch failed:", err));
    });
    const usersJob = new Cron(USERS_REFRESH_SCHEDULE, () => {
      refreshRegisteredPlayers().catch((err) => log.error("Periodic registered players refresh failed:", err));
    });
    ctx.onShutdown("cron", () => {
      fetchJob.stop();
      usersJob.stop();
    });

    log.info(`flash-engine polling on schedule "${schedule}"`);
  },
});
