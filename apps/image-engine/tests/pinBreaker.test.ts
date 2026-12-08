import { describe, expect, it, vi } from "vitest";
import { buildPinBreaker } from "../src/pinBreaker.js";

const OPEN_MS = 300_000;
const failingPin = () => Promise.reject(new Error("B2 down"));

function buildPausedWorker() {
  const worker = { paused: false, pause: () => void (worker.paused = true), resume: () => void (worker.paused = false) };
  return worker;
}

describe("pin breaker", () => {
  it("resumes the paused worker when the open window ends, with nothing else reading its state", async () => {
    vi.useFakeTimers();
    try {
      const worker = buildPausedWorker();
      const breaker = buildPinBreaker({ failureThreshold: 1, openDurationMs: OPEN_MS, worker, onStateChange: () => {} });

      await breaker.execute(failingPin).catch(() => undefined);
      expect(worker.paused).toBe(true);

      await vi.advanceTimersByTimeAsync(OPEN_MS - 1);
      expect(worker.paused).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(worker.paused).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits out a window extended by a late failure, and resumes again after a failed trial", async () => {
    vi.useFakeTimers();
    try {
      const worker = buildPausedWorker();
      const breaker = buildPinBreaker({ failureThreshold: 1, openDurationMs: OPEN_MS, worker, onStateChange: () => {} });
      await breaker.execute(failingPin).catch(() => undefined);

      await vi.advanceTimersByTimeAsync(1000);
      breaker.recordFailure();
      await vi.advanceTimersByTimeAsync(OPEN_MS - 1);
      expect(worker.paused).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(worker.paused).toBe(false);

      await breaker.execute(failingPin).catch(() => undefined);
      expect(worker.paused).toBe(true);
      await vi.advanceTimersByTimeAsync(OPEN_MS);
      expect(worker.paused).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
