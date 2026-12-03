import { describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import { createCityResolvers } from "./cities.js";

function createPool() {
  const query = vi.fn().mockResolvedValue({ rows: [{ city: "Paris" }, { city: "Tokyo" }] });
  return { pool: { query } as unknown as Pool, query };
}

describe("getAllCities", () => {
  it("returns every city", async () => {
    const { pool } = createPool();
    const cities = await createCityResolvers(pool).Query.getAllCities();
    expect(cities).toEqual(["Paris", "Tokyo"]);
  });

  it("queries the database once for repeated calls", async () => {
    const { pool, query } = createPool();
    const { Query } = createCityResolvers(pool);
    await Query.getAllCities();
    await Query.getAllCities();
    await Query.getAllCities();
    expect(query).toHaveBeenCalledTimes(1);
  });
});
