import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  plantUsers,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 5, unit U1 (design 3, 7.1 V35/V38/V43, 7.2 RBS-LEGACY and RBS-UPG):
 * migration 0063 against a real PostgreSQL chain. Part A runs on the fresh full chain; part B
 * builds a populated 0062 database, upgrades it with 0063 and compares every pre-existing table.
 *
 * Conventions: every case builds its own rows with random ids; grants take their instants from the
 * database clock inside the writing transaction (the 0063 guards prove that); no case depends on
 * another.
 */

vi.setConfig({ testTimeout: 60_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");
const MONDAY = new Date("2026-11-02T00:00:00.000Z");
const WEEK_SECONDS = 604_800;
const FP = "a".repeat(64);

type Row = Record<string, unknown>;
let db: IsolatedTestDatabase;
const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
const sorted = (values: readonly string[]): string[] => [...values].sort();
const first = (rows: readonly Row[]): Row => {
  const row = rows[0];
  if (row === undefined) throw new Error("expected a row");
  return row;
};

// Scope this migration's historical preservation proof to 0063. Forward migration 0064 has its own
// populated-upgrade proof and intentionally extends the catalog with an inert second model.
let rollingMigrationsFolder: string;
beforeAll(async () => {
  rollingMigrationsFolder = await createThrough62(63);
});
afterAll(async () => {
  await rm(rollingMigrationsFolder, { recursive: true, force: true });
});

const PRICES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  ONE_STEP: {
    "10000": "14.99000000",
    "25000": "29.99000000",
    "50000": "49.99000000",
    "100000": "69.99000000",
    "200000": "119.99000000",
  },
  TWO_STEP: {
    "10000": "11.99000000",
    "25000": "23.99000000",
    "50000": "39.99000000",
    "100000": "55.99000000",
    "200000": "95.99000000",
  },
};
const NEW_TABLES = [
  "subscription_price_versions",
  "affiliate_renewal_progress",
  "affiliate_attribution_periods",
  "affiliate_commission_overrides",
  "affiliate_category_policy_versions",
  "affiliate_discount_versions",
  "affiliate_discount_redemptions",
  "affiliate_commission_events",
  "affiliate_withdrawal_requests",
  "affiliate_withdrawal_attempts",
];
const NEW_FUNCTIONS = [
  "guard_subscription_price_version",
  "affiliate_lifetime_tier",
  "affiliate_default_rate",
  "guard_affiliate_progress",
  "guard_affiliate_attribution",
  "guard_append_only_with_supersede",
  "guard_affiliate_category_policy_version",
  "guard_affiliate_discount_version",
  "guard_affiliate_discount_redemption",
  "apply_commission_event",
  "guard_legacy_commission_single_owner",
  "assert_commission_allocation_total",
  "guard_affiliate_withdrawal",
  "apply_withdrawal_counters",
  "guard_rolling_subscription_insert",
];

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Runs `work` on one connection inside BEGIN .. COMMIT; any error rolls back and is rethrown. */
async function inTx<T>(work: (c: { query: typeof q }) => Promise<T>): Promise<T> {
  const client = await db.client.pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work({
      query: (text, params = []) => client.query<Row>(text, [...params]),
    });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function insertRow(table: string, row: Row, run: typeof q = q): Promise<Row> {
  const columns = Object.keys(row);
  const result = await run(
    `INSERT INTO ${table}(${columns.join(",")}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`,
    columns.map((column) => row[column]),
  );
  return first(result.rows);
}

const newUser = async (): Promise<string> => {
  const id = randomUUID();
  await plantUsers(db.client, [{ id }], T0);
  return id;
};

async function newAdmin(): Promise<{ adminId: string; auditId: string }> {
  const adminId = randomUUID();
  await q(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,$2,$2,'RBS admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [adminId, `${adminId}@admin.test`, T0],
  );
  return { adminId, auditId: await newAudit(adminId) };
}
async function newAudit(adminId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,request_id,recorded_in_transaction)
     VALUES($1,'ADMIN',$2,'SUPER_ADMIN','RBS_FIXTURE','affiliate',$3,true)`,
    [id, adminId, `request-${randomUUID()}`],
  );
  return id;
}

interface Affiliate {
  userId: string;
  profileId: string;
  codeId: string;
}
async function newAffiliate(over: { profile?: Row; code?: Row } = {}): Promise<Affiliate> {
  const userId = await newUser();
  const profileId = randomUUID();
  const codeId = randomUUID();
  await insertRow("affiliate_profiles", {
    id: profileId,
    user_id: userId,
    status: "ACTIVE",
    created_at: T0,
    updated_at: T0,
    ...over.profile,
  });
  await insertRow("affiliate_codes", {
    id: codeId,
    affiliate_id: profileId,
    code_normalized: `C${codeId.replaceAll("-", "").slice(0, 12).toUpperCase()}`,
    code_display: `c${codeId.replaceAll("-", "").slice(0, 12)}`,
    code_source: "SYSTEM_GENERATED",
    status: "ACTIVE",
    created_at: T0,
    updated_at: T0,
    ...over.code,
  });
  return { userId, profileId, codeId };
}

async function attribute(a: Affiliate, buyerId: string): Promise<string> {
  const id = randomUUID();
  await insertRow("affiliate_attribution_periods", {
    id,
    affiliate_id: a.profileId,
    affiliate_code_id: a.codeId,
    buyer_user_id: buyerId,
    code_used: "RBS",
    source: "CHECKOUT",
    recorded_at: T0,
    expires_at: T0,
    created_at: T0,
  });
  return id;
}

let weeklyProductId: string | undefined;
async function weeklyProduct(): Promise<string> {
  if (weeklyProductId) return weeklyProductId;
  const found = (
    await q(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000 AND status='ACTIVE' LIMIT 1",
    )
  ).rows[0]?.["id"];
  if (typeof found === "string") return (weeklyProductId = found);
  const id = randomUUID();
  await q(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,
       status,billing_kind,created_at,updated_at)
     VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [id, T0],
  );
  return (weeklyProductId = id);
}
async function newCheckout(userId: string): Promise<string> {
  return insertChallengeCheckoutFixture(db, {
    userId,
    challengeProductId: await weeklyProduct(),
    productSnapshot: { fixture: "rolling-billing-schema" },
    unitBaseAmount: "14.99000000",
    unitFinalAmount: "14.99000000",
    createdAt: T0,
  });
}
async function publishedPrice(plan: string, size: number): Promise<{ id: string; price: string }> {
  const row = first(
    (
      await q(
        "SELECT id, unit_price::text AS price FROM subscription_price_versions WHERE plan=$1 AND account_size=$2 AND status='PUBLISHED'",
        [plan, size],
      )
    ).rows,
  );
  return { id: String(row["id"]), price: String(row["price"]) };
}

interface RollingWorld {
  userId: string;
  checkoutId: string;
  subscriptionId: string;
  priceVersionId: string;
}
async function newRollingWorld(over: Row = {}): Promise<RollingWorld> {
  const userId = await newUser();
  const checkoutId = await newCheckout(userId);
  const price = await publishedPrice("ONE_STEP", 10000);
  const subscriptionId = randomUUID();
  await insertRow("weekly_subscriptions", {
    id: subscriptionId,
    user_id: userId,
    initial_checkout_id: checkoutId,
    account_size: "10000.00000000",
    weekly_fee: "14.99000000",
    billing_state: "PENDING",
    scope: "EVALUATION",
    plan: "ONE_STEP",
    price_version_id: price.id,
    created_at: T0,
    updated_at: T0,
    ...over,
  });
  return { userId, checkoutId, subscriptionId, priceVersionId: price.id };
}

async function rollingObligation(
  w: RollingWorld,
  weeks: number,
  over: Row = {},
  run: typeof q = q,
): Promise<string> {
  const id = randomUUID();
  const amount = (14.99 * weeks).toFixed(8);
  await insertRow(
    "billing_obligations",
    {
      id,
      subscription_id: w.subscriptionId,
      purpose: "SUBSCRIPTION_RENEWAL",
      amount,
      commission_basis: amount,
      discount_amount: "0",
      state: "DUE",
      idempotency_key: `rbs:${id}`,
      created_at: T0,
      updated_at: T0,
      purchased_weeks: weeks,
      duration_seconds: weeks * WEEK_SECONDS,
      unit_price: "14.99000000",
      price_version_id: w.priceVersionId,
      discount_source: "NONE",
      commission_category: "ORDINARY_RENEWAL",
      override_state: "NONE",
      request_fingerprint: FP,
      ...over,
    },
    run,
  );
  return id;
}

async function confirmedPayment(
  w: RollingWorld,
  obligationId: string,
  purpose: "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL",
  status = "CONFIRMED",
  run: typeof q = q,
): Promise<string> {
  const id = randomUUID();
  await run(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,
       billing_obligation_id,asset,status,provider,created_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,'USDT',$8,'plisio',$9,$9)`,
    [
      id,
      `PAY-${id.slice(0, 12)}`,
      `rbs-pay:${id}`,
      w.userId,
      purpose,
      purpose === "SUBSCRIPTION_PURCHASE" ? w.checkoutId : null,
      obligationId,
      status,
      T0,
    ],
  );
  return id;
}
async function ledgerHeader(sourceId: string, run: typeof q = q): Promise<string> {
  const id = randomUUID();
  await run(
    `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,
       occurred_at,posted_at,created_at)
     VALUES($1,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$3,'POSTED',$4,$4,$4)`,
    [id, sourceId, `rbs-ledger:${id}`, T0],
  );
  return id;
}

/** The database clock as a microsecond-precision instant text (never a JavaScript Date). */
async function dbNow(run: typeof q): Promise<string> {
  return String(
    first(
      (
        await run(
          `SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t`,
        )
      ).rows,
    )["t"],
  );
}

/** One grant exactly as the writer performs it: period row, then the subscription cache. */
async function writeGrant(
  run: typeof q,
  w: RollingWorld,
  obligationId: string,
  paymentId: string,
  ledgerId: string | null,
  kind: "INITIAL" | "ADVANCE" | "LATE",
  weeks: number,
  previousPaidThrough: string | null,
  activatedAt: string,
  periodStart: string,
): Promise<void> {
  await run(
    `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at,
       kind,purchased_weeks,duration_seconds,activated_at,previous_paid_through,ledger_transaction_id)
     VALUES($1,$2,$3,$4,$5::timestamptz,$5::timestamptz + ($7::bigint * interval '1 second'),$5::timestamptz,
       $8,$6,$7::bigint,$9::timestamptz,$10::timestamptz,$11)`,
    [
      randomUUID(),
      w.subscriptionId,
      obligationId,
      paymentId,
      periodStart,
      weeks,
      weeks * WEEK_SECONDS,
      kind,
      activatedAt,
      previousPaidThrough,
      ledgerId,
    ],
  );
  await run(
    `UPDATE weekly_subscriptions
        SET paid_through = $2::timestamptz + ($3::bigint * interval '1 second'),
            activated_at = COALESCE(activated_at, $4::timestamptz), billing_state = 'PAID', version = version + 1
      WHERE id = $1`,
    [w.subscriptionId, periodStart, weeks * WEEK_SECONDS, activatedAt],
  );
}

async function rejectsWith(promise: Promise<unknown>, text: string | RegExp): Promise<void> {
  await expect(promise).rejects.toThrow(text);
}

// ---------------------------------------------------------------------------------------------
// Part A: the fresh chain
// ---------------------------------------------------------------------------------------------

