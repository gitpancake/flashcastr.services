import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootService, runService, type RunServiceOptions } from "./index.js";

const log = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), flush: vi.fn(async () => undefined) }));

vi.mock("@flashcastr/logger", () => ({ createLogger: () => log }));
vi.mock("@flashcastr/metrics", () => ({ startMetricsServer: vi.fn() }));

const errorReporting = vi.hoisted(() => ({
  startErrorReporting: vi.fn(),
  reportError: vi.fn(),
  flushErrorReports: vi.fn(async () => undefined),
}));
vi.mock("@flashcastr/error-reporting", () => errorReporting);

const handlers = new Map<string | symbol, (arg?: unknown) => void>();
let exit: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.spyOn(process, "on").mockImplementation((event, handler) => {
    handlers.set(event, handler);
    return process;
  });
  exit = vi.fn();
  vi.spyOn(process, "exit").mockImplementation(exit as unknown as typeof process.exit);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  handlers.clear();
});

function startService(start: RunServiceOptions["start"]): void {
  runService("test-service", { registry: {} as never, metricsPort: 0, start });
}

describe("runService", () => {
  it("runs shutdown steps in reverse registration order, then exits 0", async () => {
    const ran: string[] = [];
    startService(async (ctx) => {
      ctx.onShutdown("postgres", () => void ran.push("postgres"));
      ctx.onShutdown("worker", async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        ran.push("worker");
      });
      ctx.onShutdown("cron", () => void ran.push("cron"));
    });

    handlers.get("SIGTERM")!();

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(ran).toEqual(["cron", "worker", "postgres"]);
  });

  it("keeps running the remaining shutdown steps after one fails", async () => {
    const ran: string[] = [];
    const failure = new Error("worker will not close");
    startService(async (ctx) => {
      ctx.onShutdown("postgres", () => void ran.push("postgres"));
      ctx.onShutdown("worker", () => Promise.reject(failure));
      ctx.onShutdown("cron", () => void ran.push("cron"));
    });

    handlers.get("SIGINT")!();

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(ran).toEqual(["cron", "postgres"]);
    expect(log.error).toHaveBeenCalledWith('Shutdown step "worker" failed:', failure);
  });

  it("logs an unhandled rejection, flushes the log and exits 1", async () => {
    const reason = new Error("claim failed");
    let isFlushed = false;
    log.flush.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      isFlushed = true;
    });
    let wasFlushedAtExit = false;
    exit.mockImplementation(() => {
      wasFlushedAtExit = isFlushed;
    });
    startService(async () => undefined);

    handlers.get("unhandledRejection")!(reason);

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(log.error).toHaveBeenCalledWith("Unhandled promise rejection:", reason);
    expect(wasFlushedAtExit).toBe(true);
  });

  it("starts error reporting under the service name", () => {
    startService(async () => undefined);

    expect(errorReporting.startErrorReporting).toHaveBeenCalledWith("test-service");
  });

  it("reports an unhandled rejection", async () => {
    const reason = new Error("claim failed");
    startService(async () => undefined);

    handlers.get("unhandledRejection")!(reason);

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(errorReporting.reportError).toHaveBeenCalledWith(reason);
  });

  it("reports an uncaught exception", async () => {
    const failure = new Error("socket exploded");
    startService(async () => undefined);

    handlers.get("uncaughtException")!(failure);

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(errorReporting.reportError).toHaveBeenCalledWith(failure);
  });

  it("reports a failed start", async () => {
    const failure = new Error("DATABASE_URL is required");
    startService(() => Promise.reject(failure));

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(errorReporting.reportError).toHaveBeenCalledWith(failure);
  });

  it("reports a failed shutdown step with the step name", async () => {
    const failure = new Error("worker will not close");
    startService(async (ctx) => {
      ctx.onShutdown("worker", () => Promise.reject(failure));
    });

    handlers.get("SIGTERM")!();

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(errorReporting.reportError).toHaveBeenCalledWith(failure, { shutdown_step: "worker" });
  });

  it("flushes error reports before exiting", async () => {
    let isFlushed = false;
    errorReporting.flushErrorReports.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      isFlushed = true;
    });
    let wasFlushedAtExit = false;
    exit.mockImplementation(() => {
      wasFlushedAtExit = isFlushed;
    });
    startService(() => Promise.reject(new Error("boom")));

    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));
    expect(wasFlushedAtExit).toBe(true);
  });
});

describe("bootService", () => {
  it("logs, reports once and flushes before exiting 1 when the service fails to load", async () => {
    const failure = new Error("NEYNAR_API_KEY is not defined in environment");
    let isFlushed = false;
    errorReporting.flushErrorReports.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      isFlushed = true;
    });
    let wasFlushedAtExit = false;
    exit.mockImplementation(() => {
      wasFlushedAtExit = isFlushed;
    });

    await bootService("test-service", () => Promise.reject(failure));

    expect(exit).toHaveBeenCalledWith(1);
    expect(wasFlushedAtExit).toBe(true);
    expect(errorReporting.reportError).toHaveBeenCalledTimes(1);
    expect(errorReporting.reportError).toHaveBeenCalledWith(failure);
    expect(log.error).toHaveBeenCalledWith("test-service failed to load:", failure);
  });

  it("neither reports nor exits when the service loads", async () => {
    await bootService("test-service", async () => undefined);

    expect(errorReporting.reportError).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it("starts error reporting under the service name before loading the service", async () => {
    const loadService = vi.fn(async () => undefined);

    await bootService("test-service", loadService);

    expect(errorReporting.startErrorReporting).toHaveBeenCalledWith("test-service");
    const [startedAt] = errorReporting.startErrorReporting.mock.invocationCallOrder;
    const [loadedAt] = loadService.mock.invocationCallOrder;
    expect(startedAt).toBeLessThan(loadedAt);
  });
});
