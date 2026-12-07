import { backoffDelay, type RetryOptions } from "@flashcastr/resilience";
import { DOWNLOAD_ATTEMPT_DEADLINE_MS, DOWNLOAD_RETRY } from "./axiosImageSource.js";

export const PIN_RETRY: RetryOptions = { maxAttempts: 2, baseDelayMs: 2000, jitterMs: 1000 };
export const PIN_ATTEMPT_TIMEOUT_MS = 20_000;
export const DEFAULT_PIN_JOB_LEASE_MS = 240_000;
export const PIN_JOB_BACKOFF = { retryBaseDelayMs: 10_000, retryMaxDelayMs: 300_000 };

function worstCaseRetryMs(retry: RetryOptions, attemptTimeoutMs: number): number {
  const { maxAttempts = 1, baseDelayMs = 0, maxDelayMs = Infinity, jitterMs = 0 } = retry;
  let totalMs = maxAttempts * attemptTimeoutMs;
  for (let attempt = 1; attempt < maxAttempts; attempt++) {
    totalMs += backoffDelay(attempt, baseDelayMs, maxDelayMs, 0) + jitterMs;
  }
  return totalMs;
}

export function worstCasePinHandlerMs(): number {
  return (
    worstCaseRetryMs(DOWNLOAD_RETRY, DOWNLOAD_ATTEMPT_DEADLINE_MS) +
    worstCaseRetryMs(PIN_RETRY, PIN_ATTEMPT_TIMEOUT_MS)
  );
}
