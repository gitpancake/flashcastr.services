import { describe, expect, it } from "vitest";
import { backoffDelay } from "@flashcastr/resilience";
import { DEFAULT_PIN_JOB_LEASE_MS, PIN_JOB_BACKOFF, worstCasePinHandlerMs } from "../src/pinBudget.js";

describe("pin budget", () => {
  it("counts every download and pin attempt, backoff and jitter", () => {
    const downloadMs = 4 * 40_000 + (1000 + 2000 + 4000) + 3 * 1000;
    const pinMs = 2 * 20_000 + 2000 + 1000;

    expect(worstCasePinHandlerMs()).toBe(downloadMs + pinMs);
  });

  it("keeps the slowest handler run inside the default lease", () => {
    expect(worstCasePinHandlerMs()).toBeLessThan(DEFAULT_PIN_JOB_LEASE_MS);
  });
});

describe("pin job backoff", () => {
  it("keeps a lone job alive through a 20 minute outage that fails instantly", () => {
    const retriesBeforeDead = 9;
    let waitedMs = 0;
    for (let attempt = 1; attempt <= retriesBeforeDead; attempt++) {
      waitedMs += backoffDelay(attempt, PIN_JOB_BACKOFF.retryBaseDelayMs, PIN_JOB_BACKOFF.retryMaxDelayMs, 0);
    }

    expect(waitedMs).toBeGreaterThan(20 * 60_000);
  });
});
