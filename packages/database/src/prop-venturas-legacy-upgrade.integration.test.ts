import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

// Identifier policy (Prop Venturas rebrand): every database here is built from a journal prefix
// that ends at 0044 or earlier, before migration 0057 renames the brand. The `PIPZORA_*` model
// codes asserted below are therefore the data those applied migrations create, not leftover
// branding; the renamed catalog is covered by prop-venturas-rename.integration.test.ts.
const sourceMigrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-09-19T12:00:00.000Z");

async function prePropVenturasMigrations(count = 20): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "propfirm-pre-prop-venturas-"));
  const metaFolder = join(folder, "meta");
  await mkdir(metaFolder);
  const journal = JSON.parse(
    await readFile(join(sourceMigrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as { readonly entries: readonly { readonly tag: string }[] };
  const entries = journal.entries.slice(0, count);
  await writeFile(
    join(metaFolder, "_journal.json"),
    `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
  );
  await Promise.all(
    entries.map((entry) =>
      copyFile(join(sourceMigrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
    ),
  );
  return folder;
}

describe("Prop Venturas historical migrations through 0044 on populated history", () => {
  let migrationsFolder: string;
  beforeAll(async () => {
    migrationsFolder = await prePropVenturasMigrations(45);
  });
  afterAll(async () => {
    await rm(migrationsFolder, { recursive: true, force: true });
  });
  it("0037 preserves populated 0036 purchased snapshots and risk journals, retires old sales and does not invent subscriptions", async () => {
    const oldFolder = await prePropVenturasMigrations(37);
    let database: IsolatedTestDatabase | undefined;
    try {
      database = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: oldFolder,
      });
      await setDatabaseRiskClock(database, NOW);
      const user = randomUUID(),
        account = randomUUID(),
        checkout = randomUUID(),
        payment = randomUUID();
      const product = (
        await database.client.query<{ id: string }>(
          "SELECT id FROM challenge_products WHERE account_size=5000 AND status='ACTIVE' LIMIT 1",
          [],
        )
      ).rows[0]!.id;
      await database.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,999037,$2,$2,'ACTIVE',$3,$3)",
        [user, `${user}@legacy.test`, NOW],
      );
      await insertChallengeCheckoutFixture(database, {
        checkoutId: checkout,
        userId: user,
        challengeProductId: product,
        productSnapshot: {
          accountSize: "5000.00000000",
          basePrice: "10.00000000",
          historical: true,
        },
        unitBaseAmount: "10.00000000",
        unitFinalAmount: "10.00000000",
        status: "COMPLETED",
        createdAt: NOW,
        completedAt: NOW,
      });
      await database.client.query(
        "INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,status,provider,provider_reference,created_at,updated_at) VALUES($1,$2,$2,$3,'CHALLENGE_PURCHASE',$4,'CRYPTO','CONFIRMED','PLISIO',$2,$5,$5)",
        [payment, randomUUID(), user, checkout, NOW],
      );
      await database.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1,$2,$3,'CHALLENGE','USD',5000,5000,5000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4"}',1,$4,$4)`,
        [account, user, `LEGACY-037-${account}`, NOW],
      );
      const read = () =>
        database!.client.query(
          `SELECT (SELECT to_jsonb(a) FROM trading_accounts a WHERE id=$1) AS account,(SELECT jsonb_agg(to_jsonb(m) ORDER BY balance_version) FROM balance_mutations m WHERE trading_account_id=$1) AS journal,(SELECT to_jsonb(a) FROM account_day_authorities a WHERE trading_account_id=$1) AS day_authority,(SELECT to_jsonb(c) FROM challenge_checkouts c WHERE id=$2) AS checkout,(SELECT to_jsonb(p)-'billing_obligation_id' FROM payments p WHERE id=$3) AS payment`,
          [account, checkout, payment],
        );
      const before = (await read()).rows;
      await applyMigrations({ database: database.client.db, migrationsFolder });
      expect((await read()).rows).toEqual(before);
      expect((await database.client.query("SELECT id FROM weekly_subscriptions", [])).rows).toEqual(
        [],
      );
      expect(
        (
          await database.client.query(
            "SELECT account_size::text,base_price::text,billing_kind FROM challenge_products WHERE status='ACTIVE' ORDER BY challenge_products.account_size",
            [],
          )
        ).rows,
      ).toEqual([
        { account_size: "10000.00000000", base_price: "9.00000000", billing_kind: "WEEKLY" },
        { account_size: "25000.00000000", base_price: "19.00000000", billing_kind: "WEEKLY" },
        { account_size: "50000.00000000", base_price: "29.00000000", billing_kind: "WEEKLY" },
        { account_size: "100000.00000000", base_price: "49.00000000", billing_kind: "WEEKLY" },
        { account_size: "200000.00000000", base_price: "99.00000000", billing_kind: "WEEKLY" },
      ]);
      expect(
        (
          await database.client.query("SELECT status FROM challenge_products WHERE id=$1", [
            product,
          ])
        ).rows[0]?.["status"],
      ).toBe("RETIRED");
      await applyMigrations({ database: database.client.db, migrationsFolder });
      expect((await read()).rows).toEqual(before);
    } finally {
      if (database) {
        await database.close();
        await database.destroy();
      }
      await rm(oldFolder, { recursive: true, force: true });
    }
  }, 30000);

  it("0036 preserves populated 0035 financial and daily history without inventing boundary, equity or version proof", async () => {
    const oldFolder = await prePropVenturasMigrations(36);
    let database: IsolatedTestDatabase | undefined;
    try {
      database = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: oldFolder,
      });
      const user = randomUUID(),
        account = randomUUID(),
        daily = randomUUID();
      await database.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,999036,$2,$2,'ACTIVE',$3,$3)",
        [user, `${user}@legacy.test`, NOW],
      );
      await database.client.query(
        `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
        floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
        VALUES($1,$2,$3,'CHALLENGE','USD',10000,9900,9900,0,-100,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4"}',1,$4,$4)`,
        [account, user, `LEGACY-036-${account}`, NOW],
      );
      await database.client.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,
        daily_floor,reference_source,captured_at,rule_snapshot_version) VALUES($1,$2,'2026-09-19',10000,9980,10000,9800,'EOD_MAX',$3,1)`,
        [daily, account, NOW],
      );
      const financial = await database.client.query(
        "SELECT (SELECT to_jsonb(t) FROM trading_accounts t WHERE id=$1) AS account,(SELECT jsonb_agg(to_jsonb(m) ORDER BY balance_version) FROM balance_mutations m WHERE trading_account_id=$1) AS journal",
        [account],
      );
      const original = await database.client.query(
        "SELECT to_jsonb(s) AS state FROM daily_risk_states s WHERE id=$1",
        [daily],
      );
      await applyMigrations({ database: database.client.db, migrationsFolder });
      await setDatabaseRiskClock(database, NOW);
      expect(
        (
          await database.client.query(
            "SELECT (SELECT to_jsonb(t) FROM trading_accounts t WHERE id=$1) AS account,(SELECT jsonb_agg(to_jsonb(m) ORDER BY balance_version) FROM balance_mutations m WHERE trading_account_id=$1) AS journal",
            [account],
          )
        ).rows,
      ).toEqual(financial.rows);
      expect(
        (
          await database.client.query(
            "SELECT to_jsonb(s)-ARRAY['provenance','balance_version','boundary_capture_id','equity_evidence','quote_evidence'] AS state FROM daily_risk_states s WHERE id=$1",
            [daily],
          )
        ).rows,
      ).toEqual(original.rows);
      expect(
        (
          await database.client.query(
            "SELECT provenance,balance_version,boundary_capture_id,equity_evidence,quote_evidence,reference_equity::text FROM daily_risk_states WHERE id=$1",
            [daily],
          )
        ).rows,
      ).toEqual([
        {
          provenance: "LEGACY_UNVERIFIED",
          balance_version: null,
          boundary_capture_id: null,
          equity_evidence: "UNAVAILABLE",
          quote_evidence: null,
          reference_equity: "9980.00000000",
        },
      ]);
      expect(
        (
          await database.client.query(
            "SELECT starting_day,effective_day,status,provisioning_balance,blocked_reason FROM account_day_authorities WHERE trading_account_id=$1",
            [account],
          )
        ).rows,
      ).toEqual([
        {
          starting_day: null,
          effective_day: null,
          status: "BLOCKED",
          provisioning_balance: null,
          blocked_reason: "LEGACY_BOUNDARY_HISTORY_UNPROVEN",
        },
      ]);
      await expect(
        database.client.query("SELECT public.assert_account_day_write($1)", [account]),
      ).rejects.toThrow("ACCOUNT_DAY_FENCED");
      expect(
        (
          await database.client.query(
            "SELECT public.account_day_history_issue($1,'2026-09-19') AS issue",
            [account],
          )
        ).rows,
      ).toEqual([{ issue: { reason: "LEGACY_BOUNDARY_HISTORY_UNPROVEN", day: "2026-09-19" } }]);
      const before = await database.client.query(
        "SELECT (SELECT jsonb_agg(to_jsonb(a)) FROM account_day_authorities a) AS authority,(SELECT jsonb_agg(to_jsonb(s)) FROM daily_risk_states s) AS states",
        [],
      );
      await applyMigrations({ database: database.client.db, migrationsFolder });
      expect(
        (
          await database.client.query(
            "SELECT (SELECT jsonb_agg(to_jsonb(a)) FROM account_day_authorities a) AS authority,(SELECT jsonb_agg(to_jsonb(s)) FROM daily_risk_states s) AS states",
            [],
          )
        ).rows,
      ).toEqual(before.rows);
      expect(
        (
          await database.client.query(
            "SELECT (SELECT count(*)::int FROM risk_boundary_captures) AS captures,(SELECT count(*)::int FROM risk_boundary_quotes) AS quotes",
            [],
          )
        ).rows,
      ).toEqual([{ captures: 0, quotes: 0 }]);
    } finally {
      if (database !== undefined) {
        await database.close();
        await database.destroy();
      }
      await rm(oldFolder, { recursive: true, force: true });
    }
  }, 30_000);
  it("adds close provenance without backfilling or changing historical execution evidence", async () => {
    const oldFolder = await prePropVenturasMigrations(33);
    let database: IsolatedTestDatabase | undefined;
    try {
      database = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: oldFolder,
      });
      const user = randomUUID();
      const account = randomUUID();
      const execution = randomUUID();
      await database.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,999001,'legacy-close@test.example','legacy-close@test.example','ACTIVE',$2,$2)",
        [user, NOW],
      );
      await database.client.query(
        "INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at) VALUES($1,$2,'LEGACY-CLOSE','CHALLENGE','USD',5000,4900,4900,0,-100,0,'ACTIVE','{}',1,$3,$3)",
        [account, user, NOW],
      );
      await database.client.query(
        "INSERT INTO trade_executions(id,trading_account_id,execution_type,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at) VALUES($1,$2,'CLOSE','EURUSD','SELL',1,1.1,-100,$3,$3)",
        [execution, account, NOW],
      );
      const before = await database.client.query("SELECT * FROM trade_executions WHERE id=$1", [
        execution,
      ]);
      await applyMigrations({ database: database.client.db, migrationsFolder });
      await applyMigrations({ database: database.client.db, migrationsFolder });
      const after = await database.client.query("SELECT * FROM trade_executions WHERE id=$1", [
        execution,
      ]);
      expect(after.rows).toEqual([{ ...before.rows[0], close_reason: null }]);
      await expect(
        database.client.query("UPDATE trade_executions SET close_reason='UNKNOWN' WHERE id=$1", [
          execution,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
    } finally {
      if (database !== undefined) {
        await database.close();
        await database.destroy();
      }
      await rm(oldFolder, { recursive: true, force: true });
    }
  }, 30_000);
  it("aligns populated development One-Step policy while preserving FKs, financial evidence, and replay stability", async () => {
    const oldFolder = await prePropVenturasMigrations();
    let database: IsolatedTestDatabase | undefined;
    try {
      const config = loadDatabaseToolingConfig();
      database = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(config),
        migrationsFolder: oldFolder,
      });
      const userId = randomUUID();
      const productId = randomUUID();
      const orderId = randomUUID();
      const challengeId = randomUUID();
      const phaseId = randomUUID();
      const accountId = randomUUID();
      const executionId = randomUUID();
      const transactionId = randomUUID();
      const productSnapshot = {
        schemaVersion: 1,
        legacyProduct: true,
        accountSize: "100000.00000000",
      };
      const ruleSnapshot = { schemaVersion: 1, legacyRules: true, maxDrawdownPercent: "4" };
      await database.client.query(
        `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES ($1,460019,$2,$2,'ACTIVE',$3,$3)`,
        [userId, `${userId}@example.test`, NOW],
      );
      await database.client.query(
        `INSERT INTO challenge_products
           (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
         VALUES ($1,1,'ONE_STEP',100000,100,'USD','ACTIVE',$2,$2)`,
        [productId, NOW],
      );
      const checkoutId = await insertChallengeCheckoutFixture(database, {
        userId,
        challengeProductId: productId,
        productSnapshot,
        unitBaseAmount: "100.00000000",
        unitFinalAmount: "100.00000000",
        createdAt: NOW,
      });
      await database.client.query(
        `INSERT INTO challenge_orders
           (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
            base_amount,discount_amount,final_amount,currency,code_application_type,status,
            created_at,updated_at)
         VALUES ($1,'LEGACY-PROP-VENTURAS-ORDER',$2,$3,$4,$5::jsonb,100,0,100,'USD','NONE',
                 'COMPLETED',$6,$6)`,
        [orderId, checkoutId, userId, productId, JSON.stringify(productSnapshot), NOW],
      );
      await database.client.query(
        `INSERT INTO challenges
           (id,user_id,challenge_order_id,challenge_type,original_account_size,
            product_version,current_phase_number,status,created_at)
         VALUES ($1,$2,$3,'ONE_STEP',100000,1,1,'ACTIVE',$4)`,
        [challengeId, userId, orderId, NOW],
      );
      await database.client.query(
        `INSERT INTO challenge_phases
           (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
         VALUES ($1,$2,1,$3::jsonb,8,'ACTIVE',$4)`,
        [phaseId, challengeId, JSON.stringify(ruleSnapshot), NOW],
      );
      await database.client.query(
        `INSERT INTO trading_accounts
           (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
            equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
            status,rule_snapshot,rule_snapshot_version,created_at,updated_at)
         VALUES ($1,$2,'LEGACY-PROP-VENTURAS-ACCOUNT','CHALLENGE','USD',100000,99900,
                 99900,0,-100,0,'ACTIVE',$3::jsonb,1,$4,$4)`,
        [accountId, userId, JSON.stringify(ruleSnapshot), NOW],
      );
      await database.client.query(
        `INSERT INTO challenge_phase_attempts
           (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
            base_public_number,status,created_at)
         VALUES ($1,$2,1,$3,'LEGACY-PROP-VENTURAS-ACCOUNT',460019,'ACTIVE',$4)`,
        [randomUUID(), phaseId, accountId, NOW],
      );
      await database.client.query(
        `INSERT INTO trade_executions
           (id,trading_account_id,execution_type,symbol,side,volume,execution_price,
            net_realized_pnl,executed_at,created_at)
         VALUES ($1,$2,'CLOSE','EURUSD','SELL',1,1.1,-100,$3,$3)`,
        [executionId, accountId, NOW],
      );
      await database.client.query(
        `INSERT INTO ledger_transactions
           (id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,created_at)
         VALUES ($1,'TRADE_CLOSE','TRADE_EXECUTION',$2,$3,'POSTED',$4,$4)`,
        [transactionId, executionId, `legacy-close-${executionId}`, NOW],
      );
      await database.client.query(
        `INSERT INTO ledger_entries
           (id,ledger_transaction_id,ledger_scope,account_id,user_id,entry_type,
            direction,amount,currency,created_at)
         VALUES ($1,$2,'TRADING_ACCOUNT',$3,$4,'REALIZED_LOSS','DEBIT',100,'USD',$5)`,
        [randomUUID(), transactionId, accountId, userId, NOW],
      );

      const client = database.client;
      // Compare original columns; later migrations add purchase-source and bundle metadata.
      const readFinancialEvidence = () =>
        client.query(
          `SELECT
             (SELECT to_jsonb(o)-ARRAY['product_snapshot','source','competition_prize_award_id']
                FROM challenge_orders o WHERE id=$1) AS orders,
             (SELECT to_jsonb(c)-ARRAY['product_snapshot','inventory_reservation_id','checkout_kind']
                FROM challenge_checkouts c WHERE id=$2) AS checkout,
             (SELECT jsonb_build_object('starting_balance',starting_balance::text,
                'balance',balance::text,'equity_snapshot',equity_snapshot::text,
                'floating_pnl_snapshot',floating_pnl_snapshot::text,
                'realized_pnl_snapshot',realized_pnl_snapshot::text,
                'used_margin_snapshot',used_margin_snapshot::text)
                FROM trading_accounts WHERE id=$3) AS balances,
             (SELECT jsonb_agg(to_jsonb(e)-'close_reason' ORDER BY id)
                FROM trade_executions e WHERE trading_account_id=$3) AS executions,
             (SELECT jsonb_agg(to_jsonb(t) ORDER BY id)
                FROM ledger_transactions t WHERE id=$4) AS transactions,
             (SELECT jsonb_agg(to_jsonb(e) ORDER BY id)
                FROM ledger_entries e WHERE ledger_transaction_id=$4) AS entries`,
          [orderId, checkoutId, accountId, transactionId],
        );
      const beforeFinancialEvidence = await readFinancialEvidence();
      await applyMigrations({ database: database.client.db, migrationsFolder });

      const preserved = await database.client.query<{
        readonly product_snapshot: Record<string, unknown>;
        readonly checkout_snapshot: Record<string, unknown>;
        readonly rule_snapshot: Record<string, unknown>;
        readonly account_snapshot: Record<string, unknown>;
        readonly model_id: string | null;
        readonly challenge_model_id: string;
        readonly model_rule_version_id: string;
        readonly rule_version: number;
        readonly model_code: string;
        readonly profit_target_pct: string;
        readonly canonical_consistency: string;
        readonly canonical_daily_loss: string;
        readonly canonical_overall_loss: string;
        readonly canonical_target: string;
        readonly original_account_size: string;
      }>(
        `SELECT orders.product_snapshot,checkout.product_snapshot AS checkout_snapshot,
                phase.rule_snapshot,account.rule_snapshot AS account_snapshot,products.model_id,
                challenge.challenge_model_id,challenge.model_rule_version_id,
                versions.rule_version,models.model_code,phase.profit_target_pct::text,
                versions.consistency_percent::text AS canonical_consistency,
                versions.daily_loss_percent::text AS canonical_daily_loss,
                versions.overall_loss_percent::text AS canonical_overall_loss,
                policy_phase.profit_target_percent::text AS canonical_target,
                challenge.original_account_size::text
           FROM challenge_orders orders
           JOIN challenge_checkouts checkout ON checkout.id=orders.checkout_id
           JOIN challenge_products products ON products.id=orders.challenge_product_id
           JOIN challenges challenge ON challenge.challenge_order_id=orders.id
           JOIN challenge_phases phase ON phase.challenge_id=challenge.id
           JOIN challenge_phase_attempts attempt ON attempt.challenge_phase_id=phase.id
           JOIN trading_accounts account ON account.id=attempt.trading_account_id
           JOIN challenge_models models ON models.id=challenge.challenge_model_id
           JOIN challenge_model_rule_versions versions
             ON versions.id=challenge.model_rule_version_id AND versions.model_id=models.id
           JOIN challenge_model_phase_rules policy_phase
             ON policy_phase.rule_version_id=versions.id AND policy_phase.phase_number=phase.phase_number
          WHERE orders.id=$1 AND challenge.id=$2 AND phase.id=$3 AND checkout.id=$4
            AND products.id=$5 AND account.id=$6 AND orders.user_id=$7
            AND checkout.user_id=$7 AND challenge.user_id=$7 AND account.user_id=$7
            AND checkout.challenge_product_id=products.id
            AND challenge.product_version=versions.rule_version
            AND account.rule_snapshot_version=versions.rule_version`,
        [orderId, challengeId, phaseId, checkoutId, productId, accountId, userId],
      );
      expect(preserved.rows).toHaveLength(1);
      const migrated = preserved.rows[0]!;
      expect(migrated).toMatchObject({
        model_id: null,
        model_code: "PIPZORA_ONE_STEP",
        profit_target_pct: "12.00000000",
        canonical_consistency: "35.00000000",
        canonical_daily_loss: "2.00000000",
        canonical_overall_loss: "4.00000000",
        canonical_target: "12.00000000",
        original_account_size: "100000.00000000",
      });
      const expectedPolicy = {
        schemaVersion: 2,
        businessModel: "ONE_STEP_2026_10",
        modelId: "PIPZORA_ONE_STEP",
        challengeModelId: migrated.challenge_model_id,
        modelRuleVersionId: migrated.model_rule_version_id,
        ruleVersion: migrated.rule_version,
        challengeType: "ONE_STEP",
        stepCount: 1,
        consistencyPercent: "35.00000000",
        dailyLossPercent: "2.00000000",
        overallLossPercent: "4.00000000",
        dailyReferenceMode: "EOD_CLOSED_BALANCE",
        brokerTimeZone: "UTC",
        maxDrawdownType: "TRAILING_BALANCE_REFERENCE",
        maxDrawdownLock: false,
        phases: [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }],
      };
      expect(migrated.rule_snapshot).toMatchObject({
        ...expectedPolicy,
        legacyRules: true,
        maxDrawdownPercent: "4",
      });
      expect(migrated.account_snapshot).toEqual(migrated.rule_snapshot);
      expect(migrated.product_snapshot).toMatchObject({
        ...productSnapshot,
        modelId: "PIPZORA_ONE_STEP",
        challengeModelId: migrated.challenge_model_id,
        modelRuleVersionId: migrated.model_rule_version_id,
        ruleSnapshotVersion: migrated.rule_version,
        ruleSnapshot: expectedPolicy,
      });
      expect(migrated.checkout_snapshot).toEqual(migrated.product_snapshot);
      expect(await readFinancialEvidence()).toEqual(beforeFinancialEvidence);

      const readReplayState = () =>
        client.query(
          `SELECT
             (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM challenges c) AS challenges,
             (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM challenge_phases p) AS phases,
             (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM trading_accounts a) AS accounts,
             (SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM challenge_orders o) AS orders,
             (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM challenge_checkouts c) AS checkouts,
             (SELECT jsonb_agg(to_jsonb(v) ORDER BY id) FROM challenge_model_rule_versions v) AS rules,
             (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM challenge_model_phase_rules p) AS policy_phases,
             (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM challenge_products p) AS products,
             (SELECT jsonb_agg(to_jsonb(m) ORDER BY id) FROM drizzle.__drizzle_migrations m) AS migrations`,
          [],
        );
      const beforeReplay = await readReplayState();
      await applyMigrations({ database: database.client.db, migrationsFolder });
      expect(await readReplayState()).toEqual(beforeReplay);
      expect(await readFinancialEvidence()).toEqual(beforeFinancialEvidence);
      const catalog = await database.client.query<{
        readonly models: string;
        readonly skus: string;
        readonly invalid_prices: string;
      }>(
        `SELECT (SELECT COUNT(*) FROM challenge_models)::text AS models,
                (SELECT COUNT(*) FROM challenge_products WHERE model_id IS NOT NULL)::text AS skus,
                (SELECT COUNT(*) FROM challenge_products WHERE status='ACTIVE'
                  AND NOT ((account_size=10000 AND base_price=9)
                    OR (account_size=25000 AND base_price=19)
                    OR (account_size=50000 AND base_price=29)
                    OR (account_size=100000 AND base_price=49)
                    OR (account_size=200000 AND base_price=99)))::text AS invalid_prices`,
        [],
      );
      expect(catalog.rows[0]).toEqual({ models: "25", skus: "59", invalid_prices: "0" });
      await expect(
        database.client.query(
          `UPDATE challenge_model_rule_versions versions
              SET precision_average_planned_risk_percent=0.8,
                  precision_max_best_day_percent=25,
                  precision_max_single_day_loss_percent=2,
                  news_strike_limit=3
             FROM challenge_models models
            WHERE versions.model_id=models.id AND models.model_code='PIPZORA_PRECISION'`,
          [],
        ),
      ).resolves.toMatchObject({ rowCount: 1 });
      await expect(
        database.client.query(
          `UPDATE challenge_model_rule_versions versions
              SET axis_max_combined_planned_risk_percent=1.25
             FROM challenge_models models
            WHERE versions.model_id=models.id AND models.model_code='PIPZORA_AXIS'`,
          [],
        ),
      ).resolves.toMatchObject({ rowCount: 1 });
    } finally {
      if (database !== undefined) {
        await database.close();
        await database.destroy();
      }
      await rm(oldFolder, { recursive: true, force: true });
    }
  }, 30_000);
  it("leaves every historical active rule and phase definition unchanged during normalization", async () => {
    const folder = await prePropVenturasMigrations(31);
    let database: IsolatedTestDatabase | undefined;
    try {
      database = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: folder,
      });
      const rules = await database.client.query(
        "SELECT * FROM challenge_model_rule_versions ORDER BY id",
        [],
      );
      const phases = await database.client.query(
        "SELECT * FROM challenge_model_phase_rules ORDER BY id",
        [],
      );
      await applyMigrations({ database: database.client.db, migrationsFolder });
      const afterRules = await database.client.query(
        "SELECT rule.* FROM challenge_model_rule_versions rule JOIN challenge_models model ON model.id=rule.model_id WHERE model.model_code<>'PIPZORA_ONE_STEP' ORDER BY rule.id",
        [],
      );
      const afterPhases = await database.client.query(
        "SELECT phase.* FROM challenge_model_phase_rules phase JOIN challenge_model_rule_versions rule ON rule.id=phase.rule_version_id JOIN challenge_models model ON model.id=rule.model_id WHERE model.model_code<>'PIPZORA_ONE_STEP' ORDER BY phase.id",
        [],
      );
      expect(afterRules.rows).toEqual(rules.rows);
      expect(afterPhases.rows).toEqual(phases.rows);
      const active = await database.client.query(
        "SELECT challenge_type,account_size::text,base_price::text FROM challenge_products WHERE status='ACTIVE' ORDER BY challenge_products.account_size",
        [],
      );
      expect(active.rows).toHaveLength(5);
      expect(active.rows.every((row) => row["challenge_type"] === "ONE_STEP")).toBe(true);
    } finally {
      if (database !== undefined) {
        await database.close();
        await database.destroy();
      }
      await rm(folder, { recursive: true, force: true });
    }
  }, 30000);
});
