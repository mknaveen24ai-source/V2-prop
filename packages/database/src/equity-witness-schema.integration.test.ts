import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/** Migration 0064: evaluation_equity_witnesses, the Engine's last observed qualification-target equity (EW-1..4). */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-03T00:00:00.000Z");
const T1 = new Date("2026-11-03T00:00:10.000Z");

let db: IsolatedTestDatabase;
beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 120_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
}, 30_000);

const q = (text: string, params: readonly unknown[] = []) => db.client.query(text, [...params]);
let displayNumber = 830000;
let baseNumber = 830000;

/** One evaluation attempt with its own account (the fixture shape used by the lifecycle schema tests). */
async function attempt(): Promise<{ attemptId: string; accountId: string }> {
  const userId = randomUUID();
  const accountId = randomUUID();
  const attemptId = randomUUID();
  const [checkout, order, challenge, phase] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  await q(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@ew.test`, T0, ++displayNumber],
  );
  await q(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
       equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at,activated_at)
     VALUES($1,$2,$3,'CHALLENGE','USD',10000,10000,10000,0,0,0,'ACTIVE','{}'::jsonb,4,$4,$4,$4)`,
    [accountId, userId, `EW-${accountId}`, T0],
  );
  const product = (
    await q(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND status='ACTIVE' LIMIT 1",
    )
  ).rows[0] as { id: string };
  const model = (
    await q(
      "SELECT m.id::text AS model, v.id::text AS version FROM challenge_models m JOIN challenge_model_rule_versions v ON v.model_id=m.id WHERE v.status='ACTIVE'",
    )
  ).rows[0] as { model: string; version: string };
  await q(
    `INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
       unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,
       currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
    [checkout, randomUUID(), userId, product.id, randomUUID(), randomUUID(), T0],
  );
  await q(
    `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
       base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
    [order, randomUUID(), checkout, userId, product.id, T0],
  );
  await q(
    `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
       original_account_size,product_version,current_phase_number,status,created_at,version)
     VALUES ($1,$2,$3,'ONE_STEP',$4,$5,10000,4,1,'ACTIVE',$6,0)`,
    [challenge, userId, order, model.model, model.version, T0],
  );
  await q(
    `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
     VALUES ($1,$2,1,'{"version":4}'::jsonb,12,'PENDING',$3)`,
    [phase, challenge, T0],
  );
  await q(
    `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at)
     VALUES ($1,$2,1,$3::uuid,'EW-'||replace($3::text,'-',''),$4,'ACTIVE',$5)`,
    [attemptId, phase, accountId, ++baseNumber, T0],
  );
  return { attemptId, accountId };
}

function insertWitness(
  a: { attemptId: string; accountId: string },
  over: Record<string, unknown> = {},
) {
  const v = {
    balance_version: 3,
    account_version: 7,
    equity: "10600.123456785",
    quotes: "[]",
    schedules: "[]",
    observed_at: T0,
    valid_until: T1,
    sequence: 1,
    ...over,
  };
  return q(
    `INSERT INTO evaluation_equity_witnesses(challenge_phase_attempt_id,trading_account_id,balance_version,account_version,
       equity,quotes,schedules,observed_at,valid_until,sequence)
     VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10)`,
    [
      a.attemptId,
      a.accountId,
      v.balance_version,
      v.account_version,
      v.equity,
      v.quotes,
      v.schedules,
      v.observed_at,
      v.valid_until,
      v.sequence,
    ],
  );
}

describe("migration 0064 evaluation_equity_witnesses (EW-1..4)", () => {
  it("EW-1 stores one row per attempt and rounds the equity half-up at 8 decimals", async () => {
    const a = await attempt();
    await insertWitness(a);
    await expect(insertWitness(a)).rejects.toThrow(
      /evaluation_equity_witnesses_pkey|duplicate key/,
    );
    expect(
      (
        await q(
          "SELECT equity::text AS e, sequence::text AS s FROM evaluation_equity_witnesses WHERE challenge_phase_attempt_id=$1",
          [a.attemptId],
        )
      ).rows,
    ).toEqual([{ e: "10600.12345679", s: "1" }]);
  }, 60_000);

  it("EW-2 refuses a non-finite equity, an expired window, non-array evidence and negative versions", async () => {
    const a = await attempt();
    await expect(insertWitness(a, { equity: "NaN" })).rejects.toThrow(
      "evaluation_equity_witnesses_equity_check",
    );
    await expect(insertWitness(a, { valid_until: T0 })).rejects.toThrow(
      "evaluation_equity_witnesses_validity_check",
    );
    await expect(insertWitness(a, { quotes: "{}" })).rejects.toThrow(
      "evaluation_equity_witnesses_evidence_check",
    );
    await expect(insertWitness(a, { schedules: "null" })).rejects.toThrow(
      "evaluation_equity_witnesses_evidence_check",
    );
    await expect(insertWitness(a, { balance_version: -1 })).rejects.toThrow(
      "evaluation_equity_witnesses_versions_check",
    );
    await expect(insertWitness(a, { sequence: -1 })).rejects.toThrow(
      "evaluation_equity_witnesses_versions_check",
    );
  }, 60_000);

  it("EW-3 is upsert-only: a re-observation moves forward, never back, and stays on the attempt's own account", async () => {
    const a = await attempt();
    const other = await attempt();
    await insertWitness(a);
    const upsert = (observed: Date) =>
      q(
        `INSERT INTO evaluation_equity_witnesses(challenge_phase_attempt_id,trading_account_id,balance_version,account_version,
           equity,quotes,schedules,observed_at,valid_until,sequence)
         VALUES($1,$2,4,8,10700,'[]','[]',$3,$4,2)
         ON CONFLICT (challenge_phase_attempt_id) DO UPDATE SET balance_version=EXCLUDED.balance_version,
           account_version=EXCLUDED.account_version,equity=EXCLUDED.equity,observed_at=EXCLUDED.observed_at,
           valid_until=EXCLUDED.valid_until,sequence=EXCLUDED.sequence`,
        [a.attemptId, a.accountId, observed, new Date(observed.getTime() + 10_000)],
      );
    await upsert(T1);
    await expect(upsert(new Date(T0.getTime() - 1))).rejects.toThrow("EQUITY_WITNESS_NOT_FORWARD");
    await expect(
      insertWitness({ attemptId: other.attemptId, accountId: a.accountId }),
    ).rejects.toThrow("EQUITY_WITNESS_ACCOUNT_MISMATCH");
    expect(
      (
        await q(
          "SELECT count(*)::int AS n FROM evaluation_equity_witnesses WHERE challenge_phase_attempt_id=$1",
          [a.attemptId],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  }, 60_000);

  it("EW-4 has no access for PUBLIC and no cascading foreign keys", async () => {
    expect(
      (
        await q(
          `SELECT has_table_privilege('public','public.evaluation_equity_witnesses','INSERT') AS ins,
                  has_function_privilege('public','public.guard_evaluation_equity_witness()','EXECUTE') AS fn`,
        )
      ).rows,
    ).toEqual([{ ins: false, fn: false }]);
    expect(
      (
        await q(
          `SELECT confdeltype, confupdtype FROM pg_constraint
            WHERE conrelid='evaluation_equity_witnesses'::regclass AND contype='f' ORDER BY conname`,
        )
      ).rows,
    ).toEqual([
      { confdeltype: "a", confupdtype: "a" },
      { confdeltype: "a", confupdtype: "a" },
    ]);
  }, 60_000);
});
