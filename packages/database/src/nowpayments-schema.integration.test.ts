import { createHash, randomUUID } from "node:crypto";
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
  plantLegacyAccount,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * NOWPayments NP-U1: migration 0067 (design section 5, rulings NP-R1/NP-R3). A clean chain proves the new
 * columns, CHECKs, triggers and inbox constraints; a chain stopped at 0066 and populated with Plisio-era rows
 * proves a poisoned upgrade rolls back whole and the real upgrade keeps every row and identifier.
 */

vi.setConfig({ testTimeout: 120_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-11-10T12:00:00.000Z");
const MIGRATION_TAG = "0067_nowpayments_incoming_provider";
type Row = Record<string, unknown>;

const sha = (value: string): string => createHash("sha256").update(value).digest("hex");
let userSequence = 0;
const productByDatabase = new WeakMap<IsolatedTestDatabase, string>();

async function createChainFolder(lastIdx: number, prefix: string, poison = false): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string; when: number }[] };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIdx);
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  if (poison) {
    const last = entries[entries.length - 1];
    entries.push({
      idx: lastIdx + 1,
      version: "7",
      when: (last?.when ?? 0) + 86_400_000,
      tag: "9999_poison",
      breakpoints: true,
    } as never);
    await writeFile(join(folder, "9999_poison.sql"), "SELECT 1 / 0;\n");
  }
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  return folder;
}

async function createDatabase(folder: string): Promise<IsolatedTestDatabase> {
  return createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
}

function queryOf(db: IsolatedTestDatabase) {
  return (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
}

async function plantPayment(
  db: IsolatedTestDatabase,
  provider: string,
  status = "AWAITING_PAYMENT",
): Promise<{ paymentId: string; userId: string }> {
  const q = queryOf(db);
  const userId = randomUUID();
  userSequence += 1;
  await q(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'ACTIVE',$4,$4)`,
    [userId, 391_000 + userSequence, `${userId}@example.test`, NOW],
  );
  let productId = productByDatabase.get(db);
  if (productId === undefined) {
    productId = randomUUID();
    // A synthetic RETIRED one-time product bound to the model's superseded rule carries one-time purchases.
    await q(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,
          created_at,updated_at,model_id,model_rule_version_id,billing_kind)
       SELECT $1,2,'ONE_STEP',10000,20,'USD','RETIRED',$2,$2,m.id,v.id,'ONE_TIME'
         FROM challenge_models m JOIN challenge_model_rule_versions v ON v.model_id=m.id
        WHERE m.model_code='PROP_VENTURAS_ONE_STEP' AND v.rule_version=2`,
      [productId, NOW],
    );
    productByDatabase.set(db, productId);
  }
  const checkoutId = await insertChallengeCheckoutFixture(db, {
    userId,
    challengeProductId: productId,
    productSnapshot: { schemaVersion: 1 },
    unitBaseAmount: "20.00000000",
    unitFinalAmount: "20.00000000",
    status: "AWAITING_PAYMENT",
    createdAt: NOW,
  });
  const paymentId = randomUUID();
  await q(
    `INSERT INTO payments
       (id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,network,
        status,provider,provider_reference,provider_metadata,created_at,updated_at,version)
     VALUES ($1,$2,$3,$4,'CHALLENGE_PURCHASE',$5,'CRYPTO','NOWPAYMENTS_HOSTED',$6,$7,$8,'{}',$9,$9,0)`,
    [
      paymentId,
      randomUUID(),
      randomUUID(),
      userId,
      checkoutId,
      status,
      provider,
      randomUUID(),
      NOW,
    ],
  );
  return { paymentId, userId };
}

async function insertInvoiceRow(
  db: IsolatedTestDatabase,
  paymentId: string,
  provider: string,
  extra: { transactionId?: string; columns?: Record<string, unknown> } = {},
): Promise<string> {
  const id = randomUUID();
  const columns: Record<string, unknown> = {
    id,
    payment_id: paymentId,
    provider,
    provider_transaction_id: extra.transactionId ?? `tx-${id}`,
    provider_order_id: paymentId,
    relationship: "ROOT",
    provider_status: "waiting",
    first_seen_at: NOW,
    last_seen_at: NOW,
    ...extra.columns,
  };
  const names = Object.keys(columns);
  await queryOf(db)(
    `INSERT INTO payment_provider_invoices(${names.join(",")})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(",")})`,
    Object.values(columns),
  );
  return id;
}

async function insertInbox(
  db: IsolatedTestDatabase,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID();
  const columns: Record<string, unknown> = {
    id,
    provider: "NOWPAYMENTS",
    raw_body_sha256: sha(`raw-${id}`),
    financial_identity: sha(`fin-${id}`),
    signature_profile: "SORTED_RECURSIVE_JS_NUMBERS",
    provider_payment_id: "5077125051",
    evidence: JSON.stringify({ payment_id: "5077125051", payment_status: "waiting" }),
    body_bytes: 120,
    ...overrides,
  };
  const names = Object.keys(columns);
  await queryOf(db)(
    `INSERT INTO payment_provider_inbox(${names.join(",")})
     VALUES (${names.map((_, index) => `$${index + 1}`).join(",")})`,
    Object.values(columns),
  );
  return String(columns["id"]);
}

