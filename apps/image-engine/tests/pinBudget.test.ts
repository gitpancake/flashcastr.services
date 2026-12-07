import { describe, expect, it } from "vitest";
import { DEFAULT_PIN_JOB_LEASE_MS, worstCasePinHandlerMs } from "../src/pinBudget.js";

describe("pin budget", () => {
  it("counts every download and pin attempt, backoff and jitter", () => {
    const downloadMs = 4 * 30_000 + (1000 + 2000 + 4000) + 3 * 1000;
    const pinMs = 2 * 20_000 + 2000 + 1000;

    expect(worstCasePinHandlerMs()).toBe(downloadMs + pinMs);
  });

  it("keeps the slowest handler run inside the default lease", () => {
    expect(worstCasePinHandlerMs()).toBeLessThan(DEFAULT_PIN_JOB_LEASE_MS);
  });
});
