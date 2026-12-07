import type { HealthCheck } from "@flashcastr/health";

interface Queryable {
  query(sql: string): Promise<unknown>;
}

export function apiHealthChecks(pool: Queryable, isListening: () => boolean): Record<string, HealthCheck> {
  return {
    // /health is public, so the driver's error message must not reach the body.
    database: async () => {
      try {
        await pool.query("SELECT 1");
        return { status: "ok" };
      } catch {
        return { status: "error" };
      }
    },
    subscriptions: () => ({ status: isListening() ? "ok" : "degraded" }),
  };
}
