import { EventEmitter } from "node:events";
import type { Pool, PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import { withTransaction } from "./postgres-base.js";

function fakeClient() {
  const calls: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    query: vi.fn(async (sql: string) => {
      calls.push(sql);
      return { rows: [] };
    }),
    release: vi.fn(),
  });
  return { client: client as unknown as PoolClient, calls, release: client.release };
}

function fakePool(client: PoolClient, afterCheckout: () => void = () => undefined) {
  const connect = (callback?: (err: undefined, client: PoolClient) => void) => {
    if (!callback) {
      return Promise.resolve(client).finally(afterCheckout);
    }
    callback(undefined, client);
    afterCheckout();
    return undefined;
  };
  return { connect } as unknown as Pool;
}

describe("withTransaction", () => {
  it("commits and releases when work resolves, returning work's result", async () => {
    const { client, calls, release } = fakeClient();
    const pool = fakePool(client);

    const result = await withTransaction(pool, async () => "ok");

    expect(calls).toEqual(["BEGIN", "COMMIT"]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(result).toBe("ok");
  });

  it("rolls back, releases, and rethrows when work rejects", async () => {
    const { client, calls, release } = fakeClient();
    const pool = fakePool(client);

    await expect(withTransaction(pool, async () => { throw new Error("boom"); })).rejects.toThrow("boom");

    expect(calls).toEqual(["BEGIN", "ROLLBACK"]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("rejects instead of raising an uncaught error when the connection drops mid-transaction", async () => {
    const { client } = fakeClient();
    const pool = fakePool(client);
    const connectionLost = new Error("terminating connection due to administrator command");

    await expect(
      withTransaction(pool, async () => {
        expect(() => client.emit("error", connectionLost)).not.toThrow();
        throw new Error("query failed");
      }),
    ).rejects.toThrow("query failed");
  });

  it("destroys the client when its connection dropped, instead of returning it to the pool", async () => {
    const { client, release } = fakeClient();
    const pool = fakePool(client);
    const connectionLost = new Error("terminating connection due to administrator command");

    await expect(
      withTransaction(pool, async () => {
        client.emit("error", connectionLost);
        throw new Error("query failed");
      }),
    ).rejects.toThrow("query failed");

    expect(release).toHaveBeenCalledWith(connectionLost);
  });

  it.each([
    ["resolves", async () => "ok"],
    ["rejects", async () => Promise.reject(new Error("boom"))],
  ])("leaves no error listener on the released client when work %s", async (_outcome, work) => {
    const { client } = fakeClient();
    const pool = fakePool(client);

    await withTransaction(pool, work).catch(() => undefined);

    expect(client.listenerCount("error")).toBe(0);
  });

  it("is already listening when the connection drops right after checkout", async () => {
    const { client } = fakeClient();
    const pool = fakePool(client, () => {
      expect(client.listenerCount("error")).toBe(1);
    });

    await expect(withTransaction(pool, async () => "ok")).resolves.toBe("ok");
  });
});
