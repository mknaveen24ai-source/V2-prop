/**
 * Versioned evaluation price catalog (PV-ROLLING-MODEL-002 spec 9.1, D14; design 4.6).
 *
 * `subscription_price_versions` holds the ten founder-approved unit prices (version 1, seeded by
 * migration 0063) and every later Admin publication. Nothing edits a row except
 * `PUBLISHED -> RETIRED` (database guard). Publication retires the current row first (the partial
 * unique index on `(plan, account_size) WHERE status = 'PUBLISHED'` is immediate) and inserts
 * `version + 1`. A renewal invoice issued after `publish` uses the new unit price; an already-issued
 * obligation keeps its `price_version_id` and `unit_price` (D14).
 *
 * Service only in Phase 5: the HTTP route and UI belong to Phase 8 (OI-8). No external call is made.
 */
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import type { DatabaseClient, DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import {
  ROLLING_ACCOUNT_SIZES,
  ROLLING_PLANS,
  assertPriceRowMatchesApproved,
  type RollingPlan,
} from "@propfirm/shared/challenge-products";
import { moneyFromString, moneyToString, roundMoney } from "@propfirm/shared/pricing";

export type SubscriptionPriceErrorCode =
  | "PRICE_INPUT_INVALID"
  | "PRICE_VERSION_CONFLICT"
  | "PRICE_CATALOG_CONTRADICTION"
  | "PRICE_PUBLICATION_ADMIN_REQUIRED";

export class SubscriptionPriceError extends Error {
  readonly code: SubscriptionPriceErrorCode;
  constructor(code: SubscriptionPriceErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "SubscriptionPriceError";
    this.code = code;
  }
}

export interface PublishedPrice {
  readonly id: string;
  readonly plan: RollingPlan;
  /** `NUMERIC(24,8)` text, e.g. `"10000.00000000"`. */
  readonly accountSize: string;
  readonly version: number;
  readonly unitPrice: string;
  readonly effectiveFrom: Date;
  readonly reason: string;
}

interface PriceRow extends QueryResultRow {
  readonly id: string;
  readonly plan: RollingPlan;
  readonly account_size: string;
  readonly version: number;
  readonly unit_price: string;
  readonly effective_from: Date;
  readonly reason: string;
}

const COLUMNS = `id, plan, account_size::text AS account_size, version, unit_price::text AS unit_price, effective_from, reason`;

function toPrice(row: PriceRow): PublishedPrice {
  return Object.freeze({
    id: row.id,
    plan: row.plan,
    accountSize: moneyToString(moneyFromString(row.account_size)),
    version: row.version,
    unitPrice: moneyToString(moneyFromString(row.unit_price)),
    effectiveFrom: row.effective_from,
    reason: row.reason,
  });
}

function normalizeSize(size: string): string {
  let parsed;
  try {
    parsed = moneyFromString(size);
  } catch {
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "size");
  }
  const text = moneyToString(parsed);
  if (!(ROLLING_ACCOUNT_SIZES as readonly string[]).includes(text))
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "size is not an offered account size");
  return text;
}

/**
 * The single PUBLISHED price of a plan and size, validated against the approved catalog (version 1
 * must equal the founder-approved value; a later version must be finite and positive). Zero or two
 * PUBLISHED rows are a catalog contradiction. With `forShare` a shared transaction advisory lock is
 * taken first, so a concurrent publication either precedes or follows this issuance entirely.
 */
export async function publishedPrice(
  executor: Pick<DatabaseTransaction, "query">,
  plan: string,
  size: string,
  options: { forShare?: boolean } = {},
): Promise<PublishedPrice> {
  const normalizedSize = normalizeSize(size);
  if (options.forShare === true) {
    // Shared advisory lock, then a fresh statement: a publication holds the same key exclusively,
    // so this read either precedes it or sees the new version (a row lock alone would let a READ
    // COMMITTED reader wait on the retired row and then find no PUBLISHED row).
    await executor.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
      priceLockKey(plan, normalizedSize),
    ]);
  }
  const rows = await executor.query<PriceRow>(
    `SELECT ${COLUMNS} FROM subscription_price_versions
      WHERE plan = $1 AND account_size = $2::numeric AND status = 'PUBLISHED'`,
    [plan, normalizedSize],
  );
  if (rows.rows.length !== 1)
    throw new SubscriptionPriceError("PRICE_CATALOG_CONTRADICTION", `${plan}/${size}`);
  const price = toPrice(rows.rows[0] as PriceRow);
  try {
    assertPriceRowMatchesApproved({
      plan: price.plan,
      accountSize: price.accountSize,
      version: price.version,
      unitPrice: price.unitPrice,
    });
  } catch {
    throw new SubscriptionPriceError(
      "PRICE_CATALOG_CONTRADICTION",
      `${plan}/${size} v${price.version}`,
    );
  }
  return price;
}

function priceLockKey(plan: string, normalizedSize: string): string {
  return `subscription-price:${plan}:${normalizedSize}`;
}

interface CheckedPublication {
  readonly size: string;
  readonly unit: ReturnType<typeof moneyFromString>;
  readonly reason: string;
}

