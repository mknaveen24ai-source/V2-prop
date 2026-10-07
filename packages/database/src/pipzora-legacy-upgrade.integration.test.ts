import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-09-19T12:00:00.000Z");

async function prePipzoraMigrations(count = 20): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "propfirm-pre-pipzora-"));
  const metaFolder = join(folder, "meta");
  await mkdir(metaFolder);
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as { readonly entries: readonly { readonly tag: string }[] };
  const entries = journal.entries.slice(0, count);
  await writeFile(
    join(metaFolder, "_journal.json"),
    `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
  );
  await Promise.all(
    entries.map((entry) =>
      copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
    ),
  );
  return folder;
}

describe("Pipzora migrations on populated legacy history", () => {
  it("adds close provenance without backfilling or changing historical execution evidence", async () => {
    const oldFolder = await prePipzoraMigrations(33);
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
  it("preserves product, checkout, order, challenge, and phase FKs while preserving 24 historical models and adding six one-step SKUs once", async () => {
    const oldFolder = await prePipzoraMigrations();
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
         VALUES ($1,'LEGACY-PIPZORA-ORDER',$2,$3,$4,$5::jsonb,100,0,100,'USD','NONE',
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

      await applyMigrations({ database: database.client.db, migrationsFolder });
      await applyMigrations({ database: database.client.db, migrationsFolder });

      const preserved = await database.client.query<{
        readonly product_snapshot: typeof productSnapshot;
        readonly rule_snapshot: typeof ruleSnapshot;
        readonly model_id: string | null;
        readonly challenge_model_id: string | null;
      }>(
        `SELECT orders.product_snapshot,phase.rule_snapshot,products.model_id,
                challenge.challenge_model_id
           FROM challenge_orders orders
           JOIN challenge_products products ON products.id=orders.challenge_product_id
           JOIN challenges challenge ON challenge.challenge_order_id=orders.id
           JOIN challenge_phases phase ON phase.challenge_id=challenge.id
          WHERE orders.id=$1 AND challenge.id=$2 AND phase.id=$3`,
        [orderId, challengeId, phaseId],
      );
      expect(preserved.rows).toEqual([
        {
          product_snapshot: productSnapshot,
          rule_snapshot: ruleSnapshot,
          model_id: null,
          challenge_model_id: null,
        },
      ]);
      const catalog = await database.client.query<{
        readonly models: string;
        readonly skus: string;
        readonly invalid_prices: string;
      }>(
        `SELECT (SELECT COUNT(*) FROM challenge_models)::text AS models,
                (SELECT COUNT(*) FROM challenge_products WHERE model_id IS NOT NULL)::text AS skus,
                (SELECT COUNT(*) FROM challenge_products WHERE status='ACTIVE'
                  AND NOT ((account_size=5000 AND base_price=10)
                    OR (account_size=10000 AND base_price=20)
                    OR (account_size=25000 AND base_price=50)
                    OR (account_size=50000 AND base_price=100)
                    OR (account_size=100000 AND base_price=200)
                    OR (account_size=200000 AND base_price=400)))::text AS invalid_prices`,
        [],
      );
      expect(catalog.rows[0]).toEqual({ models: "25", skus: "54", invalid_prices: "0" });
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
    const folder = await prePipzoraMigrations(31);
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
        "SELECT challenge_type,account_size::text,base_price::text FROM challenge_products WHERE status='ACTIVE' ORDER BY account_size",
        [],
      );
      expect(active.rows).toHaveLength(6);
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
