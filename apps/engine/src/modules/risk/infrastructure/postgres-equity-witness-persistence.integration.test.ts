import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  queryBalanceFixture,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EquityTargetWitnessInput } from "../application/index.js";
import { PostgresEquityWitnessPersistence } from "./postgres-equity-witness-persistence.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const STARTED_AT = new Date("2026-08-30T10:00:00.000Z");
const OBSERVED_AT = new Date("2026-08-30T12:00:00.000Z");
const EVENT = "ChallengeEquityTargetWitnessed";

interface Seed {
  readonly attemptId: string;
  readonly tradingAccountId: string;
}

// EF-WIT-1..3 (design 4 item 6, OI-5): the Engine witnesses target-reaching equity of mapped
// EOD-equity evaluation accounts only. S = 100000 and the phase target is 12%, so the target is 112000.
describe("PostgresEquityWitnessPersistence against PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let serial = 0;
  let witness: PostgresEquityWitnessPersistence;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);
  beforeEach(async () => {
    await resetDatabaseTables(db);
    await setDatabaseRiskClock(db, STARTED_AT);
    witness = new PostgresEquityWitnessPersistence(db.client);
  });
  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  }, 30_000);

  async function seed(
    options: { mapped?: boolean; mode?: string; balance?: string } = {},
  ): Promise<Seed> {
    const { mapped = true, mode = "EOD_EQUITY", balance = "112000" } = options;
    const n = ++serial;
    const userId = randomUUID();
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const tradingAccountId = randomUUID();
    const snapshot = {
      dailyLossPercent: "2",
      overallLossPercent: "4",
      dailyReferenceMode: mode,
    };
    await db.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)`,
      [userId, 900000 + n, `${userId}@wit.test`, STARTED_AT],
    );
    await db.client.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES($1,1,'ONE_STEP','100000','100','USD','ACTIVE',$2,$2)`,
      [productId, STARTED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(db, {
      userId,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: STARTED_AT,
    });
    await db.client.query(
      `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,
         final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES($1,$2,$3,$4,$5,$6::jsonb,'100','100','USD','NONE','COMPLETED',$7,$7,$7)`,
      [orderId, `PF-WIT-${n}`, checkoutId, userId, productId, JSON.stringify(snapshot), STARTED_AT],
    );
    await db.client.query(
      `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,version)
       VALUES($1,$2,$3,'ONE_STEP','100000',1,1,'ACTIVE',$4,1)`,
      [challengeId, userId, orderId, STARTED_AT],
    );
    await db.client.query(
      `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES($1,$2,1,$3::jsonb,'12','ACTIVE',$4)`,
      [phaseId, challengeId, JSON.stringify(snapshot), STARTED_AT],
    );
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
         equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
         rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES($1,$2,$3,'CHALLENGE','USD','100000','100000','100000','0','0','0','ACTIVE',$4::jsonb,1,$5,$5,$5,1)`,
      [tradingAccountId, userId, `WIT-${n}`, JSON.stringify(snapshot), STARTED_AT],
    );
    await queryBalanceFixture(
      db,
      tradingAccountId,
      "UPDATE trading_accounts SET balance=$2 WHERE id=$1",
      [tradingAccountId, balance],
    );
    await db.client.query(
      `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
         base_public_number,started_at,deadline_at,status,created_at,version)
       VALUES($1,$2,1,$3,$4,$5,$6,NULL,'ACTIVE',$6,1)`,
      [attemptId, phaseId, tradingAccountId, `WIT-${n}`, 900000 + n, STARTED_AT],
    );
    if (mapped) {
      const lifecycleId = randomUUID();
      await db.client.query(
        `INSERT INTO account_lifecycles(id,scope,challenge_id,state,version) VALUES($1,'EVALUATION',$2,'PENDING_ACTIVATION',0)`,
        [lifecycleId, challengeId],
      );
      await db.client.query(
        "INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal) VALUES($1,$2,1)",
        [tradingAccountId, lifecycleId],
      );
    }
    return { attemptId, tradingAccountId };
  }

  function input(
    seeded: Seed,
    overrides: Partial<EquityTargetWitnessInput> = {},
  ): EquityTargetWitnessInput {
    return {
      accountId: seeded.tradingAccountId,
      accountVersion: "1",
      positionVersions: [],
      equity: "112500.5",
      balance: "112000",
      quotes: [
        {
          symbol: "EURUSD",
          bid: "1.2",
          ask: "1.2001",
          providerId: "authoritative-feed",
          feedInstanceId: "feed-1",
          normalizedSequence: "7",
          providerTimestamp: OBSERVED_AT.toISOString(),
          receivedTimestamp: OBSERVED_AT.toISOString(),
        },
      ],
      observedAt: OBSERVED_AT,
      validUntil: new Date(OBSERVED_AT.getTime() + 30_000),
      ...overrides,
    };
  }

  async function counts() {
    const result = await db.client.query<{ witnesses: string; outbox: string }>(
      `SELECT (SELECT count(*) FROM evaluation_equity_witnesses)::text AS witnesses,
              (SELECT count(*) FROM outbox_messages WHERE event_type=$1)::text AS outbox`,
      [EVENT],
    );
    return result.rows[0];
  }

  it("EF-WIT-1 upserts the witness with versions, 8 dp equity, quotes and validity, and emits one coalesced outbox row", async () => {
    const seeded = await seed();
    expect(await witness.observe(input(seeded))).toBe("EMITTED");
    const row = (
      await db.client.query(
        `SELECT trading_account_id,balance_version::text,account_version::text,equity::text,quotes,
                observed_at,valid_until,sequence::text FROM evaluation_equity_witnesses
          WHERE challenge_phase_attempt_id=$1`,
        [seeded.attemptId],
      )
    ).rows[0];
    expect(row).toMatchObject({
      trading_account_id: seeded.tradingAccountId,
      equity: "112500.50000000",
      observed_at: OBSERVED_AT,
      valid_until: new Date(OBSERVED_AT.getTime() + 30_000),
      sequence: "1",
    });
    const quotes = row?.["quotes"] as readonly Record<string, unknown>[];
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({
      symbol: "EURUSD",
      providerId: "authoritative-feed",
    });
    const outbox = (
      await db.client.query(
        "SELECT aggregate_type,aggregate_id::text,payload,published_at FROM outbox_messages WHERE event_type=$1",
        [EVENT],
      )
    ).rows;
    expect(outbox).toEqual([
      {
        aggregate_type: "ChallengePhaseAttempt",
        aggregate_id: seeded.attemptId,
        payload: { attemptId: seeded.attemptId },
        published_at: null,
      },
    ]);
  });

  it("EF-WIT-2 a re-observation refreshes the witness but never adds a second unpublished trigger", async () => {
    const seeded = await seed();
    await witness.observe(input(seeded));
    const later = new Date(OBSERVED_AT.getTime() + 6_000);
    await witness.observe(
      input(seeded, {
        equity: "113000",
        observedAt: later,
        validUntil: new Date(later.getTime() + 30_000),
      }),
    );
    expect(await counts()).toEqual({ witnesses: "1", outbox: "1" });
    const refreshed = (
      await db.client.query(
        "SELECT equity::text,sequence::text,observed_at FROM evaluation_equity_witnesses WHERE challenge_phase_attempt_id=$1",
        [seeded.attemptId],
      )
    ).rows[0];
    expect(refreshed).toEqual({ equity: "113000.00000000", sequence: "2", observed_at: later });
    // Once the trigger is published, the next observation emits a fresh one.
    await db.client.query("UPDATE outbox_messages SET published_at=$2 WHERE event_type=$1", [
      EVENT,
      later,
    ]);
    const third = new Date(later.getTime() + 6_000);
    await witness.observe(
      input(seeded, { observedAt: third, validUntil: new Date(third.getTime() + 30_000) }),
    );
    expect(await counts()).toEqual({ witnesses: "1", outbox: "2" });
    // An observation older than the stored one is ignored (the witness only moves forward).
    expect(await witness.observe(input(seeded))).toBe("NOT_APPLICABLE");
  });

  it.each([
    ["a stale hot account version despite unchanged balance", {}, { accountVersion: "0" }],
    [
      "a different hot exposure set despite unchanged account version",
      {},
      { positionVersions: [{ id: randomUUID(), version: "0" }] },
    ],
    ["an unmapped account", { mapped: false }, {}],
    ["the closed-balance mode", { mode: "EOD_CLOSED_BALANCE" }, {}],
    [
      "a realized balance below the target",
      { balance: "111999.99999999" },
      { balance: "111999.99999999" },
    ],
    ["equity below the target", {}, { equity: "111999.99999999" }],
    ["a hot balance that differs from the durable balance", {}, { balance: "112000.00000001" }],
  ] as const)(
    "EF-WIT-3 writes no witness and no outbox row for %s",
    async (_name, seedOptions, overrides) => {
      const seeded = await seed(seedOptions);
      expect(await witness.observe(input(seeded, overrides))).toBe("NOT_APPLICABLE");
      expect(await counts()).toEqual({ witnesses: "0", outbox: "0" });
    },
  );
});
