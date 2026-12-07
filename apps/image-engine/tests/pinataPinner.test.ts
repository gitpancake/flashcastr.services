import { describe, expect, it, vi } from "vitest";
import { fakeableAbortSignalTimeout } from "./hangingUpload.js";

const post = vi.fn((_url: string, _body: unknown, config: { signal?: AbortSignal }) => {
  return new Promise<never>((_resolve, reject) => {
    config.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });
});

vi.mock("axios", () => ({ default: { post } }));

const { PinataPinner } = await import("../src/pinataPinner.js");
const { PIN_ATTEMPT_TIMEOUT_MS } = await import("../src/pinBudget.js");

describe("PinataPinner", () => {
  it("makes two attempts at a hanging upload, each abandoned after PIN_ATTEMPT_TIMEOUT_MS", async () => {
    vi.useFakeTimers();
    const timeoutSignal = fakeableAbortSignalTimeout();
    try {
      const image = { data: new Uint8Array([1]).buffer, contentType: "image/png" };
      const pinned = expect(new PinataPinner({ jwt: "jwt" }).pin(image, "photo.png")).rejects.toThrow("aborted");

      await vi.advanceTimersByTimeAsync(PIN_ATTEMPT_TIMEOUT_MS - 1);
      expect(post).toHaveBeenCalledTimes(1);
      await vi.runAllTimersAsync();
      await pinned;
      expect(post).toHaveBeenCalledTimes(2);
    } finally {
      timeoutSignal.mockRestore();
      vi.useRealTimers();
    }
  });
});
