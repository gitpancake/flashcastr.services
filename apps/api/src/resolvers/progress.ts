import type { Pool } from "pg";
import { GraphQLError } from "graphql";

const MAX_DAYS = 366;
const DEFAULT_TIMEZONE = "UTC";

function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function createProgressResolvers(pool: Pool) {
  return {
    Query: {
      progress: async (_: unknown, args: { fid: number; days: number; order?: string; timezone?: string }) => {
        const { fid, days, order = "ASC", timezone = DEFAULT_TIMEZONE } = args;

        if (days < 1 || days > MAX_DAYS) {
          throw new GraphQLError(`Days parameter must be between 1 and ${MAX_DAYS}.`, {
            extensions: { code: "BAD_USER_INPUT" },
          });
        }

        const validOrder = order.toUpperCase();
        if (validOrder !== "ASC" && validOrder !== "DESC") {
          throw new GraphQLError("Order parameter must be 'ASC' or 'DESC'.", {
            extensions: { code: "BAD_USER_INPUT" },
          });
        }

        if (!isValidTimezone(timezone)) {
          throw new GraphQLError("Timezone parameter must be a valid IANA time zone.", {
            extensions: { code: "BAD_USER_INPUT" },
          });
        }

        const query = `
          WITH local_today AS (
            SELECT (NOW() AT TIME ZONE $3)::date AS day
          ),
          date_range AS (
            SELECT generate_series(
              local_today.day - $2::int,
              local_today.day,
              '1 day'::interval
            )::date AS date
            FROM local_today
          ),
          daily_counts AS (
            SELECT
              (f.timestamp AT TIME ZONE 'UTC' AT TIME ZONE $3)::date AS date,
              COUNT(*) AS count
            FROM flashcastr_flashes ff
            INNER JOIN flashes f ON ff.flash_id = f.flash_id
            CROSS JOIN local_today
            WHERE
              ff.user_fid = $1
              AND f.timestamp >= ((local_today.day - $2::int)::timestamp AT TIME ZONE $3) AT TIME ZONE 'UTC'
              AND f.timestamp < ((local_today.day + 1)::timestamp AT TIME ZONE $3) AT TIME ZONE 'UTC'
            GROUP BY 1
          )
          SELECT
            dr.date::text AS date,
            COALESCE(dc.count, 0)::int AS count
          FROM date_range dr
          LEFT JOIN daily_counts dc ON dr.date = dc.date
          ORDER BY dr.date ${validOrder}
        `;

        const result = await pool.query<{ date: string; count: number }>(query, [fid, days - 1, timezone]);
        return result.rows;
      },
    },
  };
}
