import type { ServiceContext } from "@flashcastr/runtime";

interface ApiResources {
  apollo: { stop(): Promise<void> };
  gaugeTimer: ReturnType<typeof setInterval>;
  bridge: { close(): Promise<void> };
  closePool: () => Promise<void>;
  log: { info(message: string): void };
}

export function registerShutdownSteps(
  onShutdown: ServiceContext["onShutdown"],
  { apollo, gaugeTimer, bridge, closePool, log }: ApiResources,
): void {
  const register = (name: string, step: () => Promise<void> | void) =>
    onShutdown(name, () => {
      log.info(`Shutdown step: ${name}`);
      return step();
    });

  // runService runs these in reverse: what depends on the pool must be registered after it.
  register("postgres", closePool);
  register("subscription-bridge", () => bridge.close());
  register("gauge-updates", () => clearInterval(gaugeTimer));
  register("apollo", () => {
    // Draining can take 10s; a gauge tick must not query Postgres in that window.
    clearInterval(gaugeTimer);
    return apollo.stop();
  });
}
