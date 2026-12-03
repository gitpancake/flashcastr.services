import { describe, expect, it, vi } from "vitest";
import { createFlashResolvers } from "./flashes.js";

const imageUrlConfig = { apiPublicBase: "https://api.test", origin: "https://origin.test" };

function fakeGlobalRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    flash_id: "12345",
    city: "Paris",
    player: "Bob",
    img: "/img.png",
    ipfs_cid: "cid",
    image_tier: null,
    text: "text",
    timestamp: "1700000000",
    flash_count: "1",
    ...overrides,
  };
}

function fakeFlashcastrRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 1,
    flash_id: "1",
    user_fid: 42,
    user_username: "bob",
    user_pfp_url: "pfp.png",
    cast_hash: "hash",
    f_flash_id: "12345",
    city: "Paris",
    player: "Bob",
    img: "/img.png",
    ipfs_cid: "cid",
    image_tier: null,
    text: "text",
    f_timestamp: "1700000000",
    flash_count: "1",
    ...overrides,
  };
}

function fakePool(rows: Record<string, unknown>[]) {
  return { query: vi.fn().mockResolvedValue({ rows }) };
}

describe("globalFlashes", () => {
  it("selects image_tier", async () => {
    const pool = fakePool([fakeGlobalRow()]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    await resolvers.Query.globalFlashes(null, {});

    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain("image_tier");
  });

  it("orders by the timestamp column, not the text alias", async () => {
    const pool = fakePool([fakeGlobalRow()]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    await resolvers.Query.globalFlashes(null, {});

    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain("ORDER BY flashes.timestamp DESC");
    expect(sql).not.toMatch(/ORDER BY timestamp DESC/);
  });

  it("computes image_url via the api route when image_tier is set", async () => {
    const pool = fakePool([fakeGlobalRow({ image_tier: "feed" })]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    const [row] = await resolvers.Query.globalFlashes(null, {});
    expect(row.image_url).toBe("https://api.test/i/12345");
  });

  it("falls back to origin + img for a legacy row with no image_tier", async () => {
    const pool = fakePool([fakeGlobalRow({ image_tier: null, img: "/img.png" })]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    const [row] = await resolvers.Query.globalFlashes(null, {});
    expect(row.image_url).toBe("https://origin.test/img.png");
  });

  it("is null when neither image_tier nor img is set", async () => {
    const pool = fakePool([fakeGlobalRow({ image_tier: null, img: null })]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    const [row] = await resolvers.Query.globalFlashes(null, {});
    expect(row.image_url).toBeNull();
  });
});

describe("globalFlash", () => {
  it("selects image_tier and computes image_url the same way", async () => {
    const pool = fakePool([fakeGlobalRow({ image_tier: "keep" })]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    const row = await resolvers.Query.globalFlash(null, { flash_id: "12345" });

    const [sql] = pool.query.mock.calls[0];
    expect(sql).toContain("image_tier");
    expect(row.image_url).toBe("https://api.test/i/12345");
  });
});

describe("flashes (FlashcastrFlash)", () => {
  it("returns a nested flash.image_url computed from the joined flashes row", async () => {
    const pool = fakePool([fakeFlashcastrRow({ image_tier: "feed" })]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    const [row] = await resolvers.Query.flashes(null, {});
    expect(row.flash.image_url).toBe("https://api.test/i/12345");
  });
});

describe("player lookups", () => {
  it("allFlashesPlayers keeps the exact case-insensitive match", async () => {
    const pool = fakePool([{ player: "SOUUPE" }]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    await resolvers.Query.allFlashesPlayers(null, { username: "SOUUPE" });

    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("LOWER(player) = LOWER($1)");
    expect(params).toEqual(["SOUUPE"]);
  });

  it("searchFlashesPlayers matches a prefix and caps rows", async () => {
    const pool = fakePool([{ player: "SOUUPE" }]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    const players = await resolvers.Query.searchFlashesPlayers(null, { prefix: "SOUU" });

    expect(players).toEqual(["SOUUPE"]);
    const [sql, params] = pool.query.mock.calls[0];
    expect(sql).toContain("LIKE LOWER($1)");
    expect(params).toEqual(["SOUU%", 10]);
  });

  it("searchFlashesPlayers clamps an oversized limit", async () => {
    const pool = fakePool([]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    await resolvers.Query.searchFlashesPlayers(null, { prefix: "so", limit: 9999 });

    expect(pool.query.mock.calls[0][1]).toEqual(["so%", 25]);
  });

  it("searchFlashesPlayers clamps a zero or null limit", async () => {
    const pool = fakePool([]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    await resolvers.Query.searchFlashesPlayers(null, { prefix: "so", limit: 0 });
    await resolvers.Query.searchFlashesPlayers(null, { prefix: "so", limit: null as any });

    expect(pool.query.mock.calls[0][1]).toEqual(["so%", 1]);
    expect(pool.query.mock.calls[1][1]).toEqual(["so%", 10]);
  });

  it("searchFlashesPlayers ignores a one-character or oversized prefix without querying", async () => {
    const pool = fakePool([]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    expect(await resolvers.Query.searchFlashesPlayers(null, { prefix: "s" })).toEqual([]);
    expect(await resolvers.Query.searchFlashesPlayers(null, { prefix: "x".repeat(65) })).toEqual([]);
    expect(pool.query).not.toHaveBeenCalled();
  });

  it("searchFlashesPlayers returns nothing for a blank prefix without querying", async () => {
    const pool = fakePool([]);
    const resolvers = createFlashResolvers(pool as any, imageUrlConfig);

    expect(await resolvers.Query.searchFlashesPlayers(null, { prefix: "  " })).toEqual([]);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
