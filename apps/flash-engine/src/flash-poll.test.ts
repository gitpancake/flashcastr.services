import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlashPoll, type FlashPollDeps } from "./flash-poll.js";
import { RecentFlashCache } from "./recent-flash-cache.js";
import type { FlashInvaderFlash, FlashInvaderResponse } from "./space-invaders-api.js";

const PARIS_MIDDAY = new Date("2026-01-15T11:00:00Z");

function makeFlash(flashId: number, player = "player-one"): FlashInvaderFlash {
  return {
    flash_id: flashId,
    img: "https://example.com/img.png",
    city: "Paris",
    text: "flash text",
    player,
    timestamp: 1_700_000_000,
    flash_count: "1",
  };
}

function makeResponse(overrides: Partial<FlashInvaderResponse>): FlashInvaderResponse {
  return { flash_count: "100", player_count: "10", with_paris: [], without_paris: [], ...overrides };
}

function makeDeps(response: FlashInvaderResponse, registered: string[] = []) {
  return {
    source: { getFlashes: vi.fn().mockResolvedValue(response) },
    writeBatch: vi.fn(async (flashes: FlashInvaderFlash[]) => flashes.map((flash) => flash.flash_id)),
    recentFlashCache: new RecentFlashCache(100),
    registeredPlayers: {
      current: () => new Set(registered),
      loadedAt: (): number | null => Date.now(),
      refresh: vi.fn().mockResolvedValue(undefined),
    },
    metrics: {
      apiCallsTotal: { inc: vi.fn() },
      lastSuccessfulFetchTimestamp: { set: vi.fn() },
      lastFlashCount: { set: vi.fn() },
      parisFlashesFiltered: { inc: vi.fn() },
      flashesPublished: { inc: vi.fn() },
    },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    offPeakMinIntervalMs: 600_000,
    registeredPlayersMaxAgeMs: 300_000,
  } satisfies FlashPollDeps;
}

beforeEach(() => {
  vi.useFakeTimers({ now: PARIS_MIDDAY });
  vi.spyOn(Math, "random").mockReturnValue(0.99);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("FlashPoll", () => {
  it("does not remember a batch whose write failed, and writes it again on the next poll", async () => {
    const flash = makeFlash(111);
    const deps = makeDeps(makeResponse({ without_paris: [flash] }));
    deps.writeBatch.mockRejectedValueOnce(new Error("connection reset"));
    const poll = new FlashPoll(deps);

    await poll.fetchAndPublish();

    expect(deps.recentFlashCache.has(111)).toBe(false);
    expect(deps.metrics.flashesPublished.inc).not.toHaveBeenCalled();

    await poll.fetchAndPublish();

    expect(deps.writeBatch).toHaveBeenCalledTimes(2);
    expect(deps.writeBatch).toHaveBeenLastCalledWith([flash]);
    expect(deps.recentFlashCache.has(111)).toBe(true);
    expect(deps.metrics.flashesPublished.inc).toHaveBeenCalledWith(1);
  });

  it("writes only registered players' Paris flashes and remembers the filtered ones", async () => {
    const registeredParis = makeFlash(111, "Alice");
    const unregisteredParis = makeFlash(222, "stranger");
    const unregisteredElsewhere = makeFlash(333, "stranger");
    const deps = makeDeps(
      makeResponse({ with_paris: [registeredParis, unregisteredParis], without_paris: [unregisteredElsewhere] }),
      ["alice"]
    );

    await new FlashPoll(deps).fetchAndPublish();

    expect(deps.writeBatch).toHaveBeenCalledWith([unregisteredElsewhere, registeredParis]);
    expect(deps.recentFlashCache.has(222)).toBe(true);
    expect(deps.metrics.parisFlashesFiltered.inc).toHaveBeenCalledWith(1);
  });

  it("refreshes a stale player list before filtering Paris flashes", async () => {
    const flash = makeFlash(111, "newcomer");
    const deps = makeDeps(makeResponse({ with_paris: [flash] }));
    let players = new Set<string>();
    deps.registeredPlayers.current = () => players;
    deps.registeredPlayers.loadedAt = () => Date.now() - 300_000;
    deps.registeredPlayers.refresh.mockImplementation(async () => {
      await Promise.resolve();
      players = new Set(["newcomer"]);
    });

    await new FlashPoll(deps).fetchAndPublish();

    expect(deps.writeBatch).toHaveBeenCalledWith([flash]);
  });
});