const NEW_PAYMENT_COLUMNS = [
  "checkout_deadline_at",
  "intent_fingerprint",
  "last_reconciliation_success_at",
  "provider_expires_at",
  "quote_expires_at",
  "reconciliation_consecutive_failures",
  "reconciliation_success_count",
];
const NEW_INVOICE_COLUMNS = [
  "actually_paid_fiat",
  "evidence_hash",
  "network",
  "origin_type",
  "outcome_amount",
  "outcome_currency",
  "provider_created_at",
  "provider_expiry_estimate_at",
  "provider_invoice_id",
  "provider_updated_at",
  "required_crypto_amount_first_seen",
  "required_crypto_amount_latest",
];

describe("NOWPayments schema on a clean chain (NP-A11)", () => {
  let db: IsolatedTestDatabase;
  let q: ReturnType<typeof queryOf>;

  beforeAll(async () => {
    db = await createDatabase(migrationsFolder);
    q = queryOf(db);
  }, 120_000);
  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  });

  it("applies exactly 69 migrations (0068 last, 0067 at index 67) and 180 application tables including the inbox", async () => {
    const history = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(history.rows[0]?.["n"]).toBe(69);
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    expect(journal.entries[67]?.tag).toBe(MIGRATION_TAG);
    expect(journal.entries.at(-1)?.tag).toBe("0068_retire_legacy_billing_write_paths");
    const tables = await q(
      `SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_schema='public' AND table_type='BASE TABLE' AND table_name <> '__drizzle_migrations'`,
    );
    expect(tables.rows[0]?.["n"]).toBe(180);
  });

  it("adds the payments, invoice-evidence and inbox columns with exact types and precision", async () => {
    const columns = await q(
      `SELECT table_name, column_name, data_type, numeric_precision, numeric_scale, is_nullable
         FROM information_schema.columns
        WHERE table_schema='public'
          AND table_name IN ('payments','payment_provider_invoices','payment_provider_inbox')`,
    );
    const byKey = new Map(
      columns.rows.map((r) => [`${String(r["table_name"])}.${String(r["column_name"])}`, r]),
    );
    for (const name of NEW_PAYMENT_COLUMNS) expect(byKey.has(`payments.${name}`), name).toBe(true);
    for (const name of NEW_INVOICE_COLUMNS)
      expect(byKey.has(`payment_provider_invoices.${name}`), name).toBe(true);
    for (const name of [
      "required_crypto_amount_first_seen",
      "required_crypto_amount_latest",
      "outcome_amount",
    ]) {
      const column = byKey.get(`payment_provider_invoices.${name}`);
      expect([column?.["numeric_precision"], column?.["numeric_scale"]], name).toEqual([38, 18]);
    }
    const fiat = byKey.get("payment_provider_invoices.actually_paid_fiat");
    expect([fiat?.["numeric_precision"], fiat?.["numeric_scale"]]).toEqual([24, 8]);
    expect(byKey.get("payments.reconciliation_consecutive_failures")?.["is_nullable"]).toBe("NO");
    expect(byKey.get("payments.reconciliation_success_count")?.["is_nullable"]).toBe("NO");
    expect(byKey.get("payment_provider_inbox.evidence")?.["data_type"]).toBe("jsonb");
    expect(byKey.get("payment_provider_inbox.claim_generation")?.["data_type"]).toBe("bigint");
    expect(byKey.get("payment_provider_inbox.signature_profile")?.["is_nullable"]).toBe("YES");
  });

  it("records the exact constraint, index and trigger names", async () => {
    const constraints = (
      await q(
        `SELECT conname FROM pg_constraint
          WHERE conrelid IN ('public.payments'::regclass,'public.payment_provider_invoices'::regclass,
                             'public.payment_reconciliation_attempts'::regclass,
                             'public.payment_provider_inbox'::regclass)`,
      )
    ).rows.map((row) => String(row["conname"]));
    for (const name of [
      "payments_reconciliation_consecutive_failures_check",
      "payments_reconciliation_success_count_check",
      "payments_intent_fingerprint_check",
      "payment_provider_invoices_provider_check",
      "payment_provider_invoices_evidence_amounts_check",
      "payment_provider_invoices_evidence_hash_check",
      "payment_provider_invoices_provider_provider_transaction_id_key",
      "payment_reconciliation_attempts_provider_check",
      "payment_reconciliation_attempts_trigger_check",
      "payment_provider_inbox_raw_body_unique",
      "payment_provider_inbox_financial_identity_unique",
      "payment_provider_inbox_claim_check",
      "payment_provider_inbox_state_check",
      "payment_provider_inbox_provider_check",
      "payment_provider_inbox_signature_profile_check",
      "payment_provider_inbox_evidence_check",
    ])
      expect(constraints, name).toContain(name);
    const indexes = (
      await q(
        `SELECT indexname FROM pg_indexes WHERE schemaname='public'
          AND tablename IN ('payments','payment_provider_invoices','payment_provider_inbox')`,
      )
    ).rows.map((row) => String(row["indexname"]));
    for (const name of [
      "payments_provider_intent_fingerprint_unique",
      "payment_provider_invoices_provider_invoice_idx",
      "payment_provider_inbox_state_due_idx",
      "payment_provider_inbox_provider_payment_idx",
    ])
      expect(indexes, name).toContain(name);
    const triggers = (
      await q(
        `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal
          AND tgrelid IN ('public.payments'::regclass,'public.payment_provider_invoices'::regclass,
                          'public.payment_provider_inbox'::regclass)`,
      )
    ).rows.map((row) => String(row["tgname"]));
    for (const name of [
      "payments_intent_fingerprint_guard",
      "payment_provider_invoices_identity_guard",
      "payment_provider_inbox_evidence_guard",
    ])
      expect(triggers, name).toContain(name);
    const functionConfig = await q(
      `SELECT proname, proconfig FROM pg_proc
        WHERE proname IN ('guard_payment_intent_fingerprint','guard_payment_provider_invoice_identity',
                          'guard_payment_provider_inbox_evidence')`,
    );
    expect(functionConfig.rows).toHaveLength(3);
    for (const row of functionConfig.rows)
      expect(row["proconfig"], String(row["proname"])).toEqual(["search_path=pg_catalog, public"]);
  });

  it("widens the invoice and attempt provider CHECKs to PLISIO, NOWPAYMENTS and MOCK only", async () => {
    for (const provider of ["PLISIO", "NOWPAYMENTS", "MOCK"]) {
      const { paymentId } = await plantPayment(db, provider);
      await insertInvoiceRow(db, paymentId, provider);
      await q(
        `INSERT INTO payment_reconciliation_attempts
           (id,payment_id,provider,trigger,outcome,started_at,completed_at)
         VALUES ($1,$2,$3,'INBOX','SUCCEEDED',$4,$4)`,
        [randomUUID(), paymentId, provider, NOW],
      );
    }
    const { paymentId } = await plantPayment(db, "NOWPAYMENTS");
    for (const provider of ["BTCPAY_SERVER", "STRIPE", "nowpayments"]) {
      await expect(insertInvoiceRow(db, paymentId, provider), provider).rejects.toThrow(
        /payment_provider_invoices_provider_check/,
      );
      await expect(
        q(
          `INSERT INTO payment_reconciliation_attempts
             (id,payment_id,provider,trigger,outcome,started_at,completed_at)
           VALUES ($1,$2,$3,'SCHEDULED','FAILED',$4,$4)`,
          [randomUUID(), paymentId, provider, NOW],
        ),
        provider,
      ).rejects.toThrow(/payment_reconciliation_attempts_provider_check/);
    }
    await expect(
      q(
        `INSERT INTO payment_reconciliation_attempts
           (id,payment_id,provider,trigger,outcome,started_at,completed_at)
         VALUES ($1,$2,'NOWPAYMENTS','WEBHOOK','FAILED',$3,$3)`,
        [randomUUID(), paymentId, NOW],
      ),
    ).rejects.toThrow(/payment_reconciliation_attempts_trigger_check/);
    // Existing triggers stay accepted.
    for (const trigger of ["CREATE_RECOVERY", "CALLBACK", "SCHEDULED", "ADMIN", "INBOX"])
      await q(
        `INSERT INTO payment_reconciliation_attempts
           (id,payment_id,provider,trigger,outcome,started_at,completed_at)
         VALUES ($1,$2,'NOWPAYMENTS',$3,'SKIPPED',$4,$4)`,
        [randomUUID(), paymentId, trigger, NOW],
      );
  });

  it("defaults the F3 counters and enforces the intent fingerprint format, uniqueness and immutability", async () => {
    const { paymentId } = await plantPayment(db, "NOWPAYMENTS");
    const defaults = (
      await q(
        `SELECT reconciliation_consecutive_failures AS f, reconciliation_success_count AS s,
                intent_fingerprint AS i, last_reconciliation_success_at AS l,
                checkout_deadline_at AS c FROM payments WHERE id=$1`,
        [paymentId],
      )
    ).rows[0];
    expect(defaults).toEqual({ f: 0, s: "0", i: null, l: null, c: null });

    await expect(
      q("UPDATE payments SET intent_fingerprint='ABC' WHERE id=$1", [paymentId]),
    ).rejects.toThrow(/payments_intent_fingerprint_check/);
    await expect(
      q("UPDATE payments SET reconciliation_consecutive_failures=-1 WHERE id=$1", [paymentId]),
    ).rejects.toThrow(/payments_reconciliation_consecutive_failures_check/);
    await expect(
      q("UPDATE payments SET reconciliation_success_count=-1 WHERE id=$1", [paymentId]),
    ).rejects.toThrow(/payments_reconciliation_success_count_check/);

    const fingerprint = sha("intent-1");
    await q("UPDATE payments SET intent_fingerprint=$2 WHERE id=$1", [paymentId, fingerprint]);
    await q("UPDATE payments SET intent_fingerprint=$2, status='DETECTED' WHERE id=$1", [
      paymentId,
      fingerprint,
    ]);
    await expect(
      q("UPDATE payments SET intent_fingerprint=$2 WHERE id=$1", [paymentId, sha("intent-2")]),
    ).rejects.toThrow(/PAYMENT_INTENT_FINGERPRINT_IMMUTABLE/);
    await expect(
      q("UPDATE payments SET intent_fingerprint=NULL WHERE id=$1", [paymentId]),
    ).rejects.toThrow(/PAYMENT_INTENT_FINGERPRINT_IMMUTABLE/);

    const other = await plantPayment(db, "NOWPAYMENTS");
    await expect(
      q("UPDATE payments SET intent_fingerprint=$2 WHERE id=$1", [other.paymentId, fingerprint]),
    ).rejects.toThrow(/payments_provider_intent_fingerprint_unique/);
    const mock = await plantPayment(db, "MOCK");
    await q("UPDATE payments SET intent_fingerprint=$2 WHERE id=$1", [mock.paymentId, fingerprint]);
    const nullA = await plantPayment(db, "NOWPAYMENTS");
    const nullB = await plantPayment(db, "NOWPAYMENTS");
    expect(nullA.paymentId).not.toBe(nullB.paymentId);
  });

  it("keeps invoice identity and the first-seen required amount immutable", async () => {
    const { paymentId } = await plantPayment(db, "NOWPAYMENTS");
    const other = await plantPayment(db, "NOWPAYMENTS");
    const id = await insertInvoiceRow(db, paymentId, "NOWPAYMENTS", {
      transactionId: "pay-1",
      columns: {
        provider_invoice_id: "inv-1",
        required_crypto_amount_first_seen: "0.000123450000000001",
        required_crypto_amount_latest: "0.000123450000000001",
      },
    });
    await expect(
      q("UPDATE payment_provider_invoices SET payment_id=$2 WHERE id=$1", [id, other.paymentId]),
    ).rejects.toThrow(/PAYMENT_PROVIDER_PAYMENT_BINDING_IMMUTABLE/);
    await expect(
      q("UPDATE payment_provider_invoices SET provider_transaction_id='pay-2' WHERE id=$1", [id]),
    ).rejects.toThrow(/PAYMENT_PROVIDER_TRANSACTION_IMMUTABLE/);
    await expect(
      q("UPDATE payment_provider_invoices SET provider_invoice_id='inv-2' WHERE id=$1", [id]),
    ).rejects.toThrow(/PAYMENT_PROVIDER_INVOICE_IMMUTABLE/);
    await expect(
      q("UPDATE payment_provider_invoices SET provider_invoice_id=NULL WHERE id=$1", [id]),
    ).rejects.toThrow(/PAYMENT_PROVIDER_INVOICE_IMMUTABLE/);
    await expect(
      q(
        "UPDATE payment_provider_invoices SET required_crypto_amount_first_seen='0.5' WHERE id=$1",
        [id],
      ),
    ).rejects.toThrow(/PAYMENT_REQUIRED_AMOUNT_FIRST_SEEN_IMMUTABLE/);
    await expect(
      q("UPDATE payment_provider_invoices SET required_crypto_amount_first_seen=NULL WHERE id=$1", [
        id,
      ]),
    ).rejects.toThrow(/PAYMENT_REQUIRED_AMOUNT_FIRST_SEEN_IMMUTABLE/);

    // Mutable evidence still updates, including the latest requirement and an idempotent same-value write.
    await q(
      `UPDATE payment_provider_invoices
          SET provider_status='finished', required_crypto_amount_latest='0.000123460000000000',
              required_crypto_amount_first_seen='0.000123450000000001', last_seen_at=$2
        WHERE id=$1`,
      [id, new Date(NOW.getTime() + 1000)],
    );
    expect(
      (
        await q(
          `SELECT required_crypto_amount_first_seen AS first, required_crypto_amount_latest AS latest
             FROM payment_provider_invoices WHERE id=$1`,
          [id],
        )
      ).rows[0],
    ).toEqual({ first: "0.000123450000000001", latest: "0.000123460000000000" });

    // A first-seen amount may be set once from NULL, then it is frozen; unset invoice ids may be set once.
    const later = await insertInvoiceRow(db, paymentId, "NOWPAYMENTS", { transactionId: "pay-3" });
    await q(
      `UPDATE payment_provider_invoices SET provider_invoice_id='inv-1',
              required_crypto_amount_first_seen='1.000000000000000000' WHERE id=$1`,
      [later],
    );
    await expect(
      q("UPDATE payment_provider_invoices SET required_crypto_amount_first_seen='2' WHERE id=$1", [
        later,
      ]),
    ).rejects.toThrow(/PAYMENT_REQUIRED_AMOUNT_FIRST_SEEN_IMMUTABLE/);
    await expect(
      insertInvoiceRow(db, other.paymentId, "NOWPAYMENTS", { transactionId: "pay-1" }),
    ).rejects.toThrow(/payment_provider_invoices_provider_provider_transaction_id_key/);
    await expect(
      insertInvoiceRow(db, paymentId, "NOWPAYMENTS", {
        columns: { evidence_hash: "NOT-HEX" },
      }),
    ).rejects.toThrow(/payment_provider_invoices_evidence_hash_check/);
    await expect(
      insertInvoiceRow(db, paymentId, "NOWPAYMENTS", {
        columns: { outcome_amount: "-1" },
      }),
    ).rejects.toThrow(/payment_provider_invoices_evidence_amounts_check/);
  });

  it("stores exact numeric(38,18) and numeric(24,8) values without float rounding", async () => {
    const { paymentId } = await plantPayment(db, "NOWPAYMENTS");
    const id = await insertInvoiceRow(db, paymentId, "NOWPAYMENTS", {
      columns: {
        required_crypto_amount_first_seen: "12345678901234567890.123456789012345678",
        outcome_amount: "0.000000000000000001",
        actually_paid_fiat: "9999999999999999.12345678",
      },
    });
    const stored = (
      await q(
        `SELECT required_crypto_amount_first_seen AS a, outcome_amount AS b, actually_paid_fiat AS c
           FROM payment_provider_invoices WHERE id=$1`,
        [id],
      )
    ).rows[0];
    expect(stored).toEqual({
      a: "12345678901234567890.123456789012345678",
      b: "0.000000000000000001",
      c: "9999999999999999.12345678",
    });
    await expect(
      insertInvoiceRow(db, paymentId, "NOWPAYMENTS", {
        columns: { required_crypto_amount_first_seen: "100000000000000000000.1" },
      }),
    ).rejects.toThrow(/numeric field overflow/);
    await expect(
      insertInvoiceRow(db, paymentId, "NOWPAYMENTS", {
        columns: { actually_paid_fiat: "10000000000000000.00000001" },
      }),
    ).rejects.toThrow(/numeric field overflow/);
  });

  it("enforces inbox uniqueness on the raw body hash and the financial identity per provider", async () => {
    const rawHash = sha("same-raw");
    const identity = sha("same-identity");
    await insertInbox(db, { raw_body_sha256: rawHash, financial_identity: identity });
    await expect(insertInbox(db, { raw_body_sha256: rawHash })).rejects.toThrow(
      /payment_provider_inbox_raw_body_unique/,
    );
    await expect(insertInbox(db, { financial_identity: identity })).rejects.toThrow(
      /payment_provider_inbox_financial_identity_unique/,
    );
    // Same hashes under another provider are a distinct key; replay is a conflict, not an error, with DO NOTHING.
    await insertInbox(db, {
      provider: "MOCK",
      signature_profile: null,
      raw_body_sha256: rawHash,
      financial_identity: identity,
    });
    const replay = await q(
      `INSERT INTO payment_provider_inbox
         (id,provider,raw_body_sha256,financial_identity,signature_profile,provider_payment_id,evidence,body_bytes)
       VALUES ($1,'NOWPAYMENTS',$2,$3,'SORTED_RECURSIVE_RAW_TOKENS','5077125051','{}',2)
       ON CONFLICT DO NOTHING RETURNING id`,
      [randomUUID(), rawHash, sha("different")],
    );
    expect(replay.rows).toHaveLength(0);
  });

  it("stores the matched signature profile and restricts provider, state, hashes, size and counters", async () => {
    for (const profile of [
      "SORTED_RECURSIVE_JS_NUMBERS",
      "SORTED_RECURSIVE_RAW_TOKENS",
      "SORTED_TOP_LEVEL_JS_NUMBERS",
    ]) {
      const id = await insertInbox(db, { signature_profile: profile });
      expect(
        (
          await q(
            "SELECT signature_profile AS p, state, claim_generation AS g FROM payment_provider_inbox WHERE id=$1",
            [id],
          )
        ).rows[0],
      ).toEqual({ p: profile, state: "PENDING", g: "0" });
    }
    await expect(insertInbox(db, { signature_profile: "UNKNOWN_PROFILE" })).rejects.toThrow(
      /payment_provider_inbox_signature_profile_check/,
    );
    await expect(insertInbox(db, { signature_profile: null })).rejects.toThrow(
      /payment_provider_inbox_signature_profile_check/,
    );
    await expect(
      insertInbox(db, { provider: "MOCK", signature_profile: "SORTED_RECURSIVE_JS_NUMBERS" }),
    ).rejects.toThrow(/payment_provider_inbox_signature_profile_check/);
    await expect(insertInbox(db, { provider: "PLISIO", signature_profile: null })).rejects.toThrow(
      /payment_provider_inbox_provider_check/,
    );
    await expect(insertInbox(db, { state: "DONE" })).rejects.toThrow(
      /payment_provider_inbox_state_check/,
    );
    for (const state of ["PENDING", "PROCESSING", "COMPLETED", "UNBOUND", "FAILED_REVIEW"])
      await insertInbox(db, { state });
    await expect(insertInbox(db, { raw_body_sha256: "ABC" })).rejects.toThrow(
      /payment_provider_inbox_raw_body_sha256_check/,
    );
    await expect(insertInbox(db, { financial_identity: sha("x").toUpperCase() })).rejects.toThrow(
      /payment_provider_inbox_financial_identity_check/,
    );
    await expect(insertInbox(db, { body_bytes: 65_537 })).rejects.toThrow(
      /payment_provider_inbox_body_bytes_check/,
    );
    await expect(insertInbox(db, { consecutive_failures: -1 })).rejects.toThrow(
      /payment_provider_inbox_consecutive_failures_check/,
    );
    await expect(insertInbox(db, { claim_generation: -1 })).rejects.toThrow(
      /payment_provider_inbox_claim_generation_check/,
    );
    await expect(insertInbox(db, { evidence: JSON.stringify([1, 2]) })).rejects.toThrow(
      /payment_provider_inbox_evidence_check/,
    );
    await insertInbox(db, { evidence: JSON.stringify({ pad: "a".repeat(16_000) }) });
    await expect(
      insertInbox(db, { evidence: JSON.stringify({ pad: "a".repeat(16_384) }) }),
    ).rejects.toThrow(/payment_provider_inbox_evidence_check/);
  });

  it("enforces the claim pair CHECK and freezes inbox evidence and bindings", async () => {
    const id = await insertInbox(db);
    await expect(
      q("UPDATE payment_provider_inbox SET claim_id=$2 WHERE id=$1", [id, randomUUID()]),
    ).rejects.toThrow(/payment_provider_inbox_claim_check/);
    await expect(
      q("UPDATE payment_provider_inbox SET claimed_at=$2 WHERE id=$1", [id, NOW]),
    ).rejects.toThrow(/payment_provider_inbox_claim_check/);
    await q(
      `UPDATE payment_provider_inbox SET claim_id=$2, claimed_at=$3, claim_generation=claim_generation+1,
              state='PROCESSING' WHERE id=$1`,
      [id, randomUUID(), NOW],
    );
    await q(
      `UPDATE payment_provider_inbox SET claim_id=NULL, claimed_at=NULL, state='COMPLETED',
              completed_at=$2, completion='SETTLED' WHERE id=$1`,
      [id, NOW],
    );
    for (const assignment of [
      "evidence='{}'::jsonb",
      "raw_body_sha256=repeat('a',64)",
      "financial_identity=repeat('b',64)",
      "provider_payment_id='other'",
      "signature_profile='SORTED_TOP_LEVEL_JS_NUMBERS'",
      "body_bytes=1",
      "received_at=now()",
      "provider='MOCK', signature_profile=NULL",
    ])
      await expect(
        q(`UPDATE payment_provider_inbox SET ${assignment} WHERE id=$1`, [id]),
        assignment,
      ).rejects.toThrow(/PAYMENT_INBOX_EVIDENCE_IMMUTABLE/);
    const { paymentId } = await plantPayment(db, "NOWPAYMENTS");
    const other = await plantPayment(db, "NOWPAYMENTS");
    await q("UPDATE payment_provider_inbox SET payment_id=$2, provider_order_id=$3 WHERE id=$1", [
      id,
      paymentId,
      "order-1",
    ]);
    await expect(
      q("UPDATE payment_provider_inbox SET payment_id=$2 WHERE id=$1", [id, other.paymentId]),
    ).rejects.toThrow(/PAYMENT_INBOX_BINDING_IMMUTABLE/);
    await expect(
      q("UPDATE payment_provider_inbox SET provider_order_id='order-2' WHERE id=$1", [id]),
    ).rejects.toThrow(/PAYMENT_INBOX_BINDING_IMMUTABLE/);
    await expect(
      q("UPDATE payment_provider_inbox SET payment_id=$2 WHERE id=$1", [
        await insertInbox(db),
        randomUUID(),
      ]),
    ).rejects.toThrow(/payment_provider_inbox_payment_id_payments_id_fk/);
  });

  it("rolls a failed statement back whole and leaves the schema usable", async () => {
    const before = await q("SELECT count(*)::int AS n FROM payment_provider_inbox");
    const client = db.client;
    await client.query("BEGIN", []);
    await insertInbox(db, { provider_payment_id: "rollback-row" });
    await expect(insertInbox(db, { state: "INVALID" })).rejects.toThrow(
      /payment_provider_inbox_state_check/,
    );
    await client.query("ROLLBACK", []);
    const after = await q("SELECT count(*)::int AS n FROM payment_provider_inbox");
    expect(after.rows[0]?.["n"]).toBe(before.rows[0]?.["n"]);
    expect(
      (
        await q(
          "SELECT count(*)::int AS n FROM payment_provider_inbox WHERE provider_payment_id='rollback-row'",
        )
      ).rows[0]?.["n"],
    ).toBe(0);
    await insertInbox(db, { provider_payment_id: "after-rollback" });
  });
});

