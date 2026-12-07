import { describe, expect, it, vi } from "vitest";
import { evaluateHealth, healthStatusCode } from "@flashcastr/health";

import { apiHealthChecks } from "./health.js";

async function health(query: () => Promise<unknown>, isListening: () => boolean) {
  const result = await evaluateHealth(apiHealthChecks({ query: vi.fn(query) }, isListening));
  return { ...result, code: healthStatusCode(result.status) };
}

const answers = async () => ({ rows: [] });

describe("apiHealthChecks", () => {
  it("is ok when Postgres answers and the bridge listens", async () => {
    const result = await health(answers, () => true);

    expect(result.code).toBe(200);
    expect(result.status).toBe("ok");
    expect(result.checks).toEqual({ database: { status: "ok" }, subscriptions: { status: "ok" } });
  });

  it("is degraded, still 200, when the bridge is not listening", async () => {
    const result = await health(answers, () => false);

    expect(result.code).toBe(200);
    expect(result.status).toBe("degraded");
    expect(result.checks.subscriptions).toEqual({ status: "degraded" });
  });

  it("reads the bridge at check time: degraded before it exists, ok once it listens", async () => {
    let bridge: { isListening(): boolean } | undefined;
    const checks = apiHealthChecks({ query: answers }, () => bridge?.isListening() ?? false);

    expect((await evaluateHealth(checks)).status).toBe("degraded");

    bridge = { isListening: () => true };

    expect((await evaluateHealth(checks)).status).toBe("ok");
  });

  it("is a 503 that keeps the driver's error message private when SELECT 1 fails", async () => {
    const result = await health(
      async () => {
        throw new Error("password authentication failed for user postgres");
      },
      () => true,
    );

    expect(result.code).toBe(503);
    expect(result.status).toBe("error");
    expect(result.checks.database).toEqual({ status: "error" });
  });
});
