import { Pool, PoolClient } from "pg";
import type { Flash } from "@flashcastr/shared-types";
import { createLogger } from "@flashcastr/logger";
import { Postgres } from "./postgres-base.js";

const log = createLogger("database");

export interface KeepSetCandidate {
  flash_id: number;
  ipfs_cid: string;
  image_tier: string | null;
}

export class PostgresFlashesDb extends Postgres<Flash> {
  constructor(pool: Pool) {
    super(pool);
  }

  async getSinceByPlayers(sinceUnix: number, usernames: string[]): Promise<Flash[]> {
    const sql = `
      SELECT * FROM flashes
      WHERE timestamp >= to_timestamp($1) AND LOWER(player) = ANY($2)
      ORDER BY timestamp DESC
    `;
    return await this.query(sql, [sinceUnix, usernames.map((u) => u.toLowerCase())]);
  }

  async getSince(sinceUnix: number): Promise<Flash[]> {
    const sql = `
      SELECT * FROM flashes
      WHERE timestamp >= to_timestamp($1)
      ORDER BY timestamp DESC
    `;
    return await this.query(sql, [sinceUnix]);
  }

  async getByIds(flashIds: number[]): Promise<Flash[]> {
    if (flashIds.length === 0) return [];
    const placeholders = flashIds.map((_, i) => `$${i + 1}`).join(",");
    const sql = `SELECT * FROM flashes WHERE flash_id IN (${placeholders})`;
    return await this.query(sql, flashIds);
  }

  async writeMany(flashes: Flash[], client: Pool | PoolClient = this.pool): Promise<Flash[]> {
    if (!flashes.length) return [];

    const validFlashes: Flash[] = [];
    for (const flash of flashes) {
      const errors = this.validateFlash(flash);
      if (errors.length === 0) {
        validFlashes.push(this.sanitizeFlash(flash));
      } else {
        log.warn(
          `[PostgresFlashesDb] Invalid flash ${flash.flash_id}: ${errors.join(", ")}`
        );
      }
    }

    if (validFlashes.length === 0) return [];

    // Postgres rejects ON CONFLICT DO UPDATE touching the same row twice in one
    // statement, which happens whenever a flush window redelivers a flash_id.
    const dedupedFlashes = this.dedupeByFlashId(validFlashes);

    const flashIds = dedupedFlashes.map((f) => f.flash_id);
    const cities = dedupedFlashes.map((f) => f.city);
    const players = dedupedFlashes.map((f) => f.player);
    const imgs = dedupedFlashes.map((f) => f.img);
    const ipfsCids = dedupedFlashes.map((f) => f.ipfs_cid || "");
    const texts = dedupedFlashes.map((f) => f.text);
    const timestamps = dedupedFlashes.map((f) => new Date(f.timestamp * 1000));
    const flashCounts = dedupedFlashes.map((f) => f.flash_count);

    const sql = `
      INSERT INTO flashes (
        flash_id, city, player, img, ipfs_cid, text, timestamp, flash_count
      )
      SELECT * FROM UNNEST(
        $1::bigint[], $2::text[], $3::text[], $4::text[],
        $5::text[], $6::text[], $7::timestamp[], $8::text[]
      ) AS t(flash_id, city, player, img, ipfs_cid, text, timestamp, flash_count)
      ON CONFLICT (flash_id) DO UPDATE SET
        ipfs_cid = COALESCE(NULLIF(EXCLUDED.ipfs_cid, ''), flashes.ipfs_cid)
      RETURNING *;
    `;

    try {
      const result = await client.query(sql, [
        flashIds, cities, players, imgs, ipfsCids, texts, timestamps, flashCounts,
      ]);
      return result.rows;
    } catch (error) {
      log.error(`[PostgresFlashesDb] Batch insert failed:`, error);
      return await this.insertIndividually(dedupedFlashes, client);
    }
  }

