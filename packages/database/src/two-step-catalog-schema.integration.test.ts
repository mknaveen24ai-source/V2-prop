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
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * Migration 0064 (design 3.3): the inert Two-Step catalog and the widened type checks (TS-CAT-1..5).
 * Prices come from the approved 0063 seed (spec 9.1); nothing is saleable until a later status flip.
 */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const PRICES: Record<string, string> = {
  "10000.00000000": "11.99000000",
  "25000.00000000": "23.99000000",
  "50000.00000000": "39.99000000",
  "100000.00000000": "55.99000000",
  "200000.00000000": "95.99000000",
};

const databases: IsolatedTestDatabase[] = [];
async function create(folder: string): Promise<IsolatedTestDatabase> {
  const database = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
  databases.push(database);
  return database;
}
let fresh: IsolatedTestDatabase;
let folder063: string;
beforeAll(async () => {
  fresh = await create(migrationsFolder);
  folder063 = await mkdtemp(join(tmpdir(), "ts-cat-pre64-"));
  await mkdir(join(folder063, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx < 64);
  await writeFile(join(folder063, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder063, `${tag}.sql`)),
    ),
  );
}, 120_000);
afterAll(async () => {
  for (const database of databases) {
    await database.close();
    await database.destroy();
  }
  await rm(folder063, { recursive: true, force: true });
}, 30_000);

const q = (database: IsolatedTestDatabase, text: string, params: readonly unknown[] = []) =>
  database.client.query<Record<string, unknown>>(text, [...params]);

