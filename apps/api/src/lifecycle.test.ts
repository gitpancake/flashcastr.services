import { afterEach, describe, expect, it, vi } from "vitest";

import { registerShutdownSteps } from "./lifecycle.js";

function register(stopApollo: () => Promise<unknown> = async () => {}) {
  const calls: string[] = [];
  const steps: { name: string; run: () => Promise<void> | void }[] = [];
  const query = vi.fn();
  const gaugeTimer = setInterval(query, 1000);
  const log = { info: vi.fn() };

  registerShutdownSteps((name, run) => steps.push({ name, run }), {
    apollo: {
      stop: async () => {
        calls.push("apollo");
        await stopApollo();
      },
    },
    gaugeTimer,
    bridge: { close: async () => void calls.push("bridge") },
    closePool: async () => void calls.push("pool"),
    log,
  });

  const shutdown = async () => {
    for (const step of [...steps].reverse()) await step.run();
  };

  return { steps, calls, query, log, shutdown };
}

describe("registerShutdownSteps", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("registers outermost-first, so the steps run in reverse", () => {
    vi.useFakeTimers();

    const { steps } = register();

    expect(steps.map((step) => step.name)).toEqual(["postgres", "subscription-bridge", "gauge-updates", "apollo"]);
  });

  it("stops Apollo, then the LISTEN client, then the pool, logging each step", async () => {
    vi.useFakeTimers();
    const { calls, log, shutdown } = register();

    await shutdown();

    expect(calls).toEqual(["apollo", "bridge", "pool"]);
    expect(log.info.mock.calls.map(([message]) => message)).toEqual([
      "Shutdown step: apollo",
      "Shutdown step: gauge-updates",
      "Shutdown step: subscription-bridge",
      "Shutdown step: postgres",
    ]);
  });

  it("runs no gauge query once shutdown starts, even while Apollo is still draining", async () => {
    vi.useFakeTimers();
    const { query, shutdown } = register(() => vi.advanceTimersByTimeAsync(5000));

    await shutdown();
    await vi.advanceTimersByTimeAsync(5000);

    expect(query).not.toHaveBeenCalled();
  });
});
