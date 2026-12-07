export const DEFAULT_PAGE = 1;
export const MAX_LIMIT = 500;
export const MAX_PAGE_OFFSET = 10_000;

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/** Clamp a client-supplied limit into [1, max]; undefined uses the fallback. */
export function clampLimit(limit: number | undefined, fallback: number, max = MAX_LIMIT): number {
  const requested = limit === undefined || Number.isNaN(limit) ? fallback : limit;
  return Math.min(Math.max(1, Math.trunc(requested)), max);
}

export function pageOffset(page: number | undefined, limit: number): number | null {
  const validPage = Math.max(DEFAULT_PAGE, Math.trunc(page ?? DEFAULT_PAGE));
  const offset = (validPage - 1) * limit;
  return offset > MAX_PAGE_OFFSET ? null : offset;
}

/**
 * Accumulates parameterised WHERE conditions and their values so resolvers
 * never hand-number `$n` placeholders. Blank values are skipped.
 */
export class WhereBuilder {
  private readonly conditions: string[] = [];

  constructor(initialConditions: string[] = [], readonly params: unknown[] = []) {
    this.conditions.push(...initialConditions);
  }

  /** A second clause of the same statement: own conditions, shared `$n` numbering. */
  sibling(): WhereBuilder {
    return new WhereBuilder([], this.params);
  }

  private placeholder(value: unknown): string {
    this.params.push(value);
    return `$${this.params.length}`;
  }

  eq(column: string, value: unknown): this {
    if (isBlank(value)) return this;
    this.conditions.push(`${column} = ${this.placeholder(value)}`);
    return this;
  }

  eqIgnoreCase(column: string, value: string | undefined): this {
    if (isBlank(value)) return this;
    this.conditions.push(`LOWER(${column}) = LOWER(${this.placeholder(value)})`);
    return this;
  }

  raw(condition: string): this {
    this.conditions.push(condition);
    return this;
  }

  /**
   * Row-wise tuple comparison for keyset pagination: strictly before the
   * given (timestamp, id) cursor, ordered the same way as `ORDER BY
   * COALESCE(timestamp, 'infinity') DESC, id DESC`. Matches
   * idx_flashes_timestamp_id_keyset's expression text so the planner can use
   * it instead of an OFFSET-style scan.
   *
   * `timestampEpochSeconds` is decoded back through `to_timestamp(...) AT
   * TIME ZONE 'UTC'` rather than a bare `to_timestamp(...)`: the column is
   * `timestamp without time zone` and its cursor is encoded via
   * `EXTRACT(EPOCH FROM ...)`, which always treats a naive timestamp as UTC
   * regardless of session timezone. `to_timestamp()` alone returns a
   * `timestamptz`, and comparing that to the naive column implicitly
   * reinterprets it in the session's timezone GUC — silently corrupting the
   * cursor (and the pagination results) on any non-UTC session. `AT TIME
   * ZONE 'UTC'` converts back to a naive UTC timestamp, making the
   * comparison timezone-independent.
   */
  keysetBefore(timestampColumn: string, idColumn: string, timestampEpochSeconds: string | null, id: string): this {
    const tsParam = this.placeholder(timestampEpochSeconds);
    const idParam = this.placeholder(id);
    this.conditions.push(
      `(COALESCE(${timestampColumn}, 'infinity'::timestamp), ${idColumn}) < (COALESCE(to_timestamp(${tsParam}::bigint) AT TIME ZONE 'UTC', 'infinity'::timestamp), ${idParam}::bigint)`
    );
    return this;
  }

  /** `WHERE a AND b`, or an empty string when there are no conditions. */
  clause(): string {
    return this.conditions.length > 0 ? `WHERE ${this.conditions.join(" AND ")}` : "";
  }

  /** Appends LIMIT/OFFSET params and returns the SQL fragment. */
  paginate(limit: number, offset: number): string {
    return `LIMIT ${this.placeholder(limit)} OFFSET ${this.placeholder(offset)}`;
  }

  limit(limit: number): string {
    return `LIMIT ${this.placeholder(limit)}`;
  }
}
