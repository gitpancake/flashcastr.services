import { flushErrorReports, reportError, startErrorReporting } from "@flashcastr/error-reporting";
import { createLogger, type Logger } from "@flashcastr/logger";
import { startMetricsServer, type Registry } from "@flashcastr/metrics";
import type { HealthCheck } from "@flashcastr/health";

export interface ServiceContext {
  log: Logger;
  /** Register a step to run on SIGINT/SIGTERM. Steps run in reverse registration order. */
  onShutdown(name: string, step: () => Promise<void> | void): void;
}

export interface RunServiceOptions {
  registry: Registry;
  metricsPort: number;
  healthChecks?: Record<string, HealthCheck>;
  start: (context: ServiceContext) => Promise<void>;
}

interface ShutdownStep {
  name: string;
  run: () => Promise<void> | void;
}

/**
 * Loads a service module that reads env and builds clients at its top level,
 * so a throw while loading is reported before the module's own runService runs.
 */
export async function bootService(name: string, loadService: () => Promise<unknown>): Promise<void> {
  startErrorReporting(name);
  try {
    await loadService();
  } catch (err) {
    const log = createLogger(name);
    log.error(`${name} failed to load:`, err);
    reportError(err);
    await Promise.all([log.flush(), flushErrorReports()]);
    process.exit(1);
  }
}

/**
 * Standard process lifecycle for a service: metrics + health endpoint,
 * ordered shutdown on signals, and a logged exit on unhandled errors.
 */
export function runService(name: string, options: RunServiceOptions): void {
  startErrorReporting(name);
  const log = createLogger(name);
  const steps: ShutdownStep[] = [];
  let exiting = false;

  const exit = async (code: number): Promise<never> => {
    await Promise.all([log.flush(), flushErrorReports()]);
    process.exit(code);
  };

  const shutdown = async (signal: string): Promise<void> => {
    if (exiting) return;
    exiting = true;
    log.info(`Received ${signal}, shutting down...`);
    for (const step of [...steps].reverse()) {
      try {
        await step.run();
      } catch (err) {
        log.error(`Shutdown step "${step.name}" failed:`, err);
        reportError(err, { shutdown_step: step.name });
      }
    }
    await exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("unhandledRejection", (reason) => {
    log.error("Unhandled promise rejection:", reason);
    reportError(reason);
    void exit(1);
  });
  process.on("uncaughtException", (err) => {
    log.error("Uncaught exception:", err);
    reportError(err);
    void exit(1);
  });

  startMetricsServer(options.registry, options.metricsPort, options.healthChecks);

  const context: ServiceContext = {
    log,
    onShutdown: (stepName, run) => steps.push({ name: stepName, run }),
  };

  options.start(context)
    .then(() => log.info(`${name} started`))
    .catch((err) => {
      log.error(`${name} failed to start:`, err);
      reportError(err);
      void exit(1);
    });
}
