import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";

vi.mock("../neynar/client.js", () => ({
  default: { fetchBulkUsers: vi.fn().mockResolvedValue({ users: [] }) },
}));
vi.mock("../metrics.js", () => ({
  neynarRequestsTotal: { inc: vi.fn() },
  cacheHitsTotal: { inc: vi.fn() },
  cacheMissesTotal: { inc: vi.fn() },
}));

import { createLeaderboardResolvers } from "./leaderboard.js";

function createPool() {
  const query = vi.fn().mockResolvedValue({
    rows: [{ fid: 42, username: "alice", pfp_url: "https://img/a.png", flash_count: 3, city_count: 2 }],
  });
  return { pool: { query } as unknown as Pool, query };
}

const leaderboard = (pool: Pool) => createLeaderboardResolvers(pool).Query.getLeaderboard({}, {});

describe("getLeaderboard", () => {
  it("returns the fid of each entry", async () => {
    const { pool } = createPool();
    const entries = await leaderboard(pool);
    expect(entries[0]).toMatchObject({ fid: 42, username: "alice" });
  });

  it("picks the latest avatar instead of the alphabetical maximum", async () => {
    const { pool, query } = createPool();
    await leaderboard(pool);
    const sql: string = query.mock.calls[0][0];
    expect(sql).not.toContain("MAX(ff.user_pfp_url)");
    expect(sql).toContain("ORDER BY ff.id DESC");
  });
});