  /**
   * Collapses repeated flash_ids to one entry, preserving first-occurrence
   * order. Prefers whichever duplicate carries a non-empty ipfs_cid; falls
   * back to the last occurrence when both or neither do.
   */
  private dedupeByFlashId(flashes: Flash[]): Flash[] {
    const byFlashId = new Map<number, Flash>();
    for (const flash of flashes) {
      const existing = byFlashId.get(flash.flash_id);
      const existingHasCid = Boolean(existing?.ipfs_cid);
      const incomingHasCid = Boolean(flash.ipfs_cid);
      const keepExisting = existing && existingHasCid && !incomingHasCid;
      if (!keepExisting) byFlashId.set(flash.flash_id, flash);
    }
    return [...byFlashId.values()];
  }

  private validateFlash(flash: Flash): string[] {
    const errors: string[] = [];
    if (!flash.flash_id || typeof flash.flash_id !== "number" || flash.flash_id <= 0)
      errors.push("invalid_flash_id");
    if (!flash.timestamp || typeof flash.timestamp !== "number" || flash.timestamp <= 0)
      errors.push("invalid_timestamp");
    if (!flash.city || typeof flash.city !== "string" || flash.city.trim().length === 0)
      errors.push("missing_city");
    if (!flash.player || typeof flash.player !== "string" || flash.player.trim().length === 0)
      errors.push("missing_player");
    if (!flash.img || typeof flash.img !== "string" || flash.img.trim().length === 0)
      errors.push("missing_img");
    return errors;
  }

  private sanitizeFlash(flash: Flash): Flash {
    return {
      ...flash,
      city: flash.city?.trim() || "",
      player: flash.player?.trim() || "",
      img: flash.img?.trim() || "",
      text: flash.text?.trim() || "",
      flash_count: flash.flash_count?.trim() || "",
      ipfs_cid: flash.ipfs_cid?.trim() || "",
      flash_id: Number(flash.flash_id),
      timestamp: Number(flash.timestamp),
    };
  }

  async insertNew(client: Pool | PoolClient, flashes: Flash[]): Promise<number[]> {
    if (!flashes.length) return [];

    const flashIds = flashes.map((f) => f.flash_id);
    const cities = flashes.map((f) => f.city);
    const players = flashes.map((f) => f.player);
    const imgs = flashes.map((f) => f.img);
    const texts = flashes.map((f) => f.text);
    const timestamps = flashes.map((f) => new Date(f.timestamp * 1000));
    const flashCounts = flashes.map((f) => f.flash_count);

    const sql = `
      INSERT INTO flashes (
        flash_id, city, player, img, ipfs_cid, text, timestamp, flash_count
      )
      SELECT flash_id, city, player, img, NULL AS ipfs_cid, text, timestamp, flash_count FROM UNNEST(
        $1::bigint[], $2::text[], $3::text[], $4::text[],
        $5::text[], $6::timestamp[], $7::text[]
      ) AS t(flash_id, city, player, img, text, timestamp, flash_count)
      ON CONFLICT (flash_id) DO NOTHING
      RETURNING flash_id::int AS flash_id;
    `;

    const result = await client.query(sql, [flashIds, cities, players, imgs, texts, timestamps, flashCounts]);
    return result.rows.map((row: { flash_id: number }) => row.flash_id);
  }

  async getAllPlayers(username?: string): Promise<string[]> {
    let sql = "SELECT DISTINCT player FROM flashes WHERE player IS NOT NULL";
    const params: string[] = [];
    if (username) {
      sql += " AND LOWER(player) = LOWER($1)";
      params.push(username);
    }
    sql += " ORDER BY player";
    const result = await this.query<{ player: string }>(sql, params);
    return result.map((row) => row.player).filter(Boolean);
  }

  async searchPlayersByPrefix(prefix: string, limit: number): Promise<string[]> {
    const escaped = prefix.replace(/[\\%_]/g, "\\$&");
    const result = await this.query<{ player: string }>(
      `SELECT MIN(player) AS player FROM flashes
       WHERE LOWER(player) LIKE LOWER($1) ESCAPE '\\'
       GROUP BY LOWER(player)
       ORDER BY LOWER(player) COLLATE "C"
       LIMIT $2`,
      [`${escaped}%`, limit]
    );
    return result.map((row) => row.player);
  }