describe("NOWPAYMENTS populated upgrade from 0066 (NP-A11)", () => {
  let db: IsolatedTestDatabase;
  let q: ReturnType<typeof queryOf>;
  let chain66: string;
  let chain67Poison: string;
  const seeded: { paymentId: string; obligationId: string; invoiceId: string } = {
    paymentId: "",
    obligationId: "",
    invoiceId: "",
  };
  let beforeSnapshot: Record<string, string> = {};

  const COLUMNS: Record<string, string[]> = {
    payments: [
      "id",
      "public_payment_id",
      "idempotency_key",
      "provider",
      "provider_reference",
      "status",
      "network",
      "asset",
      "expires_at",
      "reconciliation_attempt_count",
      "version",
    ],
    payment_provider_invoices: [
      "id",
      "payment_id",
      "provider",
      "provider_transaction_id",
      "provider_order_id",
      "relationship",
      "provider_status",
      "crypto_amount",
      "received_amount",
    ],
    payment_reconciliation_attempts: ["id", "payment_id", "provider", "trigger", "outcome"],
    payment_events: ["id", "payment_id", "provider", "provider_event_id", "payload_hash"],
    payment_mismatch_reviews: ["id", "payment_id", "decision", "reason", "asset"],
    billing_obligations: ["id", "state", "settlement_identifier", "amount"],
  };

  async function snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const row = (
        await q(
          `SELECT count(*)::int AS n,
                  md5(coalesce(string_agg(r.txt, '' ORDER BY r.txt), '')) AS h
             FROM (SELECT (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(t)) e(k, v)
                            WHERE k = ANY($1::text[]))::text AS txt
                     FROM public."${table}" t) r`,
          [columns],
        )
      ).rows[0] as Row;
      out[table] = `${String(row["n"])}:${String(row["h"])}`;
    }
    return out;
  }

  beforeAll(async () => {
    chain66 = await createChainFolder(66, "np-pre67-");
    chain67Poison = await createChainFolder(67, "np-poison-", true);
    db = await createDatabase(chain66);
    q = queryOf(db);
  }, 120_000);
  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
    await Promise.all([
      rm(chain66, { recursive: true, force: true }),
      rm(chain67Poison, { recursive: true, force: true }),
    ]);
  });

  it("builds the 0066 chain without the inbox, then plants Plisio-era rows", async () => {
    expect(
      (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
    ).toBe(67);
    expect(
      (await q("SELECT to_regclass('public.payment_provider_inbox') IS NULL AS absent")).rows[0]?.[
        "absent"
      ],
    ).toBe(true);
    await setDatabaseRiskClock(db, new Date("2026-11-09T08:00:00.000Z"));
    const account = await plantLegacyAccount(db, {
      key: "plisioEra",
      createdAt: new Date("2026-11-09T08:00:00.000Z"),
      obligation: "DUE_ISSUED",
    });
    const payment = (
      await q(
        "SELECT id::text AS id FROM payments WHERE user_id=$1 AND provider='PLISIO' ORDER BY created_at LIMIT 1",
        [account.userId],
      )
    ).rows[0];
    seeded.paymentId = String(payment?.["id"]);
    seeded.obligationId = String(account.obligationId);
    await q(
      `UPDATE billing_obligations SET state='SETTLED', settled_at=$2, settlement_identifier=$3 WHERE id=$1`,
      [seeded.obligationId, NOW, "PLISIO:legacy-ref-0001"],
    );
    seeded.invoiceId = randomUUID();
    await q(
      `INSERT INTO payment_provider_invoices
         (id,payment_id,provider,provider_transaction_id,provider_order_id,relationship,provider_status,
          crypto_amount,crypto_currency,received_amount,first_seen_at,last_seen_at)
       VALUES ($1,$2::uuid,'PLISIO','legacy-tx-1',$2::text,'ROOT','completed',0.001,'BTC',0.001,$3,$3)`,
      [seeded.invoiceId, seeded.paymentId, NOW],
    );
    await q(
      `INSERT INTO payment_reconciliation_attempts(id,payment_id,provider,trigger,outcome,started_at,completed_at)
       VALUES ($1,$2,'PLISIO','CALLBACK','SUCCEEDED',$3,$3)`,
      [randomUUID(), seeded.paymentId, NOW],
    );
    await q(
      `INSERT INTO payment_events(id,payment_id,provider,provider_event_id,normalized_status,payload_hash,received_at)
       VALUES ($1,$2,'PLISIO','legacy-event-1','CONFIRMED',$3,$4)`,
      [randomUUID(), seeded.paymentId, sha("legacy"), NOW],
    );
    const adminId = randomUUID();
    await q(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,$2,$2,'Upgrade Admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
      [adminId, `${adminId}@example.test`, NOW],
    );
    await q(
      `INSERT INTO payment_mismatch_reviews(id,payment_id,admin_id,decision,reason,expected_asset_quantity,received_asset_quantity,asset,network,created_at)
       VALUES ($1,$2,$3,'REJECTED','AMOUNT_MISMATCH',0.002,0.001,'BTC','PLISIO_HOSTED',$4)`,
      [randomUUID(), seeded.paymentId, adminId, NOW],
    );
    beforeSnapshot = await snapshot();
    for (const table of Object.keys(COLUMNS))
      expect(beforeSnapshot[table], table).not.toMatch(/^0:/);
  });

  it("rolls a poisoned upgrade back whole: no column, table, trigger or history row from 0067 survives", async () => {
    await expect(
      applyMigrations({ database: db.client.db, migrationsFolder: chain67Poison }),
    ).rejects.toThrow();
    expect(
      (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
    ).toBe(67);
    expect(
      (await q("SELECT to_regclass('public.payment_provider_inbox') IS NULL AS absent")).rows[0]?.[
        "absent"
      ],
    ).toBe(true);
    const columns = await q(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema='public' AND table_name='payments' AND column_name='intent_fingerprint'`,
    );
    expect(columns.rows[0]?.["n"]).toBe(0);
    const triggers = await q(
      "SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('payments_intent_fingerprint_guard','payment_provider_invoices_identity_guard')",
    );
    expect(triggers.rows[0]?.["n"]).toBe(0);
    // The old provider CHECK is still in force (PLISIO only).
    await expect(
      q(
        `INSERT INTO payment_provider_invoices
           (id,payment_id,provider,provider_transaction_id,provider_order_id,relationship,provider_status,first_seen_at,last_seen_at)
         VALUES ($1,$2::uuid,'NOWPAYMENTS','still-blocked',$2::text,'ROOT','waiting',$3,$3)`,
        [randomUUID(), seeded.paymentId, NOW],
      ),
    ).rejects.toThrow(/payment_provider_invoices_provider_check/);
    expect(await snapshot()).toEqual(beforeSnapshot);
  });

  it("upgrades with the full folder: 69 history rows and every Plisio-era row and identifier intact", async () => {
    await applyMigrations({ database: db.client.db, migrationsFolder });
    expect(
      (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
    ).toBe(69);
    expect(await snapshot()).toEqual(beforeSnapshot);
    expect(
      (
        await q("SELECT settlement_identifier AS s FROM billing_obligations WHERE id=$1", [
          seeded.obligationId,
        ])
      ).rows[0]?.["s"],
    ).toBe("PLISIO:legacy-ref-0001");
    const payment = (
      await q(
        `SELECT intent_fingerprint AS i, checkout_deadline_at AS c, provider_expires_at AS p,
                quote_expires_at AS qe, reconciliation_consecutive_failures AS f,
                reconciliation_success_count AS s, last_reconciliation_success_at AS l
           FROM payments WHERE id=$1`,
        [seeded.paymentId],
      )
    ).rows[0];
    expect(payment).toEqual({ i: null, c: null, p: null, qe: null, f: 0, s: "0", l: null });
    const invoice = (
      await q(
        `SELECT provider_invoice_id AS i, required_crypto_amount_first_seen AS r, evidence_hash AS h
           FROM payment_provider_invoices WHERE id=$1`,
        [seeded.invoiceId],
      )
    ).rows[0];
    expect(invoice).toEqual({ i: null, r: null, h: null });
    expect(
      (await q("SELECT to_regclass('public.payment_provider_inbox') IS NOT NULL AS present"))
        .rows[0]?.["present"],
    ).toBe(true);
  });

  it("keeps historical Plisio rows writable and accepts NOWPayments rows next to them", async () => {
    await q(
      "UPDATE payment_provider_invoices SET provider_status='completed', last_seen_at=$2 WHERE id=$1",
      [seeded.invoiceId, new Date(NOW.getTime() + 5000)],
    );
    await q(
      `INSERT INTO payment_provider_invoices
         (id,payment_id,provider,provider_transaction_id,provider_order_id,relationship,provider_status,
          provider_invoice_id,required_crypto_amount_first_seen,first_seen_at,last_seen_at)
       VALUES ($1,$2::uuid,'NOWPAYMENTS','np-after-upgrade',$2::text,'ROOT','waiting','inv-after',0.5,$3,$3)`,
      [randomUUID(), seeded.paymentId, NOW],
    );
    await expect(
      q("UPDATE payments SET intent_fingerprint=$2 WHERE id=$1", [seeded.paymentId, "x"]),
    ).rejects.toThrow(/payments_intent_fingerprint_check/);
    await q(
      "UPDATE payments SET reconciliation_success_count=reconciliation_success_count+1 WHERE id=$1",
      [seeded.paymentId],
    );
    const plisioCount = await q(
      "SELECT count(*)::int AS n FROM payment_provider_invoices WHERE provider='PLISIO'",
    );
    expect(plisioCount.rows[0]?.["n"]).toBe(1);
  });
});