function validatePublication(
  adminId: string,
  input: {
    readonly plan: string;
    readonly size: string;
    readonly unitPrice: string;
    readonly reason: string;
  },
): CheckedPublication {
  if (typeof adminId !== "string" || adminId.length === 0)
    throw new SubscriptionPriceError("PRICE_PUBLICATION_ADMIN_REQUIRED");
  if (!(ROLLING_PLANS as readonly string[]).includes(input.plan))
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "plan");
  const size = normalizeSize(input.size);
  let unit;
  try {
    unit = moneyFromString(input.unitPrice);
  } catch {
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "unitPrice is not a finite decimal");
  }
  if (!unit.equals(roundMoney(unit)))
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "unitPrice has more than 8 decimals");
  if (!unit.gt(0))
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "unitPrice must be positive");
  const reason = input.reason.trim();
  if (reason.length < 3 || reason.length > 1000)
    throw new SubscriptionPriceError("PRICE_INPUT_INVALID", "reason must be 3..1000 characters");
  return { size, unit, reason };
}

async function publishLocked(
  tx: DatabaseTransaction,
  adminId: string,
  plan: string,
  expectedVersion: number,
  checked: CheckedPublication,
): Promise<PublishedPrice> {
  const { size, unit, reason } = checked;
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
    priceLockKey(plan, size),
  ]);
  const current = await tx.query<PriceRow>(
    `SELECT ${COLUMNS} FROM subscription_price_versions
      WHERE plan = $1 AND account_size = $2::numeric AND status = 'PUBLISHED' FOR UPDATE`,
    [plan, size],
  );
  if (current.rows.length !== 1)
    throw new SubscriptionPriceError("PRICE_CATALOG_CONTRADICTION", `${plan}/${size}`);
  const row = current.rows[0] as PriceRow;
  if (row.version !== expectedVersion) throw new SubscriptionPriceError("PRICE_VERSION_CONFLICT");
  await tx.query(
    "UPDATE subscription_price_versions SET status = 'RETIRED', retired_at = public.prop_venturas_risk_now() WHERE id = $1 AND status = 'PUBLISHED'",
    [row.id],
  );
  const inserted = (
    await tx.query<PriceRow>(
      `INSERT INTO subscription_price_versions
         (id, plan, account_size, version, unit_price, currency, status, effective_from, reason, created_by_admin_id, created_at)
       VALUES ($1, $2, $3::numeric, $4, $5::numeric, 'USD', 'PUBLISHED', public.prop_venturas_risk_now(), $6, $7,
               public.prop_venturas_risk_now())
       RETURNING ${COLUMNS}`,
      [randomUUID(), plan, size, row.version + 1, moneyToString(unit), reason, adminId],
    )
  ).rows[0];
  if (inserted === undefined) throw new Error("PRICE_NOT_PUBLISHED");
  return toPrice(inserted);
}

export class SubscriptionPriceService {
  constructor(private readonly database: DatabaseClient) {}

  /** The ten effective prices (one PUBLISHED row per plan and size), validated. */
  async listEffective(): Promise<readonly PublishedPrice[]> {
    const out: PublishedPrice[] = [];
    for (const plan of ROLLING_PLANS)
      for (const size of ROLLING_ACCOUNT_SIZES)
        out.push(await publishedPrice(this.database, plan, size));
    return out;
  }

  /** Every version of one plan and size, newest first (published and retired). */
  async history(
    plan: string,
    size: string,
  ): Promise<readonly (PublishedPrice & { status: string })[]> {
    const rows = await this.database.query<PriceRow & { status: string }>(
      `SELECT ${COLUMNS}, status FROM subscription_price_versions
        WHERE plan = $1 AND account_size = $2::numeric ORDER BY version DESC`,
      [plan, normalizeSize(size)],
    );
    return rows.rows.map((row) => Object.freeze({ ...toPrice(row), status: row.status }));
  }

  /**
   * Publishes the next version of one price. `expectedVersion` is the version the Admin saw as
   * PUBLISHED; a stale caller gets `PRICE_VERSION_CONFLICT`. `unitPrice` must be finite, positive and
   * at most 8 decimals. The current row is locked `FOR UPDATE`, retired, then `version + 1` inserted.
   */
  async publish(
    adminId: string,
    input: {
      readonly plan: string;
      readonly size: string;
      readonly unitPrice: string;
      readonly reason: string;
      readonly expectedVersion: number;
    },
  ): Promise<PublishedPrice> {
    const checked = validatePublication(adminId, input);
    return await withTransaction(
      this.database.pool,
      (tx: DatabaseTransaction) =>
        publishLocked(tx, adminId, input.plan, input.expectedVersion, checked),
      { maximumAttempts: 3 },
    );
  }

  /**
   * Transaction-capable entry point (Phase 8, design 4.6): the caller owns the transaction, so its
   * idempotency claim and audit event commit or roll back together with the publication. Same
   * validation, catalog lock and retire-then-insert as `publish`; nothing is committed here.
   */
  async publishWithin(
    tx: DatabaseTransaction,
    adminId: string,
    input: {
      readonly plan: string;
      readonly size: string;
      readonly unitPrice: string;
      readonly reason: string;
      readonly expectedVersion: number;
    },
  ): Promise<PublishedPrice> {
    return publishLocked(
      tx,
      adminId,
      input.plan,
      input.expectedVersion,
      validatePublication(adminId, input),
    );
  }
}
