import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { createProgressResolvers } from "./progress.js";

function createPool() {
  const query = vi.fn().mockResolvedValue({ rows: [{ date: "2026-12-03", count: 2 }] });
  return { pool: { query } as unknown as Pool, query };
}

const progress = (pool: Pool, args: { fid: number; days: number; order?: string; timezone?: string }) =>
  createProgressResolvers(pool).Query.progress({}, args);

describe("progress days range", () => {
  it("accepts a full leap year of 366 days", async () => {
    const { pool, query } = createPool();
    await progress(pool, { fid: 1, days: 366 });
    expect(query.mock.calls[0][1]).toEqual([1, 365, "UTC"]);
  });

  it.each([367, 0])("rejects %i days without querying and names the range", async (days) => {
    const { pool, query } = createPool();
    await expect(progress(pool, { fid: 1, days })).rejects.toThrow("between 1 and 366");
    expect(query).not.toHaveBeenCalled();
  });

  it("still passes days - 1 for 30 days", async () => {
    const { pool, query } = createPool();
    await progress(pool, { fid: 1, days: 30 });
    expect(query.mock.calls[0][1]).toEqual([1, 29, "UTC"]);
  });
});

describe("progress timezone argument", () => {
  it("defaults to UTC when no timezone is given", async () => {
    const { pool, query } = createPool();
    await progress(pool, { fid: 1, days: 7 });
    expect(query.mock.calls[0][1]).toEqual([1, 6, "UTC"]);
  });

  it("passes a valid IANA timezone to the query", async () => {
    const { pool, query } = createPool();
    await progress(pool, { fid: 1, days: 7, timezone: "America/Los_Angeles" });
    expect(query.mock.calls[0][1]).toEqual([1, 6, "America/Los_Angeles"]);
  });

  it("buckets by the local day in the requested timezone", async () => {
    const { pool, query } = createPool();
    await progress(pool, { fid: 1, days: 7, timezone: "Asia/Tokyo" });
    expect(query.mock.calls[0][0]).toContain("AT TIME ZONE $3");
  });

  it("rejects an unknown timezone without querying", async () => {
    const { pool, query } = createPool();
    await expect(progress(pool, { fid: 1, days: 7, timezone: "Mars/Olympus" })).rejects.toThrow(
      /timezone/i
    );
    expect(query).not.toHaveBeenCalled();
  });
});
