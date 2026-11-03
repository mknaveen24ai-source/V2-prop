import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleChallengeSettledExecutionMetrics } from "../../challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { DrizzleChallengeRiskPersistence } from "../../risk/infrastructure/index.js";
import {
  PostgresPositionClosePersistence,
  type PositionCloseInput,
} from "./postgres-position-close-persistence.js";

// FI-02 / D-04 / D-61 (B): when a settlement leaves a challenge account flat at or below a
// drawdown floor, the terminal breach is claimed INSIDE the settlement transaction, so a
// qualifying (target-reaching) close can never commit without its breach (breach wins).

const USER_ID = "62000000-0000-4000-8000-000000000001";
const STARTED_AT = new Date("2026-08-30T10:00:00.000Z");
const OPENED_AT = new Date("2026-08-30T11:00:00.000Z");
const EXECUTED_AT = new Date("2026-08-30T12:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

interface Floors {
  readonly daily: string;
  readonly trailing: string;
}

interface Seeded {
  readonly accountId: string;
  readonly attemptId: string;
  readonly positionIds: readonly string[];
}

describe("FI-02 breach wins inside the settlement transaction (PostgreSQL)", () => {
  let testDatabase: IsolatedTestDatabase;
  let persistence: PostgresPositionClosePersistence;

  beforeAll(async () => {
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    persistence = new PostgresPositionClosePersistence(
      testDatabase.client,
      new DrizzleChallengeSettledExecutionMetrics(testDatabase.client, {
        brokerTradingDay: (instant) => instant.toISOString().slice(0, 10),
      }),
    );
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(testDatabase);
    await setDatabaseRiskClock(testDatabase, EXECUTED_AT);
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,162001,'fi02-flat@example.test','fi02-flat@example.test','ACTIVE',$2,$2)`,
      [USER_ID, STARTED_AT],
    );
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  /** Active One-Step style challenge: start 100000, EOD reference mode (no intraday ratchet). */
  async function seedChallenge(label: string, floors: Floors, positionCount = 1): Promise<Seeded> {
    const productId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const phaseId = randomUUID();
    const attemptId = randomUUID();
    const accountId = randomUUID();
    const snapshot = {
      dailyLossPercent: "2",
      maxDrawdownPercent: "4",
      dailyReferenceMode: "EOD_CLOSED_BALANCE",
      businessModel: "ONE_STEP_2026_10",
    };
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id,product_version,challenge_type,account_size,base_price,currency,status,created_at,updated_at)
       VALUES ($1,1,'ONE_STEP','100000','100','USD','ACTIVE',$2,$2)`,
      [productId, STARTED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId: USER_ID,
      challengeProductId: productId,
      productSnapshot: snapshot,
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: STARTED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,
          final_amount,currency,code_application_type,status,created_at,updated_at,completed_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'100','100','USD','NONE','COMPLETED',$7,$7,$7)`,
      [
        orderId,
        `PF-FI02-${label}`,
        checkoutId,
        USER_ID,
        productId,
        JSON.stringify(snapshot),
        STARTED_AT,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,
          current_phase_number,status,created_at,version)
       VALUES ($1,$2,$3,'ONE_STEP','100000',1,1,'ACTIVE',$4,1)`,
      [challengeId, USER_ID, orderId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phases
         (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES ($1,$2,1,$3::jsonb,'12','ACTIVE',$4)`,
      [phaseId, challengeId, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
          equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
          status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
       VALUES ($1,$2,$3,'CHALLENGE','USD','100000','100000','100000','0','0','0',
               'ACTIVE',$4::jsonb,1,$5,$5,$5,1)`,
      [accountId, USER_ID, `FI02-${label}`, JSON.stringify(snapshot), STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_phase_attempts
         (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,
          base_public_number,started_at,deadline_at,status,created_at,version)
       VALUES ($1,$2,1,$3,$4,162001,$5,NULL,'ACTIVE',$5,1)`,
      [attemptId, phaseId, accountId, `FI02-${label}`, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_profit_aggregates
         (challenge_phase_attempt_id,total_net_profit,highest_profitable_day,consistency_pct,updated_at,version)
       VALUES ($1,0,0,NULL,$2,0)`,
      [attemptId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_scalping_aggregates
         (challenge_phase_attempt_id,scalping_realized_net_profit,total_net_profit,scalping_pct,
          completion_hold,updated_at,version)
       VALUES ($1,0,0,NULL,false,$2,0)`,
      [attemptId, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO daily_risk_states
         (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
          daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES ($1,$2,'2026-08-30',100000,100000,100000,$3,'STARTING_BALANCE',$4,1)`,
      [randomUUID(), accountId, floors.daily, STARTED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO drawdown_states
         (trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,
          rule_percent,updated_at,version)
       VALUES ($1,'TRAILING_BALANCE',100000,NULL,$2,4,$3,0)`,
      [accountId, floors.trailing, STARTED_AT],
    );
    const positionIds: string[] = [];
    for (let index = 0; index < positionCount; index += 1) {
      const positionId = randomUUID();
      positionIds.push(positionId);
      await testDatabase.client.query(
        `INSERT INTO positions
           (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,
            stop_loss,take_profit,opened_at,status,version)
         VALUES ($1,$2,'EURUSD','BUY','1','1','1.1','1.09','1.12',$3,'OPEN',0)`,
        [positionId, accountId, OPENED_AT],
      );
      await testDatabase.client.query(
        `INSERT INTO trade_executions
           (id,trading_account_id,position_id,execution_type,symbol,side,volume,
            spread_markup_points,slippage_points,execution_price,commission,swap,
            executed_at,created_at,required_margin)
         VALUES ($1,$2,$3,'OPEN','EURUSD','BUY','1',0,0,'1.1','0',0,$4,$4,'1000')`,
        [randomUUID(), accountId, positionId, OPENED_AT],
      );
    }
    return { accountId, attemptId, positionIds };
  }

  function closeInput(
    seeded: Seeded,
    index: number,
    gross: string,
    reason: PositionCloseInput["reason"] = "TAKE_PROFIT",
  ): PositionCloseInput {
    const positionId = seeded.positionIds[index]!;
    return {
      accountId: seeded.accountId,
      positionId,
      clientCommandId: `fi02:${positionId}`,
      executionId: randomUUID(),
      volume: "1",
      grossRealizedPnl: gross,
      expectedPositionVersion: 0n,
      expectedOpenVolume: "1",
      rawProviderBid: "1.12",
      rawProviderAsk: "1.1202",
      effectiveBid: "1.12",
      effectiveAsk: "1.1202",
      spreadMarkupPoints: "0",
      slippagePoints: "0",
      baseExecutionPrice: "1.12",
      executionPrice: "1.12",
      closingCommission: "0",
      provider: "TEST",
      providerTimestamp: EXECUTED_AT,
      executedAt: EXECUTED_AT,
      reason,
    };
  }

  async function state(accountId: string) {
    const result = await testDatabase.client.query<Record<string, unknown>>(
      `SELECT t.status AS account_status, t.lock_reason, t.balance::text AS balance,
              t.version::text AS version,
              (SELECT COUNT(*)::int FROM risk_breaches WHERE trading_account_id=t.id) AS breaches,
              (SELECT COUNT(*)::int FROM outbox_messages o
                WHERE o.event_type='RiskBreachClaimed'
                  AND o.payload->>'tradingAccountId'=t.id::text) AS claim_outbox
         FROM trading_accounts t WHERE t.id=$1`,
      [accountId],
    );
    return result.rows[0]!;
  }

  async function breachRows(accountId: string) {
    return (
      await testDatabase.client.query<Record<string, unknown>>(
        `SELECT status, rule_type, threshold::text, reference_value::text,
                observed_balance::text, observed_equity::text, lifecycle_version::text,
                evidence->'triggeredRuleIds' AS rules, detected_at
           FROM risk_breaches WHERE trading_account_id=$1`,
        [accountId],
      )
    ).rows;
  }

  // Start 100000 + 12000 gross => the flat account settles at exactly 112000 (the 12% target).
  describe("same settlement: the close that reaches the target also reaches a floor", () => {
    it.each([
      [
        "daily floor == balance",
        { daily: "112000.00000000", trailing: "96000.00000000" },
        "RISK-CH-DL-005",
      ],
      [
        "daily floor 1e-8 above balance",
        { daily: "112000.00000001", trailing: "96000.00000000" },
        "RISK-CH-DL-005",
      ],
      [
        "trailing floor == balance",
        { daily: "98000.00000000", trailing: "112000.00000000" },
        "RISK-CH-MD-007",
      ],
      [
        "trailing floor 1e-8 above balance",
        { daily: "98000.00000000", trailing: "112000.00000001" },
        "RISK-CH-MD-007",
      ],
      [
        "both floors == balance",
        { daily: "112000.00000000", trailing: "112000.00000000" },
        "CHALLENGE_MULTIPLE_TERMINAL_RISK",
      ],
    ] as const)("%s -> breach claimed in the same transaction", async (label, floors, ruleType) => {
      const seeded = await seedChallenge(`TIE-${label.replace(/\W+/g, "-")}`, floors);
      const settled = await persistence.close(closeInput(seeded, 0, "12000"));
      expect(settled).toMatchObject({ balance: "112000.00000000", remainingVolume: "0.00000000" });
      expect(settled.terminalBreach).toMatchObject({ claimed: true });
      expect(await state(seeded.accountId)).toMatchObject({
        account_status: "BREACH_PROCESSING",
        lock_reason: "CHALLENGE_TERMINAL_RISK",
        balance: "112000.00000000",
        breaches: 1,
        claim_outbox: 1,
      });
      const [breach] = await breachRows(seeded.accountId);
      expect(breach).toMatchObject({
        status: "CLAIMED",
        rule_type: ruleType,
        observed_balance: "112000.00000000",
        observed_equity: "112000.00000000",
      });
      expect(settled.terminalBreach?.accountVersion).toBe(
        (await state(seeded.accountId))["version"],
      );
    });

    it.each([
      ["daily floor 1e-8 below balance", { daily: "111999.99999999", trailing: "96000.00000000" }],
      [
        "trailing floor 1e-8 below balance",
        { daily: "98000.00000000", trailing: "111999.99999999" },
      ],
      ["floors far below balance", { daily: "98000.00000000", trailing: "96000.00000000" }],
    ] as const)(
      "%s -> no breach, the account stays ACTIVE and can qualify",
      async (label, floors) => {
        const seeded = await seedChallenge(`SAFE-${label.replace(/\W+/g, "-")}`, floors);
        const settled = await persistence.close(closeInput(seeded, 0, "12000"));
        expect(settled.terminalBreach ?? null).toBeNull();
        expect(await state(seeded.accountId)).toMatchObject({
          account_status: "ACTIVE",
          breaches: 0,
          claim_outbox: 0,
        });
      },
    );

    it("a loss that lands flat below the daily floor is claimed too", async () => {
      const seeded = await seedChallenge("LOSS", {
        daily: "98000.00000000",
        trailing: "96000.00000000",
      });
      const settled = await persistence.close(closeInput(seeded, 0, "-2000", "STOP_LOSS"));
      expect(settled.terminalBreach).toMatchObject({ claimed: true });
      expect((await breachRows(seeded.accountId))[0]).toMatchObject({
        rule_type: "RISK-CH-DL-005",
        observed_balance: "98000.00000000",
      });
    });
  });

  describe("not flat: left to the live tick path", () => {
    it("closing one of two positions never claims, even at or below a floor", async () => {
      const seeded = await seedChallenge(
        "NOT-FLAT",
        { daily: "112000.00000000", trailing: "96000.00000000" },
        2,
      );
      const settled = await persistence.close(closeInput(seeded, 0, "12000"));
      expect(settled.terminalBreach ?? null).toBeNull();
      expect(await state(seeded.accountId)).toMatchObject({
        account_status: "ACTIVE",
        breaches: 0,
      });
    });

    it("a partial close never claims", async () => {
      const seeded = await seedChallenge("PARTIAL", {
        daily: "112000.00000000",
        trailing: "96000.00000000",
      });
      const settled = await persistence.close({
        ...closeInput(seeded, 0, "12000", "MANUAL"),
        volume: "0.4",
      });
      expect(settled.remainingVolume).toBe("0.60000000");
      expect(settled.terminalBreach ?? null).toBeNull();
      expect((await state(seeded.accountId))["account_status"]).toBe("ACTIVE");
    });
  });

  describe("same batch: the order of the closes cannot change the outcome", () => {
    it.each([
      ["first position then second", [0, 1]],
      ["second position then first", [1, 0]],
    ] as const)(
      "two closes %s -> exactly one breach claimed by the flattening close",
      async (_label, order) => {
        const seeded = await seedChallenge(
          `BATCH-${order.join("")}`,
          { daily: "112000.00000000", trailing: "96000.00000000" },
          2,
        );
        const first = await persistence.close(closeInput(seeded, order[0], "6000"));
        expect(first.terminalBreach ?? null).toBeNull();
        expect((await state(seeded.accountId))["account_status"]).toBe("ACTIVE");
        const second = await persistence.close(closeInput(seeded, order[1], "6000"));
        expect(second.terminalBreach).toMatchObject({ claimed: true });
        expect(await state(seeded.accountId)).toMatchObject({
          account_status: "BREACH_PROCESSING",
          balance: "112000.00000000",
          breaches: 1,
          claim_outbox: 1,
        });
      },
    );
  });

  describe("idempotent with the existing post-commit claim and replay", () => {
    it("a replayed close and a later Engine claim at the same version never duplicate the breach", async () => {
      const seeded = await seedChallenge("IDEMPOTENT", {
        daily: "112000.00000000",
        trailing: "96000.00000000",
      });
      const input = closeInput(seeded, 0, "12000");
      const settled = await persistence.close(input);
      const replayed = await persistence.close({ ...input, executionId: randomUUID() });
      expect(replayed).toMatchObject({ replayed: true, executionId: settled.executionId });
      expect(replayed.terminalBreach).toEqual(settled.terminalBreach);

      // The Engine's own post-commit evaluation claims with the hot-state version it holds after the
      // settlement (the version the in-transaction claim used) or the version after the claim.
      const original = (await breachRows(seeded.accountId))[0]!;
      const lifecycleVersion = BigInt(String(original["lifecycle_version"]));
      const risk = new DrizzleChallengeRiskPersistence(testDatabase.client);
      for (const version of [lifecycleVersion, lifecycleVersion + 1n]) {
        const again = await risk.claim({
          riskBreachId: randomUUID(),
          tradingAccountId: seeded.accountId,
          lifecycleVersion: version,
          evaluation: { type: "DAILY_LOSS", triggeredRuleIds: ["RISK-CH-DL-005"] },
          evidence: {
            triggeredRuleIds: ["RISK-CH-DL-005"],
            ruleSnapshotVersion: 1,
            brokerTradingDay: "2026-08-30",
            observedBalance: "112000.00000000",
            observedEquity: "112000.00000000",
            daily: { dailyReference: "100000.00000000", dailyFloor: "112000.00000000" },
          },
          detectedAt: new Date(EXECUTED_AT.getTime() + 1_000),
        });
        expect(again.claimed).toBe(false);
        expect(again.breach.riskBreachId).toBe(settled.terminalBreach?.riskBreachId);
      }
      expect(await state(seeded.accountId)).toMatchObject({ breaches: 1, claim_outbox: 1 });
    });
  });

  describe("a refused claim never poisons the settlement", () => {
    it("settles normally and leaves the breach to the post-commit path when the lifecycle is not claimable", async () => {
      const seeded = await seedChallenge("NOT-CLAIMABLE", {
        daily: "112000.00000000",
        trailing: "96000.00000000",
      });
      // The lifecycle relationship exists but the phase is not ACTIVE: the shared claim refuses.
      await testDatabase.client.query(
        "UPDATE challenge_phases SET status='PENDING_ADMIN_REVIEW' WHERE id=(SELECT challenge_phase_id FROM challenge_phase_attempts WHERE id=$1)",
        [seeded.attemptId],
      );
      const settled = await persistence.close(closeInput(seeded, 0, "12000"));
      expect(settled).toMatchObject({ balance: "112000.00000000", replayed: false });
      expect(settled.terminalBreach ?? null).toBeNull();
      expect(await state(seeded.accountId)).toMatchObject({
        account_status: "ACTIVE",
        balance: "112000.00000000",
        breaches: 0,
      });
    });
  });

  it("does not claim for terminal liquidation closes (the claim already exists)", async () => {
    const seeded = await seedChallenge("LIQUIDATION", {
      daily: "112000.00000000",
      trailing: "96000.00000000",
    });
    await testDatabase.client.query(
      `UPDATE trading_accounts SET status='BREACH_PROCESSING', lock_reason='CHALLENGE_TERMINAL_RISK',
              version=version+1 WHERE id=$1`,
      [seeded.accountId],
    );
    const settled = await persistence.close(closeInput(seeded, 0, "12000", "BREACH_LIQUIDATION"));
    expect(settled.terminalBreach ?? null).toBeNull();
    expect((await state(seeded.accountId))["breaches"]).toBe(0);
  });

  // PV-ROLLING-MODEL-002 Phase 4 (U4): the flat-floor claim also terminates a mapped lifecycle.
  describe("RB lifecycle termination on the flat-floor claim", () => {
    const FLOORS = { daily: "112000.00000000", trailing: "96000.00000000" } as const;
    const LIFECYCLE_TABLES = [
      "account_lifecycles",
      "account_lifecycle_accounts",
      "account_lifecycle_holds",
      "account_activity_events",
      "account_liquidation_intents",
    ] as const;

    async function lifecycleCounts(): Promise<Record<string, string>> {
      const counts: Record<string, string> = {};
      for (const table of LIFECYCLE_TABLES) {
        const result = await testDatabase.client.query<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM ${table}`,
          [],
        );
        counts[table] = result.rows[0]?.count ?? "?";
      }
      const outbox = await testDatabase.client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM outbox_messages
          WHERE event_type IN ('AccountPermanentlyClosed','AccountLiquidationRequired')`,
        [],
      );
      counts["lifecycle_outbox"] = outbox.rows[0]?.count ?? "?";
      return counts;
    }

    async function mapOpenLifecycle(seeded: Seeded): Promise<string> {
      const lifecycleId = randomUUID();
      const challenge = await testDatabase.client.query<{ challenge_id: string }>(
        `SELECT p.challenge_id FROM challenge_phases p
           JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
          WHERE a.trading_account_id = $1`,
        [seeded.accountId],
      );
      await testDatabase.client.query(
        `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
         VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)`,
        [lifecycleId, challenge.rows[0]?.challenge_id],
      );
      await testDatabase.client.query(
        `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
         VALUES ($1, $2, 1)`,
        [seeded.accountId, lifecycleId],
      );
      await testDatabase.client.query(
        `UPDATE account_lifecycles
            SET state = 'OPEN', activated_at = $2::timestamptz,
                inactivity_deadline_at = $2::timestamptz + interval '240 hours',
                version = version + 1
          WHERE id = $1`,
        [lifecycleId, STARTED_AT],
      );
      return lifecycleId;
    }

    async function lifecycle(lifecycleId: string) {
      return (
        await testDatabase.client.query<{
          state: string;
          terminal_reasons: string[] | null;
          intents: number;
        }>(
          `SELECT state, terminal_reasons,
                  (SELECT COUNT(*)::int FROM account_liquidation_intents
                    WHERE lifecycle_id = l.id AND cause = 'ACCOUNT_TERMINATION') AS intents
             FROM account_lifecycles l WHERE id = $1`,
          [lifecycleId],
        )
      ).rows[0]!;
    }

    it("RB-INERT-FLAT: an unmapped flat-floor claim writes no lifecycle rows", async () => {
      const seeded = await seedChallenge("RB-INERT", FLOORS);
      const settled = await persistence.close(closeInput(seeded, 0, "12000"));
      expect(settled.terminalBreach).toMatchObject({ claimed: true });
      expect(await lifecycleCounts()).toEqual({
        account_lifecycles: "0",
        account_lifecycle_accounts: "0",
        account_lifecycle_holds: "0",
        account_activity_events: "0",
        account_liquidation_intents: "0",
        lifecycle_outbox: "0",
      });
    });

    it("RB-FLAT: the flat-floor claim terminates a mapped lifecycle with one intent; a replayed close adds nothing", async () => {
      const seeded = await seedChallenge("RB-FLAT", FLOORS);
      const lifecycleId = await mapOpenLifecycle(seeded);
      const input = closeInput(seeded, 0, "12000");
      const settled = await persistence.close(input);
      expect(settled.terminalBreach).toMatchObject({ claimed: true });
      expect(await state(seeded.accountId)).toMatchObject({
        account_status: "BREACH_PROCESSING",
        breaches: 1,
        claim_outbox: 1,
      });
      expect(await lifecycle(lifecycleId)).toEqual({
        state: "PERMANENTLY_CLOSED",
        terminal_reasons: ["RISK_BREACH"],
        intents: 1,
      });
      const before = await lifecycleCounts();
      const replayed = await persistence.close({ ...input, executionId: randomUUID() });
      expect(replayed).toMatchObject({ replayed: true, executionId: settled.executionId });
      expect(await lifecycleCounts()).toEqual(before);
      expect(await lifecycle(lifecycleId)).toMatchObject({ intents: 1 });
    });

    it("RB-FLAT-FAILSOFT: a failing lifecycle write never poisons the settlement or the claim", async () => {
      const seeded = await seedChallenge("RB-FLAT-FAILSOFT", FLOORS);
      const lifecycleId = await mapOpenLifecycle(seeded);
      await testDatabase.client.query(
        `CREATE FUNCTION rb_test_refuse_intent() RETURNS trigger LANGUAGE plpgsql AS
         $$ BEGIN RAISE EXCEPTION 'RB_TEST_INTENT_REFUSED'; END $$`,
        [],
      );
      await testDatabase.client.query(
        `CREATE TRIGGER rb_test_refuse_intent BEFORE INSERT ON account_liquidation_intents
           FOR EACH ROW EXECUTE FUNCTION rb_test_refuse_intent()`,
        [],
      );
      try {
        const settled = await persistence.close(closeInput(seeded, 0, "12000"));
        expect(settled).toMatchObject({ balance: "112000.00000000", replayed: false });
        expect(settled.terminalBreach).toMatchObject({ claimed: true });
        expect(await state(seeded.accountId)).toMatchObject({
          account_status: "BREACH_PROCESSING",
          breaches: 1,
        });
        expect(await lifecycle(lifecycleId)).toEqual({
          state: "OPEN",
          terminal_reasons: null,
          intents: 0,
        });
      } finally {
        await testDatabase.client.query(
          "DROP TRIGGER rb_test_refuse_intent ON account_liquidation_intents",
          [],
        );
        await testDatabase.client.query("DROP FUNCTION rb_test_refuse_intent()", []);
      }
    });
  });
});