  async getAllCities(): Promise<string[]> {
    const result = await this.query<{ city: string }>(
      "SELECT DISTINCT city FROM flashes WHERE city IS NOT NULL ORDER BY city ASC"
    );
    return result.map((row) => row.city);
  }

  async getRecentFlashIds(limit: number): Promise<number[]> {
    const sql = `SELECT flash_id::int AS flash_id FROM flashes ORDER BY timestamp DESC LIMIT $1`;
    const rows = await this.query<{ flash_id: number }>(sql, [limit]);
    return rows.map((r) => r.flash_id);
  }

  /**
   * The keep set: every flash worth preserving past the feed tier's 12-month
   * lifecycle. Union of three branches (see epic `backblaze-image-storage`
   * Step 6) — (a) app-cast flashes, (b) flashes under a currently-registered
   * player name, (c) flashes under any player name an app user has ever cast
   * under, recovered via a self-join, which survives username renames.
   * `flashcastr_users` has no `deleted` column in production; do not filter
   * on it.
   */
  async getKeepSetCandidates(): Promise<KeepSetCandidate[]> {
    const sql = `
      SELECT flash_id::int AS flash_id, ipfs_cid, image_tier
      FROM flashes
      WHERE flash_id IN (SELECT flash_id FROM flashcastr_flashes)
         OR LOWER(player) IN (SELECT LOWER(username) FROM flashcastr_users WHERE username IS NOT NULL)
         OR LOWER(player) IN (
           SELECT DISTINCT LOWER(f2.player)
           FROM flashcastr_flashes ff
           JOIN flashes f2 ON f2.flash_id = ff.flash_id
         )
    `;
    const rows = await this.query<{ flash_id: number | string; ipfs_cid: string; image_tier: string | null }>(sql);
    return rows.map((row) => ({
      flash_id: Number(row.flash_id),
      ipfs_cid: row.ipfs_cid,
      image_tier: row.image_tier,
    }));
  }

  async updateIpfsCid(client: Pool | PoolClient, flashId: number, ipfsCid: string): Promise<void> {
    if (!ipfsCid) return;
    await client.query(`UPDATE flashes SET ipfs_cid = $2 WHERE flash_id = $1`, [flashId, ipfsCid]);
  }

  async setImageTier(client: Pool | PoolClient, flashId: number, tier: string): Promise<void> {
    await client.query(`UPDATE flashes SET image_tier = $2 WHERE flash_id = $1`, [flashId, tier]);
  }

  async updateImageRef(client: Pool | PoolClient, flashId: number, hash: string, tier: string): Promise<void> {
    if (!hash) return;
    await client.query(`UPDATE flashes SET ipfs_cid = $2, image_tier = $3 WHERE flash_id = $1`, [
      flashId,
      hash,
      tier,
    ]);
  }

  private async insertIndividually(flashes: Flash[], client: Pool | PoolClient = this.pool): Promise<Flash[]> {
    const successful: Flash[] = [];
    for (const flash of flashes) {
      try {
        const sql = `
          INSERT INTO flashes (
            flash_id, city, player, img, ipfs_cid, text, timestamp, flash_count
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          ON CONFLICT (flash_id) DO UPDATE SET
            ipfs_cid = COALESCE(NULLIF(EXCLUDED.ipfs_cid, ''), flashes.ipfs_cid)
          RETURNING *;
        `;
        const result = await client.query(sql, [
          flash.flash_id, flash.city, flash.player, flash.img,
          flash.ipfs_cid, flash.text, new Date(flash.timestamp * 1000), flash.flash_count,
        ]);
        if (result.rows.length > 0) successful.push(result.rows[0]);
      } catch (error) {
        log.error(
          `[PostgresFlashesDb] Individual insert failed for flash ${flash.flash_id}:`,
          error instanceof Error ? error.message : error
        );
      }
    }
    return successful;
  }
}