describe("migration 0064 Two-Step catalog (TS-CAT-1..5)", () => {
  it("TS-CAT-1 adds the Two-Step model INACTIVE, rule version 4 DRAFT and keeps exactly one ACTIVE model and rule version", async () => {
    expect(
      (
        await q(
          fresh,
          "SELECT model_code, model_number, challenge_type, status FROM challenge_models ORDER BY model_number",
        )
      ).rows,
    ).toEqual([
      {
        model_code: "PROP_VENTURAS_ONE_STEP",
        model_number: 25,
        challenge_type: "ONE_STEP",
        status: "ACTIVE",
      },
      {
        model_code: "PROP_VENTURAS_TWO_STEP",
        model_number: 26,
        challenge_type: "TWO_STEP",
        status: "INACTIVE",
      },
    ]);
    expect(
      (
        await q(
          fresh,
          `SELECT m.model_code, v.rule_version, v.status FROM challenge_model_rule_versions v JOIN challenge_models m ON m.id=v.model_id
            WHERE v.rule_version = 4 ORDER BY m.model_number`,
        )
      ).rows,
    ).toEqual([
      { model_code: "PROP_VENTURAS_ONE_STEP", rule_version: 4, status: "ACTIVE" },
      { model_code: "PROP_VENTURAS_TWO_STEP", rule_version: 4, status: "DRAFT" },
    ]);
    expect(
      (
        await q(
          fresh,
          "SELECT count(*)::int AS n FROM challenge_model_rule_versions WHERE status='ACTIVE'",
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
    // the Two-Step version differs from ONE_STEP v4 in identity, model, status and timestamps only
    expect(
      (
        await q(
          fresh,
          `SELECT (to_jsonb(t) - ARRAY['id','model_id','status','effective_at','created_at'])
                 = (to_jsonb(o) - ARRAY['id','model_id','status','effective_at','created_at']) AS same
             FROM challenge_model_rule_versions t, challenge_model_rule_versions o
            WHERE t.status='DRAFT' AND o.status='ACTIVE'`,
        )
      ).rows,
    ).toEqual([{ same: true }]);
  }, 60_000);

  it("TS-CAT-2 has two 6 percent phases and five INACTIVE products at the approved Two-Step prices", async () => {
    expect(
      (
        await q(
          fresh,
          `SELECT r.phase_number, r.profit_target_percent::text AS target FROM challenge_model_phase_rules r
             JOIN challenge_model_rule_versions v ON v.id=r.rule_version_id WHERE v.status='DRAFT' ORDER BY r.phase_number`,
        )
      ).rows,
    ).toEqual([
      { phase_number: 1, target: "6.00000000" },
      { phase_number: 2, target: "6.00000000" },
    ]);
    const products = (
      await q(
        fresh,
        `SELECT p.account_size::text AS size, p.base_price::text AS price, p.status, p.billing_kind, p.product_version, p.currency,
                (p.base_price = s.unit_price AND s.status='PUBLISHED') AS seeded
           FROM challenge_products p JOIN subscription_price_versions s ON s.plan='TWO_STEP' AND s.account_size=p.account_size
          WHERE p.challenge_type='TWO_STEP' ORDER BY p.account_size`,
      )
    ).rows;
    expect(products).toHaveLength(5);
    for (const p of products) {
      expect(p).toMatchObject({
        price: PRICES[String(p["size"])],
        status: "INACTIVE",
        billing_kind: "WEEKLY",
        product_version: 4,
        currency: "USD",
        seeded: true,
      });
    }
    expect(
      (
        await q(
          fresh,
          "SELECT count(*)::int AS n FROM challenge_products WHERE status='ACTIVE' AND challenge_type='TWO_STEP'",
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  }, 60_000);

  it("TS-CAT-3 widens the four type checks to ONE_STEP and TWO_STEP only, and the model number to 26", async () => {
    const defs = (
      await q(
        fresh,
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname IN
           ('challenge_models_challenge_type_check','challenge_products_challenge_type_check','challenges_challenge_type_check',
            'coupon_challenge_types_challenge_type_check') ORDER BY conname`,
      )
    ).rows;
    expect(defs).toHaveLength(4);
    for (const d of defs) {
      expect(String(d["def"])).toContain("ONE_STEP");
      expect(String(d["def"])).toContain("TWO_STEP");
      expect(String(d["def"])).not.toContain("THREE_STEP");
    }
    expect(
      (
        await q(
          fresh,
          "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='challenge_models_model_number_check'",
        )
      ).rows[0]!["def"],
    ).toContain("26");
    await expect(
      q(fresh, "UPDATE challenge_models SET challenge_type='THREE_STEP' WHERE model_number=26"),
    ).rejects.toThrow("challenge_models_challenge_type_check");
    await expect(
      q(fresh, "UPDATE challenge_models SET model_number=27 WHERE model_number=26"),
    ).rejects.toThrow("challenge_models_model_number_check");
    await expect(
      q(
        fresh,
        "UPDATE challenge_products SET challenge_type='THREE_STEP' WHERE challenge_type='TWO_STEP'",
      ),
    ).rejects.toThrow("challenge_products_challenge_type_check");
  }, 60_000);

  it("TS-CAT-4 re-creates the CHALLENGE_2S public-number counter at 1", async () => {
    expect(
      (
        await q(
          fresh,
          "SELECT next_value::text AS n FROM display_id_counters WHERE namespace='CHALLENGE_2S'",
        )
      ).rows,
    ).toEqual([{ n: "1" }]);
  }, 60_000);

  it("TS-CAT-5 upgrades a populated 0063 database without touching a single pre-existing catalog row", async () => {
    const database = await create(folder063);
    const digest = () =>
      q(
        database,
        `SELECT (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_models t) AS models,
                (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_model_rule_versions t) AS rules,
                (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_model_phase_rules t) AS phases,
                (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_products t) AS products`,
      ).then((r) => r.rows[0]!);
    const before = await digest();
    const countBefore = (
      await q(database, "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")
    ).rows[0]!["n"];
    expect(countBefore).toBe(64);
    await applyMigrations({ database: database.client.db, migrationsFolder });
    expect(
      (await q(database, "SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]![
        "n"
      ],
    ).toBe(71);
    // only rows that did not exist before were added: restrict the digest to the pre-existing model
    const after = (
      await q(
        database,
        `SELECT (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_models t WHERE model_number<26) AS models,
                (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_model_rule_versions t
                   WHERE model_id=(SELECT id FROM challenge_models WHERE model_number=25)) AS rules,
                (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_model_phase_rules t
                   WHERE rule_version_id IN (SELECT id FROM challenge_model_rule_versions WHERE model_id=(SELECT id FROM challenge_models WHERE model_number=25))) AS phases,
                (SELECT md5(string_agg(t::text,'|' ORDER BY t::text)) FROM challenge_products t WHERE challenge_type='ONE_STEP') AS products`,
      )
    ).rows[0]!;
    expect(after).toEqual(before);
    expect((await q(database, "SELECT count(*)::int AS n FROM challenge_models")).rows).toEqual([
      { n: 2 },
    ]);
  }, 120_000);
});
