import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const errorReporting = vi.hoisted(() => ({
  startErrorReporting: vi.fn(),
  reportError: vi.fn(),
  flushErrorReports: vi.fn(async () => undefined),
}));
vi.mock("@flashcastr/error-reporting", () => errorReporting);

import { launchAgent } from "../src/launchAgent.js";

let exit: ReturnType<typeof vi.fn>;

beforeEach(() => {
  exit = vi.fn();
  vi.spyOn(process, "exit").mockImplementation(exit as unknown as typeof process.exit);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("launchAgent", () => {
  it("starts error reporting as agent-invaders before running main", async () => {
    const main = vi.fn(async () => {
      expect(errorReporting.startErrorReporting).toHaveBeenCalledWith("agent-invaders");
    });

    await launchAgent(main);

    expect(main).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
  });

  it("reports a failed start and flushes before exiting 1", async () => {
    const failure = new Error("NEYNAR_API_KEY is required");
    let isFlushed = false;
    errorReporting.flushErrorReports.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      isFlushed = true;
    });
    let wasFlushedAtExit = false;
    exit.mockImplementation(() => {
      wasFlushedAtExit = isFlushed;
    });

    await launchAgent(() => Promise.reject(failure));

    expect(errorReporting.reportError).toHaveBeenCalledWith(failure);
    expect(exit).toHaveBeenCalledWith(1);
    expect(wasFlushedAtExit).toBe(true);
  });
});
