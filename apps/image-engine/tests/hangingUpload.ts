import { vi } from "vitest";

export function fakeableAbortSignalTimeout() {
  return vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
}

export function hangUntilAborted(_request: unknown, options?: { abortSignal?: AbortSignal }): Promise<never> {
  return new Promise((_resolve, reject) => {
    options?.abortSignal?.addEventListener("abort", () => reject(new Error("aborted")));
  });
}
