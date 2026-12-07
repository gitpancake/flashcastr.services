import type { Pool, PoolClient } from "pg";

function checkOutListening(pool: Pool, onConnectionError: (err: Error) => void): Promise<PoolClient> {
  return new Promise((resolve, reject) => {
    // The callback form attaches before any socket data is read; awaiting connect() leaves a gap.
    pool.connect((err, client) => {
      if (!client) return reject(err);
      client.on("error", onConnectionError);
      resolve(client);
    });
  });
}

export async function withTransaction<R>(pool: Pool, work: (client: PoolClient) => Promise<R>): Promise<R> {
  let connectionError: Error | undefined;
  const onConnectionError = (err: Error) => {
    connectionError = err;
  };
  const client = await checkOutListening(pool, onConnectionError);
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.removeListener("error", onConnectionError);
    client.release(connectionError);
  }
}

export abstract class Postgres<T = unknown> {
  constructor(protected pool: Pool) {}

  protected async query<R = T>(sql: string, values: unknown[] = []): Promise<R[]> {
    const res = await this.pool.query(sql, values);
    return res.rows;
  }

  protected async queryOne<R = T>(sql: string, values: unknown[] = []): Promise<R | null> {
    const res = await this.pool.query(sql, values);
    return res.rows[0] ?? null;
  }

  protected transaction<R>(work: (client: PoolClient) => Promise<R>): Promise<R> {
    return withTransaction(this.pool, work);
  }
}
