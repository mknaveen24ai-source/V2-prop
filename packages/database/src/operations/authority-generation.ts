import type { DatabaseTransaction } from "../transactions/index.js";
import type { LifecycleAuthorityPhase } from "../schema/trading/lifecycle-authority-state.js";

/** The owner generation a rolling-model API, Worker or Engine process must find in the database (migration 0066). */
export const ROLLING_AUTHORITY_GENERATION = 1;

type Queryable = Pick<DatabaseTransaction, "query">;

export type AuthorityGenerationErrorCode =
  "AUTHORITY_GENERATION_MISMATCH" | "AUTHORITY_STATE_UNREADABLE";

export interface LifecycleAuthoritySnapshot {
  readonly generation: number;
  readonly phase: LifecycleAuthorityPhase;
  readonly manifestSha256: string | null;
  readonly watermark: Readonly<Record<string, unknown>> | null;
  /** Microsecond-precision UTC text, never a JS Date (spec instant convention). */
  readonly frozenAtText: string | null;
  readonly switchedAtText: string | null;
  readonly version: bigint;
}

export class AuthorityGenerationMismatchError extends Error {
  readonly code = "AUTHORITY_GENERATION_MISMATCH" as const;
  constructor(
    readonly expected: string,
    readonly actualPhase: LifecycleAuthorityPhase,
    readonly actualGeneration: number,
  ) {
    super(
      `AUTHORITY_GENERATION_MISMATCH: expected ${expected}, found ${actualPhase} (generation ${actualGeneration})`,
    );
    this.name = "AuthorityGenerationMismatchError";
  }
}

export class AuthorityStateUnreadableError extends Error {
  readonly code = "AUTHORITY_STATE_UNREADABLE" as const;
  constructor(detail: string, cause?: unknown) {
    super(`AUTHORITY_STATE_UNREADABLE: ${detail}`, cause === undefined ? undefined : { cause });
    this.name = "AuthorityStateUnreadableError";
  }
}

export function isAuthorityGenerationError(
  error: unknown,
): error is AuthorityGenerationMismatchError | AuthorityStateUnreadableError {
  return (
    error instanceof AuthorityGenerationMismatchError ||
    error instanceof AuthorityStateUnreadableError
  );
}

interface AuthorityRow {
  generation: unknown;
  phase: unknown;
  manifest_sha256: unknown;
  watermark: unknown;
  frozen_at: unknown;
  switched_at: unknown;
  version: unknown;
}

const PHASES: ReadonlySet<string> = new Set(["PREPARING", "FROZEN", "LIVE"]);
const TS = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const textOrNull = (value: unknown, name: string): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new AuthorityStateUnreadableError(`${name} is not text`);
  return value;
};

/** Reads the singleton generation row. Any failure or malformed row is AUTHORITY_STATE_UNREADABLE (fail closed). */
export async function readAuthorityState(
  queryable: Queryable,
): Promise<LifecycleAuthoritySnapshot> {
  let row: AuthorityRow | undefined;
  try {
    const result = await queryable.query<AuthorityRow & Record<string, unknown>>(
      `SELECT generation::int AS generation, phase, manifest_sha256, watermark,
              ${TS("frozen_at")} AS frozen_at, ${TS("switched_at")} AS switched_at,
              version::text AS version
         FROM public.lifecycle_authority_state WHERE singleton`,
      [],
    );
    row = result.rows[0];
  } catch (error) {
    throw new AuthorityStateUnreadableError("the generation row could not be read", error);
  }
  if (!row) throw new AuthorityStateUnreadableError("the generation row is missing");
  if (typeof row.phase !== "string" || !PHASES.has(row.phase))
    throw new AuthorityStateUnreadableError("the phase is not recognised");
  if (typeof row.generation !== "number" || !Number.isInteger(row.generation))
    throw new AuthorityStateUnreadableError("the generation is not an integer");
  if (typeof row.version !== "string" || !/^\d+$/.test(row.version))
    throw new AuthorityStateUnreadableError("the version is not a non-negative integer");
  const watermark = row.watermark;
  if (
    watermark !== null &&
    watermark !== undefined &&
    (typeof watermark !== "object" || Array.isArray(watermark))
  )
    throw new AuthorityStateUnreadableError("the watermark is not an object");
  return {
    generation: row.generation,
    phase: row.phase as LifecycleAuthorityPhase,
    manifestSha256: textOrNull(row.manifest_sha256, "manifest_sha256"),
    watermark: (watermark ?? null) as Readonly<Record<string, unknown>> | null,
    frozenAtText: textOrNull(row.frozen_at, "frozen_at"),
    switchedAtText: textOrNull(row.switched_at, "switched_at"),
    version: BigInt(row.version),
  };
}

/** Requires phase LIVE at generation ROLLING_AUTHORITY_GENERATION; returns the snapshot. */
export async function assertAuthorityLive(
  queryable: Queryable,
): Promise<LifecycleAuthoritySnapshot> {
  const state = await readAuthorityState(queryable);
  if (state.phase !== "LIVE" || state.generation !== ROLLING_AUTHORITY_GENERATION)
    throw new AuthorityGenerationMismatchError(
      `LIVE generation ${ROLLING_AUTHORITY_GENERATION}`,
      state.phase,
      state.generation,
    );
  return state;
}

/** Requires exactly the expected phase (activation and freeze preconditions use this). */
export async function assertAuthorityState(
  queryable: Queryable,
  expected: LifecycleAuthorityPhase,
): Promise<LifecycleAuthoritySnapshot> {
  if (expected === "LIVE") return assertAuthorityLive(queryable);
  const state = await readAuthorityState(queryable);
  if (state.phase !== expected)
    throw new AuthorityGenerationMismatchError(expected, state.phase, state.generation);
  return state;
}
