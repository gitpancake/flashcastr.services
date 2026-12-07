import { CircuitBreaker, type CircuitState } from "@flashcastr/resilience";

interface PausableWorker {
  pause(): void;
  resume(): void;
}

export interface PinBreakerOptions {
  readonly failureThreshold: number;
  readonly openDurationMs: number;
  readonly worker: PausableWorker;
  readonly onStateChange: (state: CircuitState) => void;
}

export function buildPinBreaker({ worker, onStateChange, ...limits }: PinBreakerOptions): CircuitBreaker {
  const breaker: CircuitBreaker = new CircuitBreaker({
    ...limits,
    onStateChange: (state) => {
      onStateChange(state);
      if (state !== "open") return worker.resume();
      worker.pause();
      wakeWhenWindowEnds();
    },
  });

  // The breaker only leaves "open" when its state is read, and a paused worker
  // never reads it.
  function wakeWhenWindowEnds(): void {
    setTimeout(() => {
      if (breaker.state === "open") wakeWhenWindowEnds();
    }, breaker.retryAfterMs()).unref();
  }

  return breaker;
}