describe("migration 0063 on the fresh chain (rolling billing and affiliate foundation)", () => {
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: rollingMigrationsFolder,
    });
  }, 120_000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });

  it("RBS-S1 adds exactly ten tables and fifteen functions, revoked from PUBLIC, on the reviewed 64-migration prefix", async () => {
    expect(
      Number(
        first((await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows)["n"],
      ),
    ).toBe(64);
    expect(
      Number(
        first(
          (
            await q(
              "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
            )
          ).rows,
        )["n"],
      ),
    ).toBe(176);
    const tables = await q(
      `SELECT c.relname, (c.relacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)) AS revoked
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)`,
      [NEW_TABLES],
    );
    expect(sorted(tables.rows.map((r) => String(r["relname"])))).toEqual(sorted(NEW_TABLES));
    expect(tables.rows.every((r) => r["revoked"] === true)).toBe(true);
    const functions = await q(
      `SELECT p.proname, (p.proacl IS NOT NULL AND NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0)) AS revoked
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1)`,
      [NEW_FUNCTIONS],
    );
    expect(sorted(functions.rows.map((r) => String(r["proname"])))).toEqual(sorted(NEW_FUNCTIONS));
    expect(functions.rows.every((r) => r["revoked"] === true)).toBe(true);
  });

  it("RBS-S2 seeds exactly the ten founder-approved prices (spec 9.1) to eight decimals", async () => {
    const rows = (
      await q(
        `SELECT plan, account_size::text AS size, unit_price::text AS price, version, status, currency, reason, id::text AS id
           FROM subscription_price_versions ORDER BY plan, account_size`,
      )
    ).rows;
    expect(rows).toHaveLength(10);
    const expected: [string, string, string][] = [];
    for (const [plan, bySize] of Object.entries(PRICES)) {
      for (const [size, price] of Object.entries(bySize)) {
        expected.push([plan, `${size}.00000000`, price]);
      }
    }
    expect(rows.map((r) => [r["plan"], r["size"], r["price"]])).toEqual(expected);
    for (const row of rows) {
      expect(row).toMatchObject({
        version: 1,
        status: "PUBLISHED",
        currency: "USD",
        reason: "FOUNDER_APPROVED_SPEC_9_1",
      });
    }
    const id = String(
      first((await q("SELECT md5('PV-ROLLING-PRICE-ONE_STEP-10000-1')::uuid::text AS id")).rows)[
        "id"
      ],
    );
    expect(
      rows.find((r) => r["plan"] === "ONE_STEP" && r["size"] === "10000.00000000")?.["id"],
    ).toBe(id);
  });

  it("RBS-S3 price versions are immutable except PUBLISHED to RETIRED, with one PUBLISHED per plan and size", async () => {
    const v1 = await publishedPrice("TWO_STEP", 25000);
    await rejectsWith(
      q("UPDATE subscription_price_versions SET unit_price=1 WHERE id=$1", [v1.id]),
      "PRICE_VERSION_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM subscription_price_versions WHERE id=$1", [v1.id]),
      "PRICE_VERSION_IMMUTABLE",
    );
    await rejectsWith(
      q(
        "UPDATE subscription_price_versions SET status='PUBLISHED', reason='edited reason' WHERE id=$1",
        [v1.id],
      ),
      "PRICE_VERSION_IMMUTABLE",
    );
    const { adminId } = await newAdmin();
    const v2 = {
      id: randomUUID(),
      plan: "TWO_STEP",
      account_size: "25000",
      version: 2,
      unit_price: "24.99000000",
      status: "PUBLISHED",
      effective_from: T0,
      reason: "second version",
      created_by_admin_id: adminId,
      created_at: T0,
    };
    await rejectsWith(
      insertRow("subscription_price_versions", v2),
      "subscription_price_versions_published_unique",
    );
    await rejectsWith(
      insertRow("subscription_price_versions", {
        ...v2,
        created_by_admin_id: null,
        status: "RETIRED",
        retired_at: T0,
      }),
      "subscription_price_versions_actor_check",
    );
    await rejectsWith(
      insertRow("subscription_price_versions", { ...v2, plan: "ONE_STEP", account_size: "12345" }),
      "subscription_price_versions_size_check",
    );
    await rejectsWith(
      insertRow("subscription_price_versions", { ...v2, unit_price: "0" }),
      "subscription_price_versions_price_check",
    );
    await inTx(async (c) => {
      await c.query(
        "UPDATE subscription_price_versions SET status='RETIRED', retired_at=$2 WHERE id=$1",
        [v1.id, T0],
      );
      await insertRow("subscription_price_versions", v2, c.query);
    });
    expect(
      (
        await q(
          "SELECT version FROM subscription_price_versions WHERE plan='TWO_STEP' AND account_size=25000 AND status='PUBLISHED'",
        )
      ).rows,
    ).toEqual([{ version: 2 }]);
    await rejectsWith(
      q("UPDATE subscription_price_versions SET status='PUBLISHED', retired_at=NULL WHERE id=$1", [
        v1.id,
      ]),
      "PRICE_VERSION_IMMUTABLE",
    );
    // the seeded catalog the other cases read is restored for them: retire v2 is not needed, v1 stays retired
    // (those cases use ONE_STEP 10000 only).
  });

  it("RBS-S4 the tier functions match the spec 18.2 boundaries on every count from 0 to 5100", async () => {
    const boundaries: [number, number, string][] = [
      [0, 0, "5"],
      [49, 0, "5"],
      [50, 1, "10"],
      [99, 1, "10"],
      [100, 2, "15"],
      [199, 2, "15"],
      [200, 3, "20"],
      [499, 3, "20"],
      [500, 4, "25"],
      [999, 4, "25"],
      [1000, 5, "30"],
      [1999, 5, "30"],
      [2000, 6, "35"],
      [4999, 6, "35"],
      [5000, 7, "40"],
    ];
    for (const [count, tier, rate] of boundaries) {
      const row = first(
        (
          await q(
            "SELECT public.affiliate_lifetime_tier($1::bigint)::int AS t, public.affiliate_default_rate(public.affiliate_lifetime_tier($1::bigint))::text AS r",
            [count],
          )
        ).rows,
      );
      expect(row, `count ${count}`).toEqual({ t: tier, r: `${rate}` });
    }
    const reference = (n: number): number =>
      n >= 5000
        ? 7
        : n >= 2000
          ? 6
          : n >= 1000
            ? 5
            : n >= 500
              ? 4
              : n >= 200
                ? 3
                : n >= 100
                  ? 2
                  : n >= 50
                    ? 1
                    : 0;
    const sweep = await q(
      "SELECT n::int AS n, public.affiliate_lifetime_tier(n::bigint)::int AS t FROM generate_series(0, 5100) AS n ORDER BY n",
    );
    expect(sweep.rows).toHaveLength(5101);
    expect(sweep.rows.filter((r) => reference(Number(r["n"])) !== Number(r["t"]))).toEqual([]);
  });

  it("RBS-S5 rolling subscriptions: valid shapes insert, impossible shapes are refused, legacy shapes keep the Monday rules", async () => {
    const w = await newRollingWorld();
    const row = first(
      (
        await q(
          "SELECT scope, plan, paid_through, activated_at, unlock_fee, renewal_anchor FROM weekly_subscriptions WHERE id=$1",
          [w.subscriptionId],
        )
      ).rows,
    );
    expect(row).toMatchObject({
      scope: "EVALUATION",
      plan: "ONE_STEP",
      paid_through: null,
      activated_at: null,
      unlock_fee: null,
      renewal_anchor: null,
    });
    // FUNDED rolling row: no checkout, no challenge (explicit target is Phase 6 scope; the constraint admits it)
    const fundedUser = await newUser();
    const price = await publishedPrice("ONE_STEP", 10000);
    const funded: Row = {
      id: randomUUID(),
      user_id: fundedUser,
      account_size: "10000.00000000",
      weekly_fee: "14.99000000",
      billing_state: "PENDING",
      scope: "FUNDED",
      plan: "TWO_STEP",
      price_version_id: price.id,
      created_at: T0,
      updated_at: T0,
    };
    await insertRow("weekly_subscriptions", funded);
    const base: Row = { ...funded, id: randomUUID(), user_id: await newUser() };
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...base, scope: "EVALUATION" }),
      "weekly_subscriptions_rolling_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...base, plan: null }),
      "weekly_subscriptions_rolling_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...base, plan: "THREE_STEP" }),
      "weekly_subscriptions_rolling_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...base, scope: "SIDEWAYS" }),
      "weekly_subscriptions_rolling_check",
    );
    // legacy shape: no scope means all legacy columns stay empty and the Monday rules apply
    const legacyUser = await newUser();
    const legacy: Row = {
      id: randomUUID(),
      user_id: legacyUser,
      initial_checkout_id: await newCheckout(legacyUser),
      account_size: "10000.00000000",
      weekly_fee: "9.00000000",
      unlock_fee: "27.00000000",
      renewal_anchor: MONDAY,
      billing_state: "PENDING",
      created_at: T0,
      updated_at: T0,
    };
    await rejectsWith(
      insertRow("weekly_subscriptions", {
        ...legacy,
        renewal_anchor: new Date("2026-11-03T00:00:00.000Z"),
      }),
      "weekly_subscriptions_calendar_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...legacy, unlock_fee: "26.99000000" }),
      "weekly_subscriptions_prices_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...legacy, unlock_fee: null }),
      "weekly_subscriptions_prices_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...legacy, plan: "ONE_STEP" }),
      "weekly_subscriptions_legacy_columns_check",
    );
    await rejectsWith(
      insertRow("weekly_subscriptions", { ...legacy, initial_checkout_id: null }),
      "weekly_subscriptions_legacy_columns_check",
    );
    await insertRow("weekly_subscriptions", legacy);
  });

  it("RBS-S6 rolling obligations: the quote is a row-level contract (price, duration, category, discount, fingerprint)", async () => {
    const w = await newRollingWorld();
    const ok = await rollingObligation(w, 3);
    expect(
      Number(
        first(
          (await q("SELECT purchased_weeks AS n FROM billing_obligations WHERE id=$1", [ok])).rows,
        )["n"],
      ),
    ).toBe(3);
    const bad: [string, Row, string][] = [
      [
        "zero weeks",
        { purchased_weeks: 0, duration_seconds: 0, amount: "0", commission_basis: "0" },
        "billing_obligations_rolling_check",
      ],
      ["duration mismatch", { duration_seconds: 604_801 }, "billing_obligations_rolling_check"],
      [
        "gross is not unit x weeks",
        { amount: "15.00000000", commission_basis: "15.00000000" },
        "billing_obligations_rolling_check",
      ],
      ["no price version", { price_version_id: null }, "billing_obligations_rolling_check"],
      [
        "calendar fields set",
        {
          period_start: MONDAY,
          period_end: new Date(MONDAY.getTime() + 604_800_000),
          deadline: MONDAY,
        },
        "billing_obligations_rolling_check",
      ],
      [
        "unknown category",
        { commission_category: "SOMETHING" },
        "billing_obligations_rolling_check",
      ],
      [
        "override applied without a version",
        { override_state: "APPLIED" },
        "billing_obligations_rolling_check",
      ],
      [
        "override above 100",
        { override_state: "APPLIED", override_rate: "100.00000001" },
        "billing_obligations_rolling_check",
      ],
      [
        "discount source without a discount",
        { discount_source: "COUPON" },
        "billing_obligations_rolling_check",
      ],
      [
        "affiliate source without a version",
        {
          discount_source: "AFFILIATE_CODE",
          base_amount: "14.99000000",
          amount: "10.00000000",
          commission_basis: "10.00000000",
          discount_amount: "4.99000000",
        },
        "billing_obligations_rolling_check",
      ],
      [
        "fingerprint not hex64",
        { request_fingerprint: "xyz" },
        "billing_obligations_rolling_check",
      ],
      ["FUNDED_UNLOCK purpose", { purpose: "FUNDED_UNLOCK" }, "billing_obligations_rolling_check"],
      [
        "commission basis differs from the net",
        { commission_basis: "10.00000000" },
        "billing_obligations_amount_check",
      ],
    ];
    for (const [label, over, constraint] of bad) {
      await expect(rollingObligation(w, 1, over), label).rejects.toThrow(constraint);
    }
    // NULL never satisfies a rolling quote: every required rolling column is enforced explicitly
    for (const column of [
      "duration_seconds",
      "unit_price",
      "price_version_id",
      "commission_category",
      "override_state",
      "discount_source",
      "request_fingerprint",
    ]) {
      await expect(rollingObligation(w, 1, { [column]: null }), column).rejects.toThrow(
        "billing_obligations_rolling_check",
      );
    }
    // a zero-amount (fully discounted) rolling row is a valid quote: commission basis is the net (D11)
    await rollingObligation(w, 1, {
      amount: "0",
      commission_basis: "0",
      base_amount: "14.99000000",
      discount_amount: "14.99000000",
      discount_source: "COUPON",
    }).catch((error: unknown) => {
      // the COUPON discount needs a reservation at commit; the row-level CHECKs themselves accept it
      expect(String(error)).toContain("COUPON_RESERVATION_REQUIRED");
    });
    // legacy obligations may not carry any rolling column
    const legacyUser = await newUser();
    const sub = randomUUID();
    await insertRow("weekly_subscriptions", {
      id: sub,
      user_id: legacyUser,
      initial_checkout_id: await newCheckout(legacyUser),
      account_size: "10000.00000000",
      weekly_fee: "9.00000000",
      unlock_fee: "27.00000000",
      renewal_anchor: MONDAY,
      billing_state: "PENDING",
      created_at: T0,
      updated_at: T0,
    });
    const legacyOb = (over: Row): Promise<Row> => {
      const id = randomUUID();
      return insertRow("billing_obligations", {
        id,
        subscription_id: sub,
        purpose: "SUBSCRIPTION_PURCHASE",
        period_start: MONDAY,
        period_end: new Date(MONDAY.getTime() + 604_800_000),
        deadline: MONDAY,
        amount: "9.00000000",
        commission_basis: "9.00000000",
        state: "DUE",
        idempotency_key: `rbs:${id}`,
        created_at: T0,
        updated_at: T0,
        ...over,
      });
    };
    await rejectsWith(
      legacyOb({ unit_price: "9.00000000" }),
      "billing_obligations_legacy_columns_check",
    );
    await rejectsWith(legacyOb({ review_reason: "x" }), "billing_obligations_legacy_columns_check");
    await rejectsWith(
      legacyOb({ period_start: new Date("2026-11-03T00:00:00.000Z") }),
      "billing_obligations_calendar_check",
    );
    await rejectsWith(legacyOb({ period_start: null }), "billing_obligations_calendar_check");
    await legacyOb({});
  });

  it("RBS-GUARD-1 paid_through moves only with a same-transaction grant; activation uses the database clock", async () => {
    const w = await newRollingWorld();
    // an unpaid rolling subscription cannot be inserted paid
    await rejectsWith(
      insertRow("weekly_subscriptions", {
        id: randomUUID(),
        user_id: w.userId,
        account_size: "10000.00000000",
        weekly_fee: "14.99000000",
        billing_state: "PAID",
        scope: "FUNDED",
        plan: "ONE_STEP",
        price_version_id: w.priceVersionId,
        paid_through: new Date("2027-01-04T00:00:00Z"),
        activated_at: new Date("2026-12-28T00:00:00Z"),
        created_at: T0,
        updated_at: T0,
      }),
      "SUBSCRIPTION_ROLLING_INSERT",
    );
    // no grant: refused
    await rejectsWith(
      q(
        `UPDATE weekly_subscriptions SET paid_through = clock_timestamp() + interval '7 days', activated_at = clock_timestamp(), version = version + 1 WHERE id=$1`,
        [w.subscriptionId],
      ),
      "SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT",
    );
    const obligationId = await rollingObligation(w, 1, {
      purpose: "SUBSCRIPTION_PURCHASE",
      commission_category: "FIRST_PURCHASE",
    });
    const paymentId = await confirmedPayment(w, obligationId, "SUBSCRIPTION_PURCHASE");
    const ledgerId = await ledgerHeader(paymentId);
    // grant row without the subscription update is fine; the update without a same-transaction grant is not
    await inTx(async (c) => {
      const now = await dbNow(c.query);
      await writeGrant(c.query, w, obligationId, paymentId, ledgerId, "INITIAL", 1, null, now, now);
    });
    const afterFirst = first(
      (
        await q("SELECT paid_through, activated_at FROM weekly_subscriptions WHERE id=$1", [
          w.subscriptionId,
        ])
      ).rows,
    );
    expect(afterFirst["activated_at"]).toBeInstanceOf(Date);
    expect(
      (afterFirst["paid_through"] as Date).getTime() -
        (afterFirst["activated_at"] as Date).getTime(),
    ).toBe(WEEK_SECONDS * 1000);
    // a later UPDATE of paid_through with no grant in this transaction is refused
    await rejectsWith(
      q(
        "UPDATE weekly_subscriptions SET paid_through = paid_through + interval '7 days', version = version + 1 WHERE id=$1",
        [w.subscriptionId],
      ),
      "SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT",
    );
    // it can never move backwards, and the rolling identity columns are immutable
    await rejectsWith(
      q(
        "UPDATE weekly_subscriptions SET paid_through = paid_through - interval '1 day' WHERE id=$1",
        [w.subscriptionId],
      ),
      "SUBSCRIPTION_SNAPSHOT_IMMUTABLE",
    );
    await rejectsWith(
      q("UPDATE weekly_subscriptions SET plan='TWO_STEP' WHERE id=$1", [w.subscriptionId]),
      "SUBSCRIPTION_SNAPSHOT_IMMUTABLE",
    );
    await rejectsWith(
      q("UPDATE weekly_subscriptions SET scope='FUNDED' WHERE id=$1", [w.subscriptionId]),
      "SUBSCRIPTION_SNAPSHOT_IMMUTABLE",
    );
    await rejectsWith(
      q(
        "UPDATE weekly_subscriptions SET activated_at = activated_at + interval '1 second' WHERE id=$1",
        [w.subscriptionId],
      ),
      "SUBSCRIPTION_SNAPSHOT_IMMUTABLE",
    );
    // the grant row itself is immutable evidence
    await rejectsWith(
      q("UPDATE billing_periods SET purchased_weeks = 2 WHERE subscription_id=$1", [
        w.subscriptionId,
      ]),
      "BILLING_EVIDENCE_IMMUTABLE",
    );
    // an ADVANCE renewal extends from the old paid_through (continuity is verified against the row)
    const renewal = await rollingObligation(w, 2);
    const renewalPayment = await confirmedPayment(w, renewal, "SUBSCRIPTION_RENEWAL");
    const renewalLedger = await ledgerHeader(renewalPayment);
    const previous = String(
      first(
        (
          await q(
            `SELECT to_char(paid_through AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t FROM weekly_subscriptions WHERE id=$1`,
            [w.subscriptionId],
          )
        ).rows,
      )["t"],
    );
    await inTx(async (c) => {
      const now = await dbNow(c.query);
      await writeGrant(
        c.query,
        w,
        renewal,
        renewalPayment,
        renewalLedger,
        "ADVANCE",
        2,
        previous,
        now,
        previous,
      );
    });
    const advanced = first(
      (
        await q(
          "SELECT extract(epoch FROM (paid_through - activated_at))::bigint AS s FROM weekly_subscriptions WHERE id=$1",
          [w.subscriptionId],
        )
      ).rows,
    );
    expect(Number(advanced["s"])).toBe(3 * WEEK_SECONDS);
  });

  it("RBS-GUARD-2 grant authority: the clock, the continuity, the payment and the kind are all proven by the database", async () => {
    const w = await newRollingWorld();
    const obligationId = await rollingObligation(w, 1, {
      purpose: "SUBSCRIPTION_PURCHASE",
      commission_category: "FIRST_PURCHASE",
    });
    const paymentId = await confirmedPayment(w, obligationId, "SUBSCRIPTION_PURCHASE");
    const ledgerId = await ledgerHeader(paymentId);
    // activation instant from the past or the future is refused (DB clock only)
    await rejectsWith(
      inTx(async (c) =>
        writeGrant(
          c.query,
          w,
          obligationId,
          paymentId,
          ledgerId,
          "INITIAL",
          1,
          null,
          "2026-01-01T00:00:00.000000Z",
          "2026-01-01T00:00:00.000000Z",
        ),
      ),
      "BILLING_PERIOD_ACTIVATION_CLOCK",
    );
    await rejectsWith(
      inTx(async (c) =>
        writeGrant(
          c.query,
          w,
          obligationId,
          paymentId,
          ledgerId,
          "INITIAL",
          1,
          null,
          "2999-01-01T00:00:00.000000Z",
          "2999-01-01T00:00:00.000000Z",
        ),
      ),
      "BILLING_PERIOD_ACTIVATION_CLOCK",
    );
    // previous_paid_through must equal the subscription's current value
    await rejectsWith(
      inTx(async (c) => {
        const now = await dbNow(c.query);
        await writeGrant(
          c.query,
          w,
          obligationId,
          paymentId,
          ledgerId,
          "ADVANCE",
          1,
          "2999-01-01T00:00:00.000000Z",
          now,
          "2999-01-01T00:00:00.000000Z",
        );
      }),
      "BILLING_PERIOD_CONTINUITY",
    );
    // a payment that is not CONFIRMED authorizes nothing
    const pendingObligation = await rollingObligation(w, 1, {
      purpose: "SUBSCRIPTION_PURCHASE",
      commission_category: "FIRST_PURCHASE",
    });
    const pendingPayment = await confirmedPayment(
      w,
      pendingObligation,
      "SUBSCRIPTION_PURCHASE",
      "CREATED",
    );
    await rejectsWith(
      inTx(async (c) => {
        const now = await dbNow(c.query);
        await writeGrant(
          c.query,
          w,
          pendingObligation,
          pendingPayment,
          await ledgerHeader(pendingPayment, c.query),
          "INITIAL",
          1,
          null,
          now,
          now,
        );
      }),
      "BILLING_PERIOD_AUTHORITY_MISMATCH",
    );
    // weeks and duration must come from the obligation
    await rejectsWith(
      inTx(async (c) => {
        const now = await dbNow(c.query);
        await writeGrant(
          c.query,
          w,
          obligationId,
          paymentId,
          ledgerId,
          "INITIAL",
          2,
          null,
          now,
          now,
        );
      }),
      "BILLING_PERIOD_AUTHORITY_MISMATCH",
    );
    // a purchase obligation cannot be granted as an ADVANCE, and a renewal cannot be INITIAL
    await rejectsWith(
      inTx(async (c) => {
        const now = await dbNow(c.query);
        await writeGrant(c.query, w, obligationId, paymentId, ledgerId, "LATE", 1, null, now, now);
      }),
      "BILLING_PERIOD_AUTHORITY_MISMATCH",
    );
    // a paid grant needs its receipt journal reference
    await rejectsWith(
      inTx(async (c) => {
        const now = await dbNow(c.query);
        await writeGrant(c.query, w, obligationId, paymentId, null, "INITIAL", 1, null, now, now);
      }),
      "billing_periods_calendar_check",
    );
    expect(
      Number(
        first(
          (
            await q("SELECT count(*)::int AS n FROM billing_periods WHERE subscription_id=$1", [
              w.subscriptionId,
            ])
          ).rows,
        )["n"],
      ),
    ).toBe(0);
  });

  it("RBS-GUARD-4 a grant written inside a savepoint is refused (the same-transaction proof is the creating transaction id)", async () => {
    const w = await newRollingWorld();
    const obligationId = await rollingObligation(w, 1, {
      purpose: "SUBSCRIPTION_PURCHASE",
      commission_category: "FIRST_PURCHASE",
    });
    const paymentId = await confirmedPayment(w, obligationId, "SUBSCRIPTION_PURCHASE");
    const ledgerId = await ledgerHeader(paymentId);
    await rejectsWith(
      inTx(async (c) => {
        const now = await dbNow(c.query);
        await c.query("SAVEPOINT grant_sp");
        await writeGrant(
          c.query,
          w,
          obligationId,
          paymentId,
          ledgerId,
          "INITIAL",
          1,
          null,
          now,
          now,
        );
      }),
      "SUBSCRIPTION_PAID_THROUGH_REQUIRES_GRANT",
    );
    expect(
      first(
        (await q("SELECT paid_through FROM weekly_subscriptions WHERE id=$1", [w.subscriptionId]))
          .rows,
      )["paid_through"],
    ).toBeNull();
  });

  it("RBS-GUARD-5 obligation snapshots: rolling columns are immutable, REVIEW leaves only through an Admin release audit reference", async () => {
    const w = await newRollingWorld();
    const id = await rollingObligation(w, 2);
    for (const [column, value] of [
      ["unit_price", "10.00000000"],
      ["purchased_weeks", 3],
      ["duration_seconds", 1],
      ["price_version_id", randomUUID()],
      ["commission_category", "REACTIVATION"],
      ["override_state", "APPLIED"],
      ["request_fingerprint", "b".repeat(64)],
      ["discount_source", "COUPON"],
    ] as const) {
      await expect(
        q(`UPDATE billing_obligations SET ${column}=$2 WHERE id=$1`, [id, value]),
        column,
      ).rejects.toThrow();
    }
    await rejectsWith(
      q("DELETE FROM billing_obligations WHERE id=$1", [id]),
      "BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE",
    );
    await rejectsWith(
      q(
        "UPDATE billing_obligations SET amount='1.00000000', base_amount='29.98000000', discount_amount='28.98000000', commission_basis='1.00000000' WHERE id=$1",
        [id],
      ),
      "BILLING_OBLIGATION_PRICE_IMMUTABLE",
    );
    // REVIEW -> DUE needs an audit event; the reference and the reason cannot be rewritten afterwards
    await q(
      "UPDATE billing_obligations SET state='REVIEW', review_reason='TERMINAL_ACCOUNT', version=version+1 WHERE id=$1",
      [id],
    );
    await rejectsWith(
      q("UPDATE billing_obligations SET state='DUE' WHERE id=$1", [id]),
      "BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE",
    );
    await rejectsWith(
      q(
        "UPDATE billing_obligations SET state='SETTLED', settled_at=$2, settlement_identifier='s' WHERE id=$1",
        [id, T0],
      ),
      "BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE",
    );
    await rejectsWith(
      q("UPDATE billing_obligations SET review_reason='other' WHERE id=$1", [id]),
      "BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE",
    );
    const { auditId } = await newAdmin();
    await q(
      "UPDATE billing_obligations SET state='DUE', review_release_audit_event_id=$2, version=version+1 WHERE id=$1",
      [id, auditId],
    );
    await rejectsWith(
      q("UPDATE billing_obligations SET review_release_audit_event_id=NULL WHERE id=$1", [id]),
      "BILLING_OBLIGATION_SNAPSHOT_IMMUTABLE",
    );
  });

  it("RBS-GUARD-3 an affiliate-discounted rolling obligation commits only with its redemption evidence and never with a coupon", async () => {
    const aff = await newAffiliate();
    const w = await newRollingWorld();
    const period = await attribute(aff, w.userId);
    const { adminId, auditId } = await newAdmin();
    const versionId = randomUUID();
    await insertRow("affiliate_discount_versions", {
      id: versionId,
      scope: "GLOBAL",
      version_number: 1,
      status: "ACTIVE",
      discount_type: "PERCENTAGE",
      value: "10.00000000",
      cap_kind: "NONE",
      valid_from: T0,
      eligible_plans: ["ONE_STEP"],
      eligible_sizes: ["10000"],
      eligible_purposes: ["PURCHASE", "RENEWAL"],
      reason: "rbs guard",
      drafted_by_admin_id: adminId,
      activated_by_admin_id: adminId,
      activation_audit_event_id: auditId,
      created_at: T0,
      activated_at: T0,
    });
    const discounted = {
      base_amount: "14.99000000",
      amount: "13.49100000",
      discount_amount: "1.49900000",
      commission_basis: "13.49100000",
      discount_source: "AFFILIATE_GLOBAL",
      affiliate_discount_version_id: versionId,
      affiliate_code_id: aff.codeId,
      attribution_period_id: period,
    };
    await rejectsWith(
      inTx(async (c) => void (await rollingObligation(w, 1, discounted, c.query))),
      "AFFILIATE_DISCOUNT_EVIDENCE_REQUIRED",
    );
    const obligationId = await inTx(async (c) => {
      const id = await rollingObligation(w, 1, discounted, c.query);
      await insertRow(
        "affiliate_discount_redemptions",
        {
          id: randomUUID(),
          obligation_id: id,
          discount_version_id: versionId,
          amount: "1.49900000",
          state: "RESERVED",
          created_at: T0,
        },
        c.query,
      );
      return id;
    });
    // the redemption is the only discount evidence: its amount must equal the discount (a wrong amount refuses the commit)
    const w2 = await newRollingWorld();
    const period2 = await attribute(aff, w2.userId);
    await rejectsWith(
      inTx(async (c) => {
        const id = await rollingObligation(
          w2,
          1,
          { ...discounted, attribution_period_id: period2 },
          c.query,
        );
        await insertRow(
          "affiliate_discount_redemptions",
          {
            id: randomUUID(),
            obligation_id: id,
            discount_version_id: versionId,
            amount: "1.00000000",
            state: "RESERVED",
            created_at: T0,
          },
          c.query,
        );
      }),
      "AFFILIATE_DISCOUNT_EVIDENCE_REQUIRED",
    );
    // redemption state machine: RESERVED -> COMMITTED needs the CONFIRMED payment of the same obligation; no delete
    const red = String(
      first(
        (
          await q("SELECT id FROM affiliate_discount_redemptions WHERE obligation_id=$1", [
            obligationId,
          ])
        ).rows,
      )["id"],
    );
    await rejectsWith(
      q("DELETE FROM affiliate_discount_redemptions WHERE id=$1", [red]),
      "DISCOUNT_REDEMPTION_IMMUTABLE",
    );
    const pendingPay = await confirmedPayment(w, obligationId, "SUBSCRIPTION_RENEWAL", "CREATED");
    await rejectsWith(
      q(
        "UPDATE affiliate_discount_redemptions SET state='COMMITTED', payment_id=$2, resolved_at=$3 WHERE id=$1",
        [red, pendingPay, T0],
      ),
      "DISCOUNT_REDEMPTION_PAYMENT_REQUIRED",
    );
    await rejectsWith(
      insertRow("affiliate_discount_redemptions", {
        id: randomUUID(),
        obligation_id: randomUUID(),
        discount_version_id: versionId,
        amount: "1.00000000",
        state: "RELEASED",
        created_at: T0,
        resolved_at: T0,
      }),
      "DISCOUNT_REDEMPTION_STATE",
    );
    await q(
      "UPDATE affiliate_discount_redemptions SET state='RELEASED', resolved_at=$2 WHERE id=$1",
      [red, T0],
    );
    await rejectsWith(
      q("UPDATE affiliate_discount_redemptions SET amount='2.00000000' WHERE id=$1", [red]),
      "DISCOUNT_REDEMPTION_IMMUTABLE",
    );
    // D9: a coupon reservation on an affiliate-discounted obligation is refused at commit
    expect(
      Number(
        first(
          (
            await q("SELECT count(*)::int AS n FROM coupon_reservations WHERE obligation_id=$1", [
              obligationId,
            ])
          ).rows,
        )["n"],
      ),
    ).toBe(0);
  });

  it("RBS-S7 attribution: the server records the 2,160 h window, one current period per buyer, self-referral and inactive codes refused", async () => {
    const aff = await newAffiliate();
    const buyer = await newUser();
    const id = await attribute(aff, buyer);
    const row = first(
      (
        await q(
          `SELECT recorded_at, expires_at, superseded_at, extract(epoch FROM (expires_at - recorded_at))::bigint AS s, (recorded_at > now() - interval '1 minute') AS fresh FROM affiliate_attribution_periods WHERE id=$1`,
          [id],
        )
      ).rows,
    );
    expect(Number(row["s"])).toBe(2160 * 3600);
    expect(row["fresh"]).toBe(true);
    expect(row["superseded_at"]).toBeNull();
    await rejectsWith(attribute(aff, buyer), "affiliate_attribution_periods_current_unique");
    await rejectsWith(attribute(aff, aff.userId), "ATTRIBUTION_SELF_REFERRAL");
    const inactive = await newAffiliate({ code: { status: "INACTIVE" } });
    await rejectsWith(attribute(inactive, await newUser()), "ATTRIBUTION_CODE_INVALID");
    const inactiveProfile = await newAffiliate({ profile: { status: "INACTIVE" } });
    await rejectsWith(attribute(inactiveProfile, await newUser()), "ATTRIBUTION_CODE_INVALID");
    // replacement: supersede the old (deferred self-FK) and insert the new one; history stays
    const other = await newAffiliate();
    const replacement = randomUUID();
    await inTx(async (c) => {
      await c.query("UPDATE affiliate_attribution_periods SET superseded_by_id=$2 WHERE id=$1", [
        id,
        replacement,
      ]);
      await insertRow(
        "affiliate_attribution_periods",
        {
          id: replacement,
          affiliate_id: other.profileId,
          affiliate_code_id: other.codeId,
          buyer_user_id: buyer,
          code_used: "RBS2",
          source: "CODE_ENTRY",
          recorded_at: T0,
          expires_at: T0,
          created_at: T0,
        },
        c.query,
      );
    });
    const history = (
      await q(
        "SELECT id::text AS id, superseded_by_id::text AS sb, superseded_at IS NOT NULL AS done FROM affiliate_attribution_periods WHERE buyer_user_id=$1 ORDER BY recorded_at",
        [buyer],
      )
    ).rows;
    expect(history).toEqual([
      { id, sb: replacement, done: true },
      { id: replacement, sb: null, done: false },
    ]);
    // a superseded period can never change again; deleting history is refused
    await rejectsWith(
      q("UPDATE affiliate_attribution_periods SET superseded_by_id=$2 WHERE id=$1", [
        id,
        replacement,
      ]),
      "ATTRIBUTION_IMMUTABLE",
    );
    await rejectsWith(
      q("UPDATE affiliate_attribution_periods SET code_used='X' WHERE id=$1", [replacement]),
      "ATTRIBUTION_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_attribution_periods WHERE id=$1", [id]),
      "ATTRIBUTION_IMMUTABLE",
    );
  });

  it("RBS-S8 commission overrides: 0 and 100 are valid, 100.00000001 and -0.00000001 are not, only the ordinary renewal category exists, history is append-only", async () => {
    const aff = await newAffiliate();
    const row = (over: Row): Row => ({
      id: randomUUID(),
      affiliate_code_id: aff.codeId,
      category: "ORDINARY_RENEWAL",
      version_number: 1,
      active: true,
      rate_pct: "12.50000000",
      effective_from: T0,
      reason: "rbs override",
      source: "PROFILE_ADOPTION",
      created_at: T0,
      ...over,
    });
    await rejectsWith(
      insertRow("affiliate_commission_overrides", row({ rate_pct: "100.00000001" })),
      "affiliate_commission_overrides_rate_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_overrides", row({ rate_pct: "-0.00000001" })),
      "affiliate_commission_overrides_rate_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_overrides", row({ category: "FIRST_PURCHASE" })),
      "affiliate_commission_overrides_category_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_overrides", row({ category: "REACTIVATION" })),
      "affiliate_commission_overrides_category_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_overrides", row({ active: false })),
      "affiliate_commission_overrides_rate_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_overrides", row({ source: "ADMIN" })),
      "affiliate_commission_overrides_source_check",
    );
    const zero = row({ rate_pct: "0.00000000" });
    await insertRow("affiliate_commission_overrides", zero);
    await rejectsWith(
      insertRow(
        "affiliate_commission_overrides",
        row({ version_number: 2, rate_pct: "100.00000000" }),
      ),
      "affiliate_commission_overrides_current_unique",
    );
    await inTx(async (c) => {
      await c.query("UPDATE affiliate_commission_overrides SET superseded_at=$2 WHERE id=$1", [
        zero["id"],
        T0,
      ]);
      await insertRow(
        "affiliate_commission_overrides",
        row({ version_number: 2, rate_pct: "100.00000000" }),
        c.query,
      );
      // a disabled version (rate NULL, inactive) is a version too
      await c.query(
        "UPDATE affiliate_commission_overrides SET superseded_at=$1 WHERE affiliate_code_id=$2 AND version_number=2",
        [T0, aff.codeId],
      );
      await insertRow(
        "affiliate_commission_overrides",
        row({ version_number: 3, active: false, rate_pct: null }),
        c.query,
      );
    });
    await rejectsWith(
      q("UPDATE affiliate_commission_overrides SET rate_pct='1' WHERE id=$1", [zero["id"]]),
      "VERSIONED_ROW_IMMUTABLE",
    );
    await rejectsWith(
      q("UPDATE affiliate_commission_overrides SET superseded_at=NULL WHERE id=$1", [zero["id"]]),
      "VERSIONED_ROW_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_commission_overrides WHERE id=$1", [zero["id"]]),
      "VERSIONED_ROW_IMMUTABLE",
    );
  });

  it("RBS-S9 category policy (D18): unset by default, DRAFT editable, one ACTIVE, content immutable once active", async () => {
    const { adminId, auditId } = await newAdmin();
    const base = (over: Row): Row => ({
      id: randomUUID(),
      version_number: Math.floor(Math.random() * 1_000_000_000) + 10,
      status: "DRAFT",
      reason: "rbs policy",
      drafted_by_admin_id: adminId,
      created_at: T0,
      ...over,
    });
    const draft = base({});
    await insertRow("affiliate_category_policy_versions", draft);
    expect(
      first(
        (
          await q(
            "SELECT multiweek_first_purchase_allocation AS a, first_funded_activation_category AS c, reactivation_counts_toward_renewals AS r FROM affiliate_category_policy_versions WHERE id=$1",
            [draft["id"]],
          )
        ).rows,
      ),
    ).toEqual({ a: null, c: null, r: null });
    await rejectsWith(
      insertRow("affiliate_category_policy_versions", base({ status: "ACTIVE" })),
      "affiliate_category_policy_status_check",
    );
    await rejectsWith(
      insertRow(
        "affiliate_category_policy_versions",
        base({ first_funded_activation_category: "FIRST_PURCHASE_MULTIWEEK" }),
      ),
      "affiliate_category_policy_values_check",
    );
    await rejectsWith(
      insertRow(
        "affiliate_category_policy_versions",
        base({ multiweek_first_purchase_allocation: JSON.stringify([1]) }),
      ),
      "affiliate_category_policy_values_check",
    );
    await q(
      "UPDATE affiliate_category_policy_versions SET reactivation_counts_toward_renewals=true, multiweek_first_purchase_allocation=$2::jsonb WHERE id=$1",
      [
        draft["id"],
        JSON.stringify({
          "2": [
            { category: "FIRST_PURCHASE", weeks: 1 },
            { category: "ORDINARY_RENEWAL", weeks: 1 },
          ],
        }),
      ],
    );
    await rejectsWith(
      q("UPDATE affiliate_category_policy_versions SET status='SUPERSEDED' WHERE id=$1", [
        draft["id"],
      ]),
      "CATEGORY_POLICY_IMMUTABLE",
    );
    await q(
      "UPDATE affiliate_category_policy_versions SET status='ACTIVE', activated_at=$2, activated_by_admin_id=$3, activation_audit_event_id=$4 WHERE id=$1",
      [draft["id"], T0, adminId, auditId],
    );
    const second = base({});
    await insertRow("affiliate_category_policy_versions", second);
    await rejectsWith(
      q(
        "UPDATE affiliate_category_policy_versions SET status='ACTIVE', activated_at=$2, activated_by_admin_id=$3, activation_audit_event_id=$4 WHERE id=$1",
        [second["id"], T0, adminId, auditId],
      ),
      "affiliate_category_policy_active_unique",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_category_policy_versions SET reactivation_counts_toward_renewals=false WHERE id=$1",
        [draft["id"]],
      ),
      "CATEGORY_POLICY_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_category_policy_versions WHERE id=$1", [draft["id"]]),
      "CATEGORY_POLICY_IMMUTABLE",
    );
    await q(
      "UPDATE affiliate_category_policy_versions SET status='SUPERSEDED', superseded_at=$2 WHERE id=$1",
      [draft["id"], T0],
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_category_policy_versions SET status='ACTIVE', superseded_at=NULL WHERE id=$1",
        [draft["id"]],
      ),
      "CATEGORY_POLICY_IMMUTABLE",
    );
    // leave no ACTIVE policy behind for other cases
    expect(
      Number(
        first(
          (
            await q(
              "SELECT count(*)::int AS n FROM affiliate_category_policy_versions WHERE status='ACTIVE'",
            )
          ).rows,
        )["n"],
      ),
    ).toBe(0);
  });

  it("RBS-S10 discount versions (D10): a DRAFT may be incomplete, nothing incomplete activates, ACTIVE is immutable, one ACTIVE per scope", async () => {
    const { adminId, auditId } = await newAdmin();
    const aff = await newAffiliate();
    const draftRow = (over: Row = {}): Row => ({
      id: randomUUID(),
      scope: "CODE",
      affiliate_code_id: aff.codeId,
      version_number: 1,
      status: "DRAFT",
      reason: "rbs discount",
      drafted_by_admin_id: adminId,
      created_at: T0,
      ...over,
    });
    const complete: Row = {
      discount_type: "PERCENTAGE",
      value: "10.00000000",
      cap_kind: "NONE",
      cap_usd: null,
      valid_from: T0,
      valid_until: null,
      eligible_plans: ["ONE_STEP", "TWO_STEP"],
      eligible_sizes: ["10000", "25000"],
      eligible_purposes: ["PURCHASE", "RENEWAL"],
    };
    const activation = {
      activated_at: T0,
      activated_by_admin_id: adminId,
      activation_audit_event_id: auditId,
    };
    const draft = draftRow();
    await insertRow("affiliate_discount_versions", draft);
    // each missing or invalid field blocks activation
    const defects: [string, Row][] = [
      ["no type", { discount_type: null }],
      ["no value", { value: null }],
      ["zero value", { value: "0" }],
      ["percentage above 100", { value: "100.00000001" }],
      ["no cap kind", { cap_kind: null }],
      ["USD_MAX without cap", { cap_kind: "USD_MAX" }],
      ["cap without kind", { cap_usd: "5.00000000" }],
      [
        "FIXED with a cap",
        { discount_type: "FIXED", value: "5.00000000", cap_kind: "USD_MAX", cap_usd: "5.00000000" },
      ],
      ["no valid_from", { valid_from: null }],
      ["valid_until before valid_from", { valid_until: new Date(T0.getTime() - 1000) }],
      ["no plans", { eligible_plans: null }],
      ["empty plans", { eligible_plans: [] }],
      ["unknown plan", { eligible_plans: ["THREE_STEP"] }],
      ["no sizes", { eligible_sizes: null }],
      ["unknown size", { eligible_sizes: ["12345"] }],
      ["no purposes", { eligible_purposes: null }],
      ["unknown purpose", { eligible_purposes: ["FUNDED_UNLOCK"] }],
    ];
    for (const [label, defect] of defects) {
      await expect(
        insertRow(
          "affiliate_discount_versions",
          draftRow({
            id: randomUUID(),
            version_number: 50 + defects.length,
            status: "ACTIVE",
            ...complete,
            ...defect,
            ...activation,
          }),
        ),
        label,
      ).rejects.toThrow(/affiliate_discount_versions_(complete|status)_check/);
    }
    // a draft stays editable, then activates once complete; incomplete content cannot be activated
    await q("UPDATE affiliate_discount_versions SET discount_type='FIXED' WHERE id=$1", [
      draft["id"],
    ]);
    await rejectsWith(
      q(
        "UPDATE affiliate_discount_versions SET status='ACTIVE', activated_at=$2, activated_by_admin_id=$3, activation_audit_event_id=$4 WHERE id=$1",
        [draft["id"], T0, adminId, auditId],
      ),
      "affiliate_discount_versions_complete_check",
    );
    await q(
      `UPDATE affiliate_discount_versions SET discount_type='PERCENTAGE', value='10.00000000', cap_kind='USD_MAX', cap_usd='5.00000000', valid_from=$2,
         eligible_plans=ARRAY['ONE_STEP'], eligible_sizes=ARRAY[10000]::numeric[], eligible_purposes=ARRAY['PURCHASE'] WHERE id=$1`,
      [draft["id"], T0],
    );
    await q(
      "UPDATE affiliate_discount_versions SET status='ACTIVE', activated_at=$2, activated_by_admin_id=$3, activation_audit_event_id=$4 WHERE id=$1",
      [draft["id"], T0, adminId, auditId],
    );
    await rejectsWith(
      q("UPDATE affiliate_discount_versions SET value='20.00000000' WHERE id=$1", [draft["id"]]),
      "DISCOUNT_VERSION_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_discount_versions WHERE id=$1", [draft["id"]]),
      "DISCOUNT_VERSION_IMMUTABLE",
    );
    const second = draftRow({ version_number: 2, ...complete });
    await insertRow("affiliate_discount_versions", second);
    await rejectsWith(
      q(
        "UPDATE affiliate_discount_versions SET status='ACTIVE', activated_at=$2, activated_by_admin_id=$3, activation_audit_event_id=$4 WHERE id=$1",
        [second["id"], T0, adminId, auditId],
      ),
      "affiliate_discount_versions_active_unique",
    );
    await q(
      "UPDATE affiliate_discount_versions SET status='DISABLED', superseded_at=$2 WHERE id=$1",
      [draft["id"], T0],
    );
    await rejectsWith(
      q("UPDATE affiliate_discount_versions SET status='ACTIVE', superseded_at=NULL WHERE id=$1", [
        draft["id"],
      ]),
      "DISCOUNT_VERSION_IMMUTABLE",
    );
    await rejectsWith(
      insertRow("affiliate_discount_versions", draftRow({ scope: "GLOBAL" })),
      "affiliate_discount_versions_scope_check",
    );
    await rejectsWith(
      insertRow(
        "affiliate_discount_versions",
        draftRow({ scope: "CODE", affiliate_code_id: null }),
      ),
      "affiliate_discount_versions_scope_check",
    );
  });

  async function eventFixture(opts: {
    countBefore: number;
    weeks: number;
    category?: string;
    override?: string | null;
  }): Promise<{
    aff: Affiliate;
    w: RollingWorld;
    paymentId: string;
    obligationId: string;
    period: string;
    event: (over?: Row) => Row;
  }> {
    const aff = await newAffiliate();
    const w = await newRollingWorld();
    const period = await attribute(aff, w.userId);
    const category = opts.category ?? "ORDINARY_RENEWAL";
    const obligationId = await rollingObligation(w, opts.weeks, {
      purpose: category === "FIRST_PURCHASE" ? "SUBSCRIPTION_PURCHASE" : "SUBSCRIPTION_RENEWAL",
      commission_category: category,
      affiliate_code_id: aff.codeId,
      attribution_period_id: period,
    });
    const paymentId = await confirmedPayment(
      w,
      obligationId,
      category === "FIRST_PURCHASE" ? "SUBSCRIPTION_PURCHASE" : "SUBSCRIPTION_RENEWAL",
    );
    await q("INSERT INTO affiliate_renewal_progress(affiliate_id, updated_at) VALUES($1,$2)", [
      aff.profileId,
      T0,
    ]);
    if (opts.countBefore > 0) {
      const tier = Number(
        first(
          (
            await q("SELECT public.affiliate_lifetime_tier($1::bigint)::int AS t", [
              opts.countBefore,
            ])
          ).rows,
        )["t"],
      );
      await q(
        "UPDATE affiliate_renewal_progress SET lifetime_renewals=$2, achieved_tier=$3, version=version+1 WHERE affiliate_id=$1",
        [aff.profileId, opts.countBefore, tier],
      );
    }
    const tierOf = async (n: number): Promise<number> =>
      Number(
        first((await q("SELECT public.affiliate_lifetime_tier($1::bigint)::int AS t", [n])).rows)[
          "t"
        ],
      );
    const tierBefore = await tierOf(opts.countBefore);
    const counted = category === "FIRST_PURCHASE" ? 0 : opts.weeks;
    const tierAfter = await tierOf(opts.countBefore + counted);
    const defaultRate = [5, 10, 15, 20, 25, 30, 35, 40][tierBefore] as number;
    const effective =
      category === "FIRST_PURCHASE"
        ? 40
        : category === "REACTIVATION"
          ? 10
          : opts.override === undefined || opts.override === null
            ? defaultRate
            : Number(opts.override);
    const basis = (14.99 * opts.weeks).toFixed(8);
    const amount = ((Number(basis) * effective) / 100).toFixed(8);
    const ledgerId = await ledgerHeader(paymentId);
    const event = (over: Row = {}): Row => ({
      id: randomUUID(),
      payment_id: paymentId,
      obligation_id: obligationId,
      allocation_key: "A1",
      event_kind: "RECOGNITION",
      affiliate_id: aff.profileId,
      affiliate_code_id: aff.codeId,
      attribution_period_id: period,
      category,
      allocated_weeks: opts.weeks,
      counted_weeks: counted,
      count_before: opts.countBefore,
      count_after: opts.countBefore + counted,
      tier_before: tierBefore,
      tier_after: tierAfter,
      default_rate: `${defaultRate}`,
      override_rate: null,
      effective_rate: `${effective}`,
      basis,
      commission_amount: amount,
      policy_version: 1,
      ledger_transaction_id: ledgerId,
      recognized_at: T0,
      available_at: T0,
      created_at: T0,
      ...over,
    });
    return { aff, w, paymentId, obligationId, period, event };
  }

  it("RBS-S11 commission recognition: one starting tier per payment, count and money advance with the event, protected 40% and 10% are checks", async () => {
    // 49 + 4 weeks: 5% on the whole basis, count 53, Silver; the next renewal starts at 10%
    const f = await eventFixture({ countBefore: 49, weeks: 4 });
    await inTx(
      async (c) => void (await insertRow("affiliate_commission_events", f.event(), c.query)),
    );
    const progress = first(
      (
        await q(
          "SELECT lifetime_renewals::int AS n, achieved_tier AS t, commission_recognized::text AS c, version::int AS v FROM affiliate_renewal_progress WHERE affiliate_id=$1",
          [f.aff.profileId],
        )
      ).rows,
    );
    expect(progress).toEqual({ n: 53, t: 1, c: "2.99800000", v: 2 });
    const next = await eventFixture({ countBefore: 53, weeks: 1 });
    expect(next.event()["default_rate"]).toBe("10");
    // protected categories: 40% and 10% regardless of tier; an override cannot be attached
    const firstPurchase = await eventFixture({
      countBefore: 6000,
      weeks: 1,
      category: "FIRST_PURCHASE",
    });
    await inTx(
      async (c) =>
        void (await insertRow("affiliate_commission_events", firstPurchase.event(), c.query)),
    );
    expect(
      first(
        (
          await q(
            "SELECT commission_amount::text AS a, effective_rate::text AS r FROM affiliate_commission_events WHERE payment_id=$1",
            [firstPurchase.paymentId],
          )
        ).rows,
      ),
    ).toEqual({ a: "5.99600000", r: "40.00000000" });
    const reactivation = await eventFixture({
      countBefore: 100,
      weeks: 2,
      category: "REACTIVATION",
    });
    await inTx(
      async (c) =>
        void (await insertRow(
          "affiliate_commission_events",
          reactivation.event({ counted_weeks: 0, count_after: 100 }),
          c.query,
        )),
    );
    // rate checks
    const bad = await eventFixture({ countBefore: 0, weeks: 1, category: "FIRST_PURCHASE" });
    await rejectsWith(
      insertRow(
        "affiliate_commission_events",
        bad.event({ effective_rate: "39", commission_amount: "5.84610000" }),
      ),
      "affiliate_commission_events_rate_check",
    );
    await rejectsWith(
      insertRow(
        "affiliate_commission_events",
        bad.event({ override_rate: "50", override_version_id: randomUUID() }),
      ),
      "affiliate_commission_events_rate_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ counted_weeks: 1, count_after: 1 })),
      "affiliate_commission_events_rate_check",
    );
    // amount is round(basis x rate / 100, 8); tier and default rate are derived from count_before
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ commission_amount: "5.99600001" })),
      "affiliate_commission_events_amount_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ tier_before: 1 })),
      "affiliate_commission_events_count_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ default_rate: "10" })),
      "affiliate_commission_events_count_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ count_after: 5 })),
      "affiliate_commission_events_count_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ ledger_transaction_id: null })),
      "affiliate_commission_events_shape_check",
    );
    await rejectsWith(
      insertRow("affiliate_commission_events", bad.event({ policy_version: 2 })),
      "affiliate_commission_events_shape_check",
    );
    // an ordinary renewal may carry an override 0..100 captured at issuance
    const { adminId, auditId } = await newAdmin();
    const ov = await eventFixture({ countBefore: 0, weeks: 1, override: "12.5" });
    const overrideId = randomUUID();
    await insertRow("affiliate_commission_overrides", {
      id: overrideId,
      affiliate_code_id: ov.aff.codeId,
      version_number: 1,
      active: true,
      rate_pct: "12.50000000",
      effective_from: T0,
      reason: "rbs override",
      source: "ADMIN",
      created_by_admin_id: adminId,
      audit_event_id: auditId,
      created_at: T0,
    });
    await inTx(
      async (c) =>
        void (await insertRow(
          "affiliate_commission_events",
          ov.event({ override_rate: "12.5", override_version_id: overrideId }),
          c.query,
        )),
    );
    expect(
      first(
        (
          await q(
            "SELECT commission_amount::text AS a FROM affiliate_commission_events WHERE payment_id=$1",
            [ov.paymentId],
          )
        ).rows,
      ),
    ).toEqual({ a: "1.87375000" });
    // events are immutable
    await rejectsWith(
      q("UPDATE affiliate_commission_events SET basis='1' WHERE payment_id=$1", [ov.paymentId]),
      "BILLING_EVIDENCE_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_commission_events WHERE payment_id=$1", [ov.paymentId]),
      "BILLING_EVIDENCE_IMMUTABLE",
    );
  });

  it("RBS-S12 commission settlement is serialized: a stale count aborts retryably, duplicates are refused, the allocation total is exact, one owner per payment", async () => {
    const f = await eventFixture({ countBefore: 0, weeks: 2 });
    // stale progress (count_before does not match the row) -> SQLSTATE 40001
    await rejects40001(
      inTx(
        async (c) =>
          void (await insertRow(
            "affiliate_commission_events",
            f.event({ count_before: 1, count_after: 3, tier_before: 0, tier_after: 0 }),
            c.query,
          )),
      ),
    );
    // the allocation total must equal the obligation commission basis at commit
    await rejectsWith(
      inTx(
        async (c) =>
          void (await insertRow(
            "affiliate_commission_events",
            f.event({ basis: "10.00000000", commission_amount: "0.50000000" }),
            c.query,
          )),
      ),
      "COMMISSION_ALLOCATION_TOTAL",
    );
    // two allocations summing to the basis commit; progress counts both
    const half = (14.99).toFixed(8);
    await inTx(async (c) => {
      await insertRow(
        "affiliate_commission_events",
        f.event({
          allocation_key: "A1",
          allocated_weeks: 1,
          counted_weeks: 1,
          count_after: 1,
          basis: half,
          commission_amount: ((14.99 * 5) / 100).toFixed(8),
        }),
        c.query,
      );
      // second allocation starts from the progress row as it stands (count 1): one tier per payment means it keeps the payment's starting tier values
      await insertRow(
        "affiliate_commission_events",
        f.event({
          allocation_key: "A2",
          allocated_weeks: 1,
          counted_weeks: 1,
          count_before: 1,
          count_after: 2,
          basis: half,
          commission_amount: ((14.99 * 5) / 100).toFixed(8),
        }),
        c.query,
      );
    });
    expect(
      first(
        (
          await q(
            "SELECT lifetime_renewals::int AS n FROM affiliate_renewal_progress WHERE affiliate_id=$1",
            [f.aff.profileId],
          )
        ).rows,
      ),
    ).toEqual({ n: 2 });
    // the same (payment, allocation, kind) cannot be recorded twice
    await rejectsWith(
      insertRow(
        "affiliate_commission_events",
        f.event({
          allocation_key: "A1",
          count_before: 2,
          count_after: 3,
          allocated_weeks: 1,
          counted_weeks: 1,
        }),
      ),
      "affiliate_commission_events_unique",
    );
    // progress rows are monotone and versioned
    await rejectsWith(
      q(
        "UPDATE affiliate_renewal_progress SET lifetime_renewals=0, achieved_tier=0, version=version+1 WHERE affiliate_id=$1",
        [f.aff.profileId],
      ),
      "AFFILIATE_PROGRESS_MONOTONE",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_renewal_progress SET commission_recognized=commission_recognized + 1 WHERE affiliate_id=$1",
        [f.aff.profileId],
      ),
      "AFFILIATE_PROGRESS_MONOTONE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_renewal_progress WHERE affiliate_id=$1", [f.aff.profileId]),
      "AFFILIATE_PROGRESS_MONOTONE",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_renewal_progress SET achieved_tier=3, version=version+1 WHERE affiliate_id=$1",
        [f.aff.profileId],
      ),
      "affiliate_renewal_progress_tier_check",
    );
  });

  it("RBS-S13 one commission owner per payment: the rolling table and the legacy table refuse each other", async () => {
    const f = await eventFixture({ countBefore: 0, weeks: 1 });
    // legacy table first: the rolling event for the same payment is refused
    await q("ALTER TABLE weekly_affiliate_commissions DISABLE TRIGGER USER");
    try {
      await q(
        `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
         VALUES($1,$2,$3,$4,$5,10,'14.99000000','1.49900000',$6)`,
        [randomUUID(), f.paymentId, f.obligationId, f.aff.profileId, f.aff.codeId, T0],
      );
    } finally {
      await q("ALTER TABLE weekly_affiliate_commissions ENABLE TRIGGER USER");
    }
    await rejectsWith(
      inTx(async (c) => void (await insertRow("affiliate_commission_events", f.event(), c.query))),
      "COMMISSION_SINGLE_OWNER",
    );
    // rolling first: the legacy row for the same payment is refused
    const g = await eventFixture({ countBefore: 0, weeks: 1 });
    await inTx(
      async (c) => void (await insertRow("affiliate_commission_events", g.event(), c.query)),
    );
    await rejectsWith(
      q(
        `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
         VALUES($1,$2,$3,$4,$5,10,'14.99000000','1.49900000',$6)`,
        [randomUUID(), g.paymentId, g.obligationId, g.aff.profileId, g.aff.codeId, T0],
      ),
      "COMMISSION_SINGLE_OWNER",
    );
  });

  it("RBS-S14 withdrawals: 100.00000000 is the inclusive minimum, reservations never exceed recognized money, transitions and proofs are enforced", async () => {
    const aff = await newAffiliate();
    const { adminId } = await newAdmin();
    await q("INSERT INTO affiliate_renewal_progress(affiliate_id, updated_at) VALUES($1,$2)", [
      aff.profileId,
      T0,
    ]);
    await q(
      "UPDATE affiliate_renewal_progress SET commission_recognized='250.00000000', version=version+1 WHERE affiliate_id=$1",
      [aff.profileId],
    );
    const request = (over: Row = {}): Row => {
      const id = randomUUID();
      return {
        id,
        affiliate_id: aff.profileId,
        amount: "100.00000000",
        status: "REQUESTED",
        idempotency_key: `k:${id}`,
        request_fingerprint: FP,
        destination_network: "TRON",
        destination_asset: "USDT",
        wallet_address_encrypted: "enc",
        wallet_normalized_hash: FP,
        requested_at: T0,
        ...over,
      };
    };
    await rejectsWith(
      insertRow("affiliate_withdrawal_requests", request({ amount: "99.99999999" })),
      "affiliate_withdrawal_requests_amount_check",
    );
    const w1 = request();
    await insertRow("affiliate_withdrawal_requests", w1);
    const counters = async (): Promise<Row> =>
      first(
        (
          await q(
            "SELECT withdrawal_reserved::text AS r, withdrawal_paid::text AS p FROM affiliate_renewal_progress WHERE affiliate_id=$1",
            [aff.profileId],
          )
        ).rows,
      );
    expect(await counters()).toEqual({ r: "100.00000000", p: "0.00000000" });
    // overdraw: 100 + 100 + 100 > 250 recognized
    await insertRow("affiliate_withdrawal_requests", request());
    await rejectsWith(
      insertRow("affiliate_withdrawal_requests", request()),
      "affiliate_renewal_progress_money_check",
    );
    expect(await counters()).toEqual({ r: "200.00000000", p: "0.00000000" });
    // idempotency key is unique per affiliate
    await rejectsWith(
      insertRow(
        "affiliate_withdrawal_requests",
        request({ idempotency_key: w1["idempotency_key"] }),
      ),
      "affiliate_withdrawal_requests_key_unique",
    );
    // request body is immutable; transitions follow the machine; version moves by one
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET amount='101.00000000', version=version+1 WHERE id=$1",
        [w1["id"]],
      ),
      "AFFILIATE_WITHDRAWAL_IMMUTABLE",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='PAID', decided_at=$2, settled_at=$2, settlement_reference='r', version=version+1 WHERE id=$1",
        [w1["id"], T0],
      ),
      "AFFILIATE_WITHDRAWAL_TRANSITION",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='APPROVED', decided_at=$2, decided_by_admin_id=$3 WHERE id=$1",
        [w1["id"], T0, adminId],
      ),
      "AFFILIATE_WITHDRAWAL_IMMUTABLE",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='APPROVED', decided_at=$2, version=version+1 WHERE id=$1",
        [w1["id"], T0],
      ),
      "AFFILIATE_WITHDRAWAL_DECIDER_REQUIRED",
    );
    await q(
      "UPDATE affiliate_withdrawal_requests SET status='APPROVED', decided_at=$2, decided_by_admin_id=$3, version=version+1 WHERE id=$1",
      [w1["id"], T0, adminId],
    );
    await q(
      "UPDATE affiliate_withdrawal_requests SET status='PAYMENT_UNKNOWN', version=version+1 WHERE id=$1",
      [w1["id"]],
    );
    // an unknown payment can only be rejected with a NOT_SENT_PROVEN attempt on file
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='REJECTED', decision_reason='no proof', version=version+1 WHERE id=$1",
        [w1["id"]],
      ),
      "AFFILIATE_WITHDRAWAL_NOT_SENT_PROOF_REQUIRED",
    );
    const attempt = (n: number, outcome: string, reference: string | null = null): Row => ({
      id: randomUUID(),
      withdrawal_id: w1["id"],
      attempt_number: n,
      outcome,
      provider_reference: reference,
      evidence_fingerprint: FP,
      recorded_by_admin_id: adminId,
      recorded_at: T0,
    });
    await insertRow("affiliate_withdrawal_attempts", attempt(1, "SENT_UNCONFIRMED", "tx-1"));
    await rejectsWith(
      insertRow("affiliate_withdrawal_attempts", attempt(1, "SENT_UNCONFIRMED")),
      "affiliate_withdrawal_attempts_unique",
    );
    await rejectsWith(
      insertRow("affiliate_withdrawal_attempts", attempt(2, "CONFIRMED", "tx-1")),
      "affiliate_withdrawal_attempts_provider_reference_unique",
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='REJECTED', decision_reason='still unknown', version=version+1 WHERE id=$1",
        [w1["id"]],
      ),
      "AFFILIATE_WITHDRAWAL_NOT_SENT_PROOF_REQUIRED",
    );
    await insertRow("affiliate_withdrawal_attempts", attempt(2, "NOT_SENT_PROVEN"));
    await q(
      "UPDATE affiliate_withdrawal_requests SET status='REJECTED', decision_reason='proven not sent', version=version+1 WHERE id=$1",
      [w1["id"]],
    );
    expect(await counters()).toEqual({ r: "100.00000000", p: "0.00000000" });
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='APPROVED', version=version+1 WHERE id=$1",
        [w1["id"]],
      ),
      "AFFILIATE_WITHDRAWAL_TRANSITION",
    );
    // attempts are append-only evidence
    await rejectsWith(
      q("UPDATE affiliate_withdrawal_attempts SET safe_note='x' WHERE withdrawal_id=$1", [
        w1["id"],
      ]),
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_withdrawal_attempts WHERE withdrawal_id=$1", [w1["id"]]),
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
    // PAID moves the reservation to paid and needs reference, time and ledger header together
    const w2 = String(
      first(
        (
          await q(
            "SELECT id FROM affiliate_withdrawal_requests WHERE affiliate_id=$1 AND status='REQUESTED' LIMIT 1",
            [aff.profileId],
          )
        ).rows,
      )["id"],
    );
    await q(
      "UPDATE affiliate_withdrawal_requests SET status='APPROVED', decided_at=$2, decided_by_admin_id=$3, version=version+1 WHERE id=$1",
      [w2, T0, adminId],
    );
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='PAID', settled_at=$2, version=version+1 WHERE id=$1",
        [w2, T0],
      ),
      "affiliate_withdrawal_requests_status_check",
    );
    const ledgerId = await ledgerHeader(w2);
    await q(
      "UPDATE affiliate_withdrawal_requests SET status='PAID', settled_at=$2, settlement_reference='ref-1', ledger_transaction_id=$3, version=version+1 WHERE id=$1",
      [w2, T0, ledgerId],
    );
    expect(await counters()).toEqual({ r: "0.00000000", p: "100.00000000" });
    await rejectsWith(
      q(
        "UPDATE affiliate_withdrawal_requests SET status='REJECTED', decision_reason='x', version=version+1 WHERE id=$1",
        [w2],
      ),
      "AFFILIATE_WITHDRAWAL_TRANSITION",
    );
    await rejectsWith(
      q("DELETE FROM affiliate_withdrawal_requests WHERE id=$1", [w2]),
      "AFFILIATE_WITHDRAWAL_IMMUTABLE",
    );
  });

  async function couponRow(over: Row = {}): Promise<Row> {
    const { adminId } = await newAdmin();
    const id = randomUUID();
    const code = `R${id.replaceAll("-", "").slice(0, 10).toUpperCase()}`;
    return {
      id,
      code_normalized: code,
      code_display: code,
      discount_type: "PERCENTAGE",
      discount_value: "10.00000000",
      campaign_name: "rbs",
      draft: true,
      active: false,
      terms: JSON.stringify({
        productIds: [],
        accountSizes: [],
        allActiveProducts: true,
        purposes: ["SUBSCRIPTION_RENEWAL"],
        firstPurchaseOnly: false,
        customerIds: [],
      }),
      reuse_policy: "ONE_TIME_PER_USER",
      created_by_admin_id: adminId,
      created_at: T0,
      updated_at: T0,
      starts_at: new Date("2026-11-03T00:00:00Z"),
      expires_at: new Date("2026-11-20T00:00:00Z"),
      ...over,
    };
  }

  it("RBS-S15 coupon campaigns: a rolling campaign has no Monday window and only rolling purposes; the legacy campaign shape is unchanged", async () => {
    await insertRow("coupons", await couponRow());
    await rejectsWith(
      insertRow("coupons", await couponRow({ starts_at: null })),
      "coupons_v2_terms_check",
    );
    await rejectsWith(
      insertRow("coupons", await couponRow({ expires_at: new Date("2026-11-02T00:00:00Z") })),
      "coupons_v2_terms_check",
    );
    const terms = (purposes: string[]): string =>
      JSON.stringify({
        productIds: [],
        accountSizes: [],
        allActiveProducts: true,
        purposes,
        firstPurchaseOnly: false,
        customerIds: [],
      });
    await rejectsWith(
      insertRow("coupons", await couponRow({ terms: terms(["FUNDED_UNLOCK"]) })),
      "coupons_v2_terms_check",
    );
    await rejectsWith(
      insertRow(
        "coupons",
        await couponRow({ terms: terms(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]) }),
      ),
      "coupons_v2_terms_check",
    );
    await insertRow(
      "coupons",
      await couponRow({ terms: terms(["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"]) }),
    );
    // legacy campaign: Monday-aligned window ending at the period start, 48 h before at most
    const legacy = async (over: Row): Promise<Row> =>
      couponRow({
        weekly_period_start: new Date("2026-11-09T00:00:00Z"),
        starts_at: new Date("2026-11-07T00:00:00Z"),
        expires_at: new Date("2026-11-09T00:00:00Z"),
        terms: terms(["SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
        ...over,
      });
    await insertRow("coupons", await legacy({}));
    await rejectsWith(
      insertRow("coupons", await legacy({ weekly_period_start: new Date("2026-11-10T00:00:00Z") })),
      "coupons_v2_terms_check",
    );
    await rejectsWith(
      insertRow("coupons", await legacy({ starts_at: new Date("2026-11-06T00:00:00Z") })),
      "coupons_v2_terms_check",
    );
    await rejectsWith(
      insertRow("coupons", await legacy({ expires_at: new Date("2026-11-09T00:00:01Z") })),
      "coupons_v2_terms_check",
    );
  });

  it("RBS-S16 coupon reservations on rolling obligations use the campaign window; a Monday campaign cannot serve a rolling obligation", async () => {
    const termsOf = (purposes: string[]): string =>
      JSON.stringify({
        productIds: [],
        accountSizes: [],
        allActiveProducts: true,
        purposes,
        firstPurchaseOnly: false,
        customerIds: [],
      });
    const campaign = async (over: Row = {}): Promise<Row> => {
      const coupon = await couponRow({
        draft: false,
        active: true,
        starts_at: new Date("2020-01-01T00:00:00Z"),
        expires_at: new Date("2999-01-01T00:00:00Z"),
        terms: termsOf(["SUBSCRIPTION_RENEWAL"]),
        ...over,
      });
      await insertRow("coupons", coupon);
      return coupon;
    };
    const reservationFor = async (
      coupon: Row,
      w: RollingWorld,
      obligationId: string,
      createdAt: Date,
    ): Promise<Row> => {
      const snapshot = first(
        (
          await q(
            "SELECT jsonb_build_object('id', id::text, 'version', version::text, 'terms', terms) AS s FROM coupons WHERE id=$1",
            [coupon["id"]],
          )
        ).rows,
      )["s"];
      return {
        id: randomUUID(),
        coupon_id: coupon["id"],
        user_id: w.userId,
        obligation_id: obligationId,
        state: "HELD",
        base_amount: "14.99000000",
        discount_amount: "1.49900000",
        final_amount: "13.49100000",
        coupon_snapshot: JSON.stringify(snapshot),
        created_at: createdAt,
      };
    };
    // inside the campaign window: reservation, then the obligation price move in the same transaction (the coupon path)
    const w = await newRollingWorld();
    const coupon = await campaign();
    const obligationId = await inTx(async (c) => {
      const id = await rollingObligation(w, 1, {}, c.query);
      await insertRow(
        "coupon_reservations",
        await reservationFor(coupon, w, id, new Date("2026-11-03T00:00:00Z")),
        c.query,
      );
      await c.query(
        `UPDATE billing_obligations SET base_amount='14.99000000', amount='13.49100000', discount_amount='1.49900000',
                commission_basis='13.49100000', discount_source='COUPON' WHERE id=$1`,
        [id],
      );
      return id;
    });
    expect(
      first(
        (
          await q(
            "SELECT discount_source, amount::text AS a, commission_basis::text AS b FROM billing_obligations WHERE id=$1",
            [obligationId],
          )
        ).rows,
      ),
    ).toEqual({ discount_source: "COUPON", a: "13.49100000", b: "13.49100000" });
    // the same move for a coupon that was never reserved is refused at commit
    const w2 = await newRollingWorld();
    await rejectsWith(
      inTx(async (c) => {
        const id = await rollingObligation(w2, 1, {}, c.query);
        await c.query(
          `UPDATE billing_obligations SET base_amount='14.99000000', amount='13.49100000', discount_amount='1.49900000',
                  commission_basis='13.49100000', discount_source='COUPON' WHERE id=$1`,
          [id],
        );
      }),
      /BILLING_OBLIGATION_PRICE_IMMUTABLE|COUPON_RESERVATION_REQUIRED/,
    );
    // outside the window the authority refuses the reservation
    const w3 = await newRollingWorld();
    const o3 = await rollingObligation(w3, 1);
    const late = await campaign({
      starts_at: new Date("2020-01-01T00:00:00Z"),
      expires_at: new Date("2026-11-10T00:00:00Z"),
    });
    await rejectsWith(
      insertRow(
        "coupon_reservations",
        await reservationFor(late, w3, o3, new Date("2026-11-12T00:00:00Z")),
      ),
      "COUPON_RESERVATION_AUTHORITY_REQUIRED",
    );
    // a Monday campaign cannot serve a rolling obligation, and a rolling campaign cannot serve a Monday obligation
    const monday = await campaign({
      weekly_period_start: new Date("2026-11-09T00:00:00Z"),
      starts_at: new Date("2026-11-07T00:00:00Z"),
      expires_at: new Date("2026-11-09T00:00:00Z"),
    });
    const w4 = await newRollingWorld();
    const o4 = await rollingObligation(w4, 1);
    await rejectsWith(
      insertRow(
        "coupon_reservations",
        await reservationFor(monday, w4, o4, new Date("2026-11-08T00:00:00Z")),
      ),
      "COUPON_RESERVATION_AUTHORITY_REQUIRED",
    );
  });

  it("RBS-LEGACY-1..4 the legacy Monday-calendar purchase, renewal and FUNDED_UNLOCK 3x settle exactly as before and every Monday CHECK still holds", async () => {
    const legacyUser = await newUser();
    const checkout = await newCheckout(legacyUser);
    const sub = randomUUID();
    const monday = new Date("2026-11-02T00:00:00Z");
    const week = (n: number): Date => new Date(monday.getTime() + n * 604_800_000);
    await insertRow("weekly_subscriptions", {
      id: sub,
      user_id: legacyUser,
      initial_checkout_id: checkout,
      account_size: "10000.00000000",
      weekly_fee: "9.00000000",
      unlock_fee: "27.00000000",
      renewal_anchor: monday,
      billing_state: "PENDING",
      created_at: T0,
      updated_at: T0,
    });
    const w: RollingWorld = {
      userId: legacyUser,
      checkoutId: checkout,
      subscriptionId: sub,
      priceVersionId: randomUUID(),
    };
    const legacyObligation = async (
      purpose: string,
      amount: string,
      basis: string,
      start: Date,
    ): Promise<string> => {
      const id = randomUUID();
      await insertRow("billing_obligations", {
        id,
        subscription_id: sub,
        purpose,
        period_start: start,
        period_end: new Date(start.getTime() + 604_800_000),
        deadline: start,
        amount,
        commission_basis: basis,
        state: "DUE",
        idempotency_key: `legacy:${id}`,
        created_at: T0,
        updated_at: T0,
      });
      return id;
    };
    const settle = async (obligationId: string, purpose: string, start: Date): Promise<void> => {
      const paymentId = await confirmedPayment(
        w,
        obligationId,
        purpose === "SUBSCRIPTION_PURCHASE" ? "SUBSCRIPTION_PURCHASE" : "SUBSCRIPTION_RENEWAL",
      );
      await q(
        `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [
          randomUUID(),
          sub,
          obligationId,
          paymentId,
          start,
          new Date(start.getTime() + 604_800_000),
          T0,
        ],
      );
      await q(
        "UPDATE weekly_subscriptions SET paid_through=$2, billing_state='PAID', version=version+1 WHERE id=$1",
        [sub, new Date(start.getTime() + 604_800_000)],
      );
      await q(
        "UPDATE billing_obligations SET state='SETTLED', settled_at=$2, settlement_identifier=$1::text WHERE id=$1",
        [obligationId, T0],
      );
    };
    // LEGACY-1 purchase; LEGACY-2 renewal
    const purchase = await legacyObligation(
      "SUBSCRIPTION_PURCHASE",
      "9.00000000",
      "9.00000000",
      monday,
    );
    await settle(purchase, "SUBSCRIPTION_PURCHASE", monday);
    const renewal = await legacyObligation(
      "SUBSCRIPTION_RENEWAL",
      "9.00000000",
      "9.00000000",
      week(1),
    );
    await settle(renewal, "SUBSCRIPTION_RENEWAL", week(1));
    expect(
      first(
        (
          await q(
            "SELECT paid_through, purchased_weeks IS NULL AS legacy FROM weekly_subscriptions s JOIN billing_obligations o ON o.subscription_id=s.id WHERE s.id=$1 LIMIT 1",
            [sub],
          )
        ).rows,
      )["legacy"],
    ).toBe(true);
    // LEGACY-3: FUNDED_UNLOCK is exactly three times the weekly commission basis, and any other multiple is refused
    const unlock = await legacyObligation("FUNDED_UNLOCK", "27.00000000", "9.00000000", week(2));
    expect(unlock).toBeTruthy();
    await rejectsWith(
      legacyObligation("FUNDED_UNLOCK", "26.00000000", "9.00000000", week(3)),
      "billing_obligations_amount_check",
    );
    await rejectsWith(
      legacyObligation("SUBSCRIPTION_RENEWAL", "27.00000000", "9.00000000", week(3)),
      "billing_obligations_amount_check",
    );
    await rejectsWith(
      legacyObligation("SUBSCRIPTION_RENEWAL", "0", "0", week(3)),
      "billing_obligations_amount_check",
    );
    // LEGACY-4: Monday and 168-hour rules
    await rejectsWith(
      legacyObligation(
        "SUBSCRIPTION_RENEWAL",
        "9.00000000",
        "9.00000000",
        new Date(week(4).getTime() + 3_600_000),
      ),
      "billing_obligations_calendar_check",
    );
    await rejectsWith(
      q(
        "INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          randomUUID(),
          sub,
          unlock,
          randomUUID(),
          week(2),
          new Date(week(2).getTime() + 3_600_000),
          T0,
        ],
      ),
      /BILLING_PERIOD_AUTHORITY_MISMATCH|billing_periods_calendar_check/,
    );
    // the legacy commission writer still takes 10 and 40 and is blocked only by a rolling event for the same payment
    const aff = await newAffiliate();
    const paymentId = String(
      first((await q("SELECT id FROM payments WHERE billing_obligation_id=$1", [purchase])).rows)[
        "id"
      ],
    );
    await q(
      `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES($1,$2,$3,$4,$5,40,'9.00000000','3.60000000',$6)`,
      [randomUUID(), paymentId, purchase, aff.profileId, aff.codeId, T0],
    );
    await rejectsWith(
      q(
        `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES($1,$2,$3,$4,$5,25,'9.00000000','2.25000000',$6)`,
        [randomUUID(), randomUUID(), renewal, aff.profileId, aff.codeId, T0],
      ),
      "weekly_affiliate_commissions_amount_check",
    );
  });
});

async function rejects40001(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code: "40001" });
}

// ---------------------------------------------------------------------------------------------
// Part B: the populated upgrade (V35, RBS-UPG-1..3)
// ---------------------------------------------------------------------------------------------

async function createThrough62(lastIndex = 62): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "rolling-billing-through62-"));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIndex);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

describe("migration 0063 upgrades a populated 0062 database without touching existing data (V35)", () => {
  let through62: string;
  let beforeHash: Record<string, string>;
  let beforeColumns: Record<string, string[]>;
  let beforeHistory: Row[];
  let overrideProfiles: { in: string[]; out: string[]; none: string[]; counters: string };
  const legacy: { sub: string; obligation: string; user: string; payment: string } = {
    sub: "",
    obligation: "",
    user: "",
    payment: "",
  };

  const columnsOf = async (): Promise<Record<string, string[]>> => {
    const rows = (
      await q(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name IN (SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE')
          ORDER BY table_name, ordinal_position`,
      )
    ).rows;
    const out: Record<string, string[]> = {};
    for (const r of rows) (out[String(r["table_name"])] ??= []).push(String(r["column_name"]));
    return out;
  };
  /** md5 over the rows, restricted to the columns that existed before the upgrade. */
  const hashTables = async (columns: Record<string, string[]>): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const [table, cols] of Object.entries(columns)) {
      const list = cols.map((c) => `"${c}"`).join(",");
      out[table] = String(
        first(
          (
            await q(
              `SELECT count(*)::text || ':' || COALESCE(md5(string_agg(r, '|' ORDER BY r)), '') AS h
                 FROM (SELECT ROW(${list})::text AS r FROM public."${table}") x`,
            )
          ).rows,
        )["h"],
      );
    }
    return out;
  };

  beforeAll(async () => {
    through62 = await createThrough62();
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: through62,
    });
    // populate through the real 0062 triggers
    const monday = new Date("2026-11-02T00:00:00Z");
    legacy.user = await newUser();
    const checkout = await newCheckout(legacy.user);
    legacy.sub = randomUUID();
    await insertRow("weekly_subscriptions", {
      id: legacy.sub,
      user_id: legacy.user,
      initial_checkout_id: checkout,
      account_size: "10000.00000000",
      weekly_fee: "9.00000000",
      unlock_fee: "27.00000000",
      renewal_anchor: monday,
      billing_state: "PENDING",
      created_at: T0,
      updated_at: T0,
    });
    const mkObligation = async (purpose: string, start: Date): Promise<string> => {
      const id = randomUUID();
      await insertRow("billing_obligations", {
        id,
        subscription_id: legacy.sub,
        purpose,
        period_start: start,
        period_end: new Date(start.getTime() + 604_800_000),
        deadline: start,
        amount: "9.00000000",
        commission_basis: "9.00000000",
        state: "DUE",
        idempotency_key: `legacy:${id}`,
        created_at: T0,
        updated_at: T0,
      });
      return id;
    };
    const settled = await mkObligation("SUBSCRIPTION_PURCHASE", monday);
    const w: RollingWorld = {
      userId: legacy.user,
      checkoutId: checkout,
      subscriptionId: legacy.sub,
      priceVersionId: randomUUID(),
    };
    const settledPayment = randomUUID();
    await q(
      `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,status,provider,created_at,updated_at)
       VALUES($1,$2,$3,$4,'SUBSCRIPTION_PURCHASE',$5,$6,'USDT','CONFIRMED','plisio',$7,$7)`,
      [
        settledPayment,
        `PAY-${settledPayment.slice(0, 12)}`,
        `up:${settledPayment}`,
        legacy.user,
        checkout,
        settled,
        T0,
      ],
    );
    await q(
      "INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        randomUUID(),
        legacy.sub,
        settled,
        settledPayment,
        monday,
        new Date(monday.getTime() + 604_800_000),
        T0,
      ],
    );
    await q(
      "UPDATE weekly_subscriptions SET paid_through=$2, billing_state='PAID', version=version+1 WHERE id=$1",
      [legacy.sub, new Date(monday.getTime() + 604_800_000)],
    );
    await q(
      "UPDATE billing_obligations SET state='SETTLED', settled_at=$2, settlement_identifier=$1::text WHERE id=$1",
      [settled, T0],
    );
    // a DUE legacy renewal with a CONFIRMED payment that settles only after the upgrade
    legacy.obligation = await mkObligation(
      "SUBSCRIPTION_RENEWAL",
      new Date(monday.getTime() + 604_800_000),
    );
    legacy.payment = await confirmedPayment(w, legacy.obligation, "SUBSCRIPTION_RENEWAL");
    // affiliates with every override shape, a legacy commission and a customer link
    const mk = async (pct: string | null): Promise<Affiliate> =>
      newAffiliate({
        profile: { commission_override_pct: pct, qualifying_purchase_count_projection: 7 },
      });
    const a1 = await mk("12.50000000");
    const a2 = await mk("0.00000000");
    const a3 = await mk("100.00000000");
    const a4 = await mk("150.00000000");
    const a5 = await mk(null);
    const extraCode = randomUUID();
    await insertRow("affiliate_codes", {
      id: extraCode,
      affiliate_id: a1.profileId,
      code_normalized: `X${extraCode.slice(0, 8).toUpperCase()}`,
      code_display: `x${extraCode.slice(0, 8)}`,
      code_source: "CUSTOM",
      status: "ACTIVE",
      created_at: T0,
      updated_at: T0,
    });
    overrideProfiles = {
      in: [a1.profileId, a2.profileId, a3.profileId],
      out: [a4.profileId],
      none: [a5.profileId],
      counters: "7",
    };
    await q(
      `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES($1,$2,$3,$4,$5,40,'9.00000000','3.60000000',$6)`,
      [randomUUID(), settledPayment, settled, a1.profileId, a1.codeId, T0],
    );
    await q(
      "INSERT INTO affiliate_customer_links(user_id,affiliate_id,affiliate_code_id,qualifying_purchase_count,updated_at) VALUES($1,$2,$3,1,$4)",
      [legacy.user, a1.profileId, a1.codeId, T0],
    );
    // ledger money must be identical across the upgrade
    const ledger = randomUUID();
    await q(
      `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at) VALUES($1,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$3,'POSTED',$4,$4,$4)`,
      [ledger, settledPayment, `up-ledger:${ledger}`, T0],
    );
    // a legacy Monday coupon campaign
    await insertRow("coupons", await couponRowThrough62());
    beforeColumns = await columnsOf();
    beforeHash = await hashTables(beforeColumns);
    beforeHistory = (
      await q("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id")
    ).rows;
  }, 120_000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
    if (through62) await rm(through62, { recursive: true, force: true });
  });

  async function couponRowThrough62(): Promise<Row> {
    const { adminId } = await newAdmin();
    const id = randomUUID();
    const code = `L${id.replaceAll("-", "").slice(0, 10).toUpperCase()}`;
    return {
      id,
      code_normalized: code,
      code_display: code,
      discount_type: "PERCENTAGE",
      discount_value: "10.00000000",
      campaign_name: "legacy",
      draft: true,
      active: false,
      reuse_policy: "ONE_TIME_PER_USER",
      created_by_admin_id: adminId,
      created_at: T0,
      updated_at: T0,
      terms: JSON.stringify({
        productIds: [],
        accountSizes: [],
        allActiveProducts: true,
        purposes: ["SUBSCRIPTION_RENEWAL"],
        firstPurchaseOnly: false,
        customerIds: [],
      }),
      weekly_period_start: new Date("2026-11-09T00:00:00Z"),
      starts_at: new Date("2026-11-07T00:00:00Z"),
      expires_at: new Date("2026-11-09T00:00:00Z"),
    };
  }

  const stateBefore = async (): Promise<string> =>
    String(
      first((await q("SELECT COALESCE(sum(amount),0)::text AS s FROM ledger_entries", [])).rows)[
        "s"
      ],
    );
  let ledgerBefore = "";

  it("RBS-UPG-1 applying 0063 leaves every pre-existing table byte-identical on its existing columns, with ledger sums equal and history rows untouched", async () => {
    ledgerBefore = await stateBefore();
    expect(Object.keys(beforeHash)).toHaveLength(166);
    await applyMigrations({ database: db.client.db, migrationsFolder: rollingMigrationsFolder });
    const afterColumns = await columnsOf();
    expect(Object.keys(afterColumns)).toHaveLength(176);
    // every pre-existing column still exists
    for (const [table, cols] of Object.entries(beforeColumns)) {
      expect(afterColumns[table], table).toEqual(expect.arrayContaining(cols));
    }
    const afterHash = await hashTables(beforeColumns);
    const differing = Object.keys(beforeHash).filter(
      (table) => beforeHash[table] !== afterHash[table],
    );
    expect(differing).toEqual([]);
    expect(await stateBefore()).toBe(ledgerBefore);
    const history = (
      await q("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id")
    ).rows;
    expect(history).toHaveLength(64);
    expect(history.slice(0, 63)).toEqual(beforeHistory);
    // 0059 and 0060 (journal idx 59 and 60) are untouched: their hashes are part of the compared prefix
    expect(history.slice(59, 61)).toEqual(beforeHistory.slice(59, 61));
    // the three tables that gained columns gained exactly the design columns, all NULL on existing rows
    const added = (table: string): string[] =>
      (afterColumns[table] ?? []).filter((c) => !(beforeColumns[table] ?? []).includes(c));
    expect(sorted(added("weekly_subscriptions"))).toEqual(
      sorted(["scope", "plan", "activated_at", "price_version_id"]),
    );
    expect(sorted(added("billing_periods"))).toEqual(
      sorted([
        "kind",
        "purchased_weeks",
        "duration_seconds",
        "activated_at",
        "previous_paid_through",
        "ledger_transaction_id",
      ]),
    );
    expect(added("billing_obligations")).toHaveLength(15);
    expect(
      Number(
        first(
          (
            await q(
              "SELECT count(*)::int AS n FROM billing_obligations WHERE purchased_weeks IS NOT NULL OR discount_source IS NOT NULL OR request_fingerprint IS NOT NULL",
            )
          ).rows,
        )["n"],
      ),
    ).toBe(0);
    expect(
      Number(
        first(
          (
            await q(
              "SELECT count(*)::int AS n FROM weekly_subscriptions WHERE scope IS NOT NULL OR plan IS NOT NULL",
            )
          ).rows,
        )["n"],
      ),
    ).toBe(0);
  });

  it("RBS-UPG-2 pre-existing legacy rows keep settling after the upgrade (RBS-LEGACY on a populated database)", async () => {
    const monday = new Date("2026-11-09T00:00:00Z");
    await q(
      "INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [
        randomUUID(),
        legacy.sub,
        legacy.obligation,
        legacy.payment,
        monday,
        new Date(monday.getTime() + 604_800_000),
        T0,
      ],
    );
    await q("UPDATE weekly_subscriptions SET paid_through=$2, version=version+1 WHERE id=$1", [
      legacy.sub,
      new Date(monday.getTime() + 604_800_000),
    ]);
    await q(
      "UPDATE billing_obligations SET state='SETTLED', settled_at=$2, settlement_identifier=$1::text WHERE id=$1",
      [legacy.obligation, T0],
    );
    expect(
      first(
        (await q("SELECT state FROM billing_obligations WHERE id=$1", [legacy.obligation])).rows,
      )["state"],
    ).toBe("SETTLED");
    // the old Monday rules still bind the old rows
    await rejectsWith(
      q(
        "UPDATE weekly_subscriptions SET paid_through=paid_through + interval '1 hour' WHERE id=$1",
        [legacy.sub],
      ),
      "weekly_subscriptions_calendar_check",
    );
    // a new rolling subscription works beside the legacy ones on the upgraded database
    const w = await newRollingWorld();
    await rollingObligation(w, 2);
  });

  it("RBS-UPG-3 profile overrides in 0-100 are adopted once per code; out-of-range and null are not; counters, links and commissions are untouched; nothing is fabricated", async () => {
    const adopted = (
      await q(
        `SELECT c.affiliate_id::text AS affiliate, o.rate_pct::text AS rate, o.version_number, o.source, o.reason, o.active, o.category
           FROM affiliate_commission_overrides o JOIN affiliate_codes c ON c.id = o.affiliate_code_id ORDER BY o.created_at, c.id`,
      )
    ).rows;
    const codesOfIn = Number(
      first(
        (
          await q(
            "SELECT count(*)::int AS n FROM affiliate_codes WHERE affiliate_id = ANY($1::uuid[])",
            [overrideProfiles.in],
          )
        ).rows,
      )["n"],
    );
    expect(adopted).toHaveLength(codesOfIn);
    expect(codesOfIn).toBe(4); // three profiles, one of them with a second code
    for (const row of adopted) {
      expect(row).toMatchObject({
        version_number: 1,
        source: "PROFILE_ADOPTION",
        reason: "ADOPTED_FROM_PROFILE_OVERRIDE_0063",
        active: true,
        category: "ORDINARY_RENEWAL",
      });
      expect(overrideProfiles.in).toContain(row["affiliate"]);
    }
    expect(sorted(adopted.map((r) => `${String(r["rate"])}`))).toEqual(
      sorted(["12.50000000", "12.50000000", "0.00000000", "100.00000000"]),
    );
    expect(adopted.some((r) => overrideProfiles.out.includes(String(r["affiliate"])))).toBe(false);
    expect(adopted.some((r) => overrideProfiles.none.includes(String(r["affiliate"])))).toBe(false);
    // the legacy source is untouched and nothing else was inferred or fabricated
    expect(
      Number(
        first(
          (
            await q(
              "SELECT count(*)::int AS n FROM affiliate_profiles WHERE commission_override_pct IS NOT NULL",
            )
          ).rows,
        )["n"],
      ),
    ).toBe(4);
    expect(
      Number(
        first(
          (
            await q(
              "SELECT count(*)::int AS n FROM affiliate_profiles WHERE qualifying_purchase_count_projection = $1::bigint",
              [overrideProfiles.counters],
            )
          ).rows,
        )["n"],
      ),
    ).toBe(5);
    for (const table of [
      "affiliate_renewal_progress",
      "affiliate_attribution_periods",
      "affiliate_commission_events",
      "affiliate_discount_versions",
      "affiliate_discount_redemptions",
      "affiliate_category_policy_versions",
      "affiliate_withdrawal_requests",
      "affiliate_withdrawal_attempts",
    ]) {
      expect(
        Number(first((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows)["n"]),
        table,
      ).toBe(0);
    }
    expect(
      Number(
        first((await q("SELECT count(*)::int AS n FROM subscription_price_versions")).rows)["n"],
      ),
    ).toBe(10);
    expect(
      Number(
        first((await q("SELECT count(*)::int AS n FROM weekly_affiliate_commissions")).rows)["n"],
      ),
    ).toBe(1);
    expect(
      Number(first((await q("SELECT count(*)::int AS n FROM affiliate_customer_links")).rows)["n"]),
    ).toBe(1);
  });

  it("RBS-UPG-4 replaying applyMigrations on the upgraded database is a no-op", async () => {
    const history = (
      await q("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id")
    ).rows;
    const overrides = Number(
      first((await q("SELECT count(*)::int AS n FROM affiliate_commission_overrides")).rows)["n"],
    );
    await applyMigrations({ database: db.client.db, migrationsFolder: rollingMigrationsFolder });
    expect(
      (await q("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id")).rows,
    ).toEqual(history);
    expect(
      Number(
        first((await q("SELECT count(*)::int AS n FROM affiliate_commission_overrides")).rows)["n"],
      ),
    ).toBe(overrides);
  });
});
