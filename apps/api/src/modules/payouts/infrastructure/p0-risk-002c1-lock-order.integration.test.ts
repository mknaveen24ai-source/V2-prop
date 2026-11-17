import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import { setDatabaseRiskClock } from "@propfirm/database/test-utils";
import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { activateFundedShellForTest } from "../../funded/infrastructure/funded-activation-fixture.js";
import { LegacyFundedInactivityClaimFixture } from "./legacy-inactivity-claim-fixture.js";
import { mapFundedAccountToLifecycle } from "./payout-rolling-test-fixtures.js";
import { seedKycEvidence } from "../../compliance/infrastructure/kyc-evidence-fixture.js";

/** P-02: a 64-hex transaction reference (TRC20) derived from a seed. */
const txRef = (seed: string) => createHash("sha256").update(seed).digest("hex");
const USER_ID = "55000000-0000-4000-8000-000000000001";
const ADMIN_ID = "55000000-0000-4000-8000-000000000002";
const APPROVER_ID = "55000000-0000-4000-8000-000000000003";
const PAYER_ID = "55000000-0000-4000-8000-000000000004";
/** P-01 / D-23: review, approval and payment are performed by different admin accounts. */
function dutyAdmin(action: string): string {
  if (action === "APPROVE") return APPROVER_ID;
  if (action === "MARK_PROCESSING" || action === "PAID") return PAYER_ID;
  return ADMIN_ID;
}
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("P0-RISK-002C1 legacy blocker evidence and canonical lock-order regressions", () => {
  let database: IsolatedTestDatabase;
  let fundedAccountId: string;
  let tradingAccountId: string;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,550001,'payout@example.test','payout@example.test','ACTIVE',$2,$2)`,
      [USER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'payout-admin@example.test','payout-admin@example.test','Payout Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2),
              ($3,'payout-approver@example.test','payout-approver@example.test','Payout Approver',
               'SUPER_ADMIN','ACTIVE',$2,$2),
              ($4,'payout-payer@example.test','payout-payer@example.test','Payout Payer',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, ACTIVATED_AT, APPROVER_ID, PAYER_ID],
    );
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5501,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' AND status='ACTIVE' ORDER BY id LIMIT 1",
      [],
    );
    const productId = product.rows[0]?.id;
    if (productId === undefined) throw new Error("Current weekly 10K product missing");
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,5000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, ACTIVATED_AT],
    );
    const kycCaseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [kycCaseId, USER_ID, challengeId, ACTIVATED_AT],
    );
    // F-03: an approved case carries the identity evidence (allowed country, adult DOB) the gates read.
    await seedKycEvidence(database.client, { kycCaseId, submittedAt: ACTIVATED_AT });
    const shell = await new DrizzleUniversalFundedService(
      database.client,
    ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
    fundedAccountId = shell.fundedAccountId;
    ({ tradingAccountId } = await activateFundedShellForTest(
      database.client,
      fundedAccountId,
      ACTIVATED_AT,
    ));
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  it("reproduces settlement trading-first versus payout authority funded-first deadlock", async () => {
    const settlement = await database.client.pool.connect();
    const payout = await database.client.pool.connect();
    const probe = await database.client.pool.connect();
    try {
      await settlement.query("BEGIN");
      await payout.query("BEGIN");
      await settlement.query("SET LOCAL statement_timeout = '8s'");
      await payout.query("SET LOCAL statement_timeout = '8s'");
      const payoutPid = (await payout.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
        .rows[0]?.pid;
      if (payoutPid === undefined) throw new Error("Payout backend PID missing");
      // Account lock taken at the beginning of PostgresPositionClosePersistence.close().
      await settlement.query(
        "SELECT status,purpose,balance FROM trading_accounts WHERE id=$1 FOR UPDATE",
        [tradingAccountId],
      );
      // Preserved PRE-FIX joined authority query. No planner forcing.
      const payoutAttempt = payout
        .query(
          `SELECT funded.id AS funded_account_id,funded.user_id,funded.mode,
                funded.status AS funded_status,funded.activated_at,
                instance.trading_account_id,trading.status AS trading_status,
                trading.starting_balance::text,trading.balance::text,funded.original_funded_size::text
           FROM funded_accounts funded
           JOIN funded_account_instances instance ON instance.funded_account_id=funded.id AND instance.status='ACTIVE'
           JOIN trading_accounts trading ON trading.id=instance.trading_account_id
          WHERE funded.id=$1 FOR UPDATE OF funded,trading`,
          [fundedAccountId],
        )
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      // Observe the actual lock wait, rather than assuming a timer establishes it.
      const deadline = Date.now() + 3_000;
      let blocked = false;
      while (Date.now() < deadline) {
        const locks = await probe.query<{ blocked: boolean }>(
          "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked",
          [payoutPid],
        );
        if (locks.rows[0]?.blocked === true) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      // Confirm payout already owns funded while waiting for trading.
      await probe.query("BEGIN");
      await expect(
        probe.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE NOWAIT", [
          fundedAccountId,
        ]),
      ).rejects.toMatchObject({ code: "55P03" });
      await probe.query("ROLLBACK");
      // A full-close write of the funded row after the trading-account lock (account -> funded).
      // Phase 10 removed the 30 day inactivity columns from this write; the lock order it
      // reproduces is the same one the pre-fix payout authority query inverted.
      const settlementAttempt = settlement
        .query(
          `UPDATE funded_accounts funded
            SET updated_at=$2,version=version+1
           FROM funded_account_instances instance
          WHERE instance.funded_account_id=funded.id AND instance.trading_account_id=$1
            AND instance.status='ACTIVE' AND funded.mode='UNIVERSAL' AND funded.status='ACTIVE'`,
          [tradingAccountId, ACTIVATED_AT],
        )
        .then(
          () => ({ ok: true as const }),
          (error: unknown) => ({ ok: false as const, error }),
        );
      // PostgreSQL aborts either victim and releases its locks; JS completion order can vary.
      const results = await Promise.all([payoutAttempt, settlementAttempt]);
      const failed = results.filter((result) => result.ok === false);
      const succeeded = results.filter((result) => result.ok === true);
      expect(failed).toHaveLength(1);
      expect(succeeded).toHaveLength(1);
      expect(failed[0]).toMatchObject({ ok: false, error: { code: "40P01" } });
    } finally {
      try {
        const rollbacks = await Promise.allSettled([
          settlement.query("ROLLBACK"),
          payout.query("ROLLBACK"),
          probe.query("ROLLBACK"),
        ]);
        for (const rollback of rollbacks) {
          expect(rollback).toMatchObject({ status: "fulfilled" });
        }
      } finally {
        settlement.release();
        payout.release();
        probe.release();
      }
    }
    const state = await database.client.query(
      "SELECT balance::text,version::text,balance_version::text FROM trading_accounts WHERE id=$1",
      [tradingAccountId],
    );
    expect(state.rows[0]).toEqual({ balance: "5000.00000000", version: "0", balance_version: "0" });
    const fundedState = await database.client.query(
      "SELECT last_closed_trade_at,version::text FROM funded_accounts WHERE id=$1",
      [fundedAccountId],
    );
    expect(fundedState.rows[0]).toEqual({ last_closed_trade_at: null, version: "1" });
    const journal = await database.client.query(
      "SELECT source_type,balance_version::text,after_balance::text FROM balance_mutations WHERE trading_account_id=$1",
      [tradingAccountId],
    );
    expect(journal.rows).toEqual([
      { source_type: "INITIAL_ACCOUNT", balance_version: "0", after_balance: "5000.00000000" },
    ]);
  }, 15_000);
  describe("canonical protocol using actual business methods", () => {
    /**
     * The pinned risk instant. Rolling coverage is granted under the real database clock (the
     * billing period guard requires it), so each seed re-pins this to "now" after the grant and
     * the paid week is active for it.
     */
    let NOW = new Date();
    let payouts: DrizzleUniversalPayoutService;
    let originalFundedId: string;
    let closeModule: {
      PostgresPositionClosePersistence: new (
        client: DatabaseClient,
        metrics: unknown,
      ) => {
        close(input: Record<string, unknown>): Promise<{ balance: string; replayed: boolean }>;
      };
    };
    let metricsModule: {
      DrizzleChallengeSettledExecutionMetrics: new (
        client: DatabaseClient,
        clock: { brokerTradingDay(at: Date): string },
      ) => unknown;
    };
    let breachModule: {
      DrizzleFundedStaticRiskPersistence: new (client: DatabaseClient) => {
        finalize(input: Record<string, unknown>): Promise<{ status: string }>;
      };
    };
    let boundaryModule: {
      PostgresUtcRiskBoundary: new (client: DatabaseClient) => {
        recoverAccount(id: string): Promise<void>;
      };
    };

    beforeAll(async () => {
      originalFundedId = fundedAccountId;
      process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
        Array.from({ length: 32 }, (_, index) => index + 101),
      ).toString("base64");
      // Compose built applications without adding a production cross-application dependency.
      const built = (path: string) => new URL(`../../../../../${path}`, import.meta.url).href;
      closeModule = (await import(
        built("engine/dist/modules/orders/infrastructure/postgres-position-close-persistence.js")
      )) as typeof closeModule;
      metricsModule = (await import(
        built(
          "engine/dist/modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.js",
        )
      )) as typeof metricsModule;
      breachModule = (await import(
        built("engine/dist/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.js")
      )) as typeof breachModule;
      boundaryModule = (await import(
        built("engine/dist/modules/risk/infrastructure/postgres-utc-risk-boundary.js")
      )) as typeof boundaryModule;
    });

    afterAll(() => {
      delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    });

    /**
     * A funded account on the rolling shape (an open FUNDED lifecycle with one paid week) by
     * default; `mapped=false` is the pre-cutover shape (activated, no lifecycle) used only to
     * prove the Engine still finishes a claim created before the cutover.
     */
    async function seedFundedFixture(dailyRule = false, mapped = true) {
      await database.client.query(
        "CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT clock_timestamp() $$",
        [],
      );
      const checkoutId = randomUUID(),
        orderId = randomUUID(),
        challengeId = randomUUID();
      await database.client.query(
        `INSERT INTO challenge_checkouts
          (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
           unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
           total_discount_amount,total_final_amount,currency,code_application_type,status,
           idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
          SELECT $1,$2,user_id,challenge_product_id,product_snapshot,quantity,
                 unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
                 total_discount_amount,total_final_amount,currency,code_application_type,
                 status,$3,request_fingerprint,
                 created_at,updated_at,completed_at,version
            FROM challenge_checkouts WHERE id=(SELECT checkout_id FROM challenge_orders
              WHERE id=(SELECT challenge_order_id FROM challenges WHERE id=(SELECT source_challenge_id FROM funded_accounts WHERE id=$4)))`,
        [checkoutId, randomUUID(), randomUUID(), originalFundedId],
      );
      await database.client.query(
        `INSERT INTO challenge_orders
          (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
           base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
         SELECT $1,$2,$3,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,
                currency,code_application_type,status,created_at,updated_at,completed_at,0
           FROM challenge_orders WHERE id=(SELECT challenge_order_id FROM challenges WHERE id=(SELECT source_challenge_id FROM funded_accounts WHERE id=$4))`,
        [orderId, randomUUID(), checkoutId, originalFundedId],
      );
      await database.client.query(
        `INSERT INTO challenges
          (id,user_id,challenge_order_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
         VALUES ($1,$2,$3,'ONE_STEP',5000,1,1,'PASSED',$4,$4,1)`,
        [challengeId, USER_ID, orderId, ACTIVATED_AT],
      );
      const kycCaseId = randomUUID();
      await database.client.query(
        `INSERT INTO kyc_cases (id,user_id,trigger_type,source_challenge_id,status,created_at,reviewed_at,version)
         VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,1)`,
        [kycCaseId, USER_ID, challengeId, ACTIVATED_AT],
      );
      await seedKycEvidence(database.client, { kycCaseId, submittedAt: ACTIVATED_AT });
      if (dailyRule)
        await database.client.query(
          `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
        VALUES($1,$2,1,'{"businessModel":"ONE_STEP_2026_10","dailyLossPercent":"2.00000000","overallLossPercent":"4.00000000"}',12,'PASSED',$3)`,
          [randomUUID(), challengeId, ACTIVATED_AT],
        );
      // Retain old fixtures while freeing the user's active-account capacity for this fixture.
      await database.client.query("UPDATE funded_accounts SET status='FAILED' WHERE user_id=$1", [
        USER_ID,
      ]);
      const shell = await new DrizzleUniversalFundedService(
        database.client,
      ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
      fundedAccountId = shell.fundedAccountId;
      ({ tradingAccountId } = await activateFundedShellForTest(
        database.client,
        fundedAccountId,
        ACTIVATED_AT,
      ));
      await seedVerifiedCalendarFixture(database);
      if (mapped)
        await mapFundedAccountToLifecycle(database, {
          userId: USER_ID,
          adminId: ADMIN_ID,
          checkoutId,
          fundedAccountId,
          tradingAccountId,
          size: "10000",
        });
      await queryBalanceFixture(
        database,
        tradingAccountId,
        "UPDATE trading_accounts SET balance=5300,equity_snapshot=5300 WHERE id=$1",
        [tradingAccountId],
      );
      NOW = new Date();
      await setDatabaseRiskClock(database, NOW);
      payouts = new DrizzleUniversalPayoutService(database.client);
    }

    /** Pre-cutover evidence: the legacy deadline pair is planted through the isolated-database seam. */
    async function plantLegacyInactivityDeadline(at: Date) {
      await withTransaction(database.client.pool, async (transaction) => {
        await transaction.query(
          "SELECT set_config('propfirm.legacy_history_fixture','on',true)",
          [],
        );
        await transaction.query(
          "UPDATE funded_accounts SET inactivity_deadline_at=$2 WHERE id=$1",
          [fundedAccountId, at],
        );
      });
    }
    beforeEach(async () => {
      await seedFundedFixture();
    });

    function barrier() {
      let release!: () => void;
      const opened = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { opened, release };
    }

    // Only intercept scheduling; all SQL executes on real independent pooled connections.
    function observedClient(
      after: (sql: string, rows: readonly QueryResultRow[], pid: number) => Promise<void>,
    ): DatabaseClient {
      const pool = new Proxy(database.client.pool, {
        get(target, property) {
          if (property !== "connect") return Reflect.get(target, property) as unknown;
          return async () => {
            const client = await target.connect();
            const pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid"))
              .rows[0]?.pid;
            if (pid === undefined) throw new Error("Missing backend PID");
            return new Proxy(client, {
              get(connection, key) {
                if (key !== "query") return Reflect.get(connection, key) as unknown;
                return async (sql: string, parameters: readonly unknown[] = []) => {
                  const result = await connection.query<QueryResultRow>(sql, [...parameters]);
                  if (sql === "BEGIN") await connection.query("SET LOCAL statement_timeout='8s'");
                  await after(sql, result.rows, pid);
                  return result;
                };
              },
            });
          };
        },
      });
      return { ...database.client, pool };
    }

    async function waitBlocked() {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const result = await database.client.query<{ blocked: boolean } & QueryResultRow>(
          `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
            AND pid<>pg_backend_pid() AND cardinality(pg_blocking_pids(pid))>0) AS blocked`,
          [],
        );
        if (result.rows[0]?.blocked === true) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw new Error("Expected PostgreSQL lock wait was not observed");
    }

    /** The first five rolling payouts request all eligible profit: 300 at the 5300 seed balance. */
    function request(service = payouts, key = randomUUID(), requestedAmount = "300.00000000") {
      return service.request({
        userId: USER_ID,
        fundedAccountId,
        requestedAmount,
        destination: {
          asset: "USDT",
          network: "TRON_TRC20",
          wallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
          confirmWallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
        },
        idempotencyKey: key,
        passwordReentryVerified: true,
        requestedAt: NOW,
      });
    }

    function closes(client = database.client) {
      return new closeModule.PostgresPositionClosePersistence(
        client,
        new metricsModule.DrizzleChallengeSettledExecutionMetrics(client, {
          brokerTradingDay: (at) => at.toISOString().slice(0, 10),
        }),
      );
    }

    async function position() {
      await seedVerifiedCalendarFixture(database);
      const positionId = randomUUID();
      await database.client.query(
        `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
        VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
        [positionId, tradingAccountId, ACTIVATED_AT],
      );
      await database.client.query(
        `INSERT INTO trade_executions
        (id,trading_account_id,position_id,execution_type,symbol,side,volume,spread_markup_points,slippage_points,execution_price,commission,swap,executed_at,created_at,required_margin)
        VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,0,0,1.1,0,0,$4,$4,1000)`,
        [randomUUID(), tradingAccountId, positionId, ACTIVATED_AT],
      );
      return {
        accountId: tradingAccountId,
        positionId,
        clientCommandId: `lock-close:${positionId}`,
        executionId: randomUUID(),
        volume: "1",
        grossRealizedPnl: "50",
        expectedPositionVersion: 0n,
        expectedOpenVolume: "1",
        rawProviderBid: "1.1",
        rawProviderAsk: "1.1001",
        effectiveBid: "1.1",
        effectiveAsk: "1.1001",
        spreadMarkupPoints: "0",
        slippagePoints: "0",
        baseExecutionPrice: "1.1",
        executionPrice: "1.1",
        closingCommission: "0",
        provider: "TEST",
        providerTimestamp: NOW,
        executedAt: NOW,
      };
    }

    async function state() {
      return (
        await database.client.query(
          `SELECT trading.balance::text,trading.status AS trading_status,funded.status AS funded_status,
        instance.status AS instance_status,funded.inactivity_deadline_at,
        (SELECT COUNT(*)::int FROM payout_requests WHERE funded_account_id=funded.id) AS payouts,
        (SELECT COUNT(*)::int FROM ledger_transactions WHERE source_id IN (SELECT id FROM payout_requests WHERE funded_account_id=funded.id)) AS ledgers,
        (SELECT COUNT(*)::int FROM outbox_messages WHERE aggregate_id=funded.id AND event_type='UniversalFundedInactivityClaimed') AS failures
        FROM trading_accounts trading JOIN funded_account_instances instance ON instance.trading_account_id=trading.id
        JOIN funded_accounts funded ON funded.id=instance.funded_account_id WHERE trading.id=$1`,
          [tradingAccountId],
        )
      ).rows[0];
    }

    it("settlement completes while actual payout request waits for trading authority", async () => {
      const input = await position(),
        locked = barrier(),
        resume = barrier();
      const client = observedClient(async (sql) => {
        if (sql.includes("SELECT status,purpose,balance") && sql.includes("FOR UPDATE")) {
          locked.release();
          await resume.opened;
        }
      });
      const close = closes(client).close(input);
      await locked.opened;
      // The request waits for the account lock, then sees the settled 350 profit in full.
      const payout = request(payouts, randomUUID(), "350.00000000");
      try {
        await waitBlocked();
      } finally {
        resume.release();
      }
      expect(await close).toMatchObject({ balance: "5350.00000000", replayed: false });
      expect(await payout).toMatchObject({
        status: "REQUESTED",
        eligibleGrossAmount: "350.00000000",
      });
      expect(await state()).toMatchObject({
        balance: "5350.00000000",
        trading_status: "LOCKED",
        funded_status: "PAYOUT_LOCKED",
        payouts: 1,
        failures: 0,
      });
    }, 15000);

    it("a pre-cutover inactivity claim skips an in-flight settlement and leaves the legacy deadline untouched", async () => {
      await seedFundedFixture(false, false);
      await plantLegacyInactivityDeadline(NOW);
      const input = await position(),
        locked = barrier(),
        resume = barrier();
      const client = observedClient(async (sql) => {
        if (sql.includes("SELECT status,purpose,balance") && sql.includes("FOR UPDATE")) {
          locked.release();
          await resume.opened;
        }
      });
      const close = closes(client).close(input);
      await locked.opened;
      try {
        expect(await new LegacyFundedInactivityClaimFixture(database.client).runOnce(NOW)).toBe(0);
      } finally {
        resume.release();
      }
      await close;
      // Phase 10: settlement no longer extends the legacy deadline, so the expired pre-cutover
      // account is claimable once the settlement has released its locks.
      expect(await state()).toMatchObject({
        balance: "5350.00000000",
        funded_status: "ACTIVE",
        trading_status: "ACTIVE",
        failures: 0,
        inactivity_deadline_at: NOW,
      });
      expect(await new LegacyFundedInactivityClaimFixture(database.client).runOnce(NOW)).toBe(1);
      expect(await state()).toMatchObject({ trading_status: "BREACH_PROCESSING", failures: 1 });
    }, 15000);

    it("concurrent pre-cutover claims durably claim an expired account exactly once", async () => {
      await seedFundedFixture(false, false);
      await plantLegacyInactivityDeadline(NOW);
      const claimers = [
        new LegacyFundedInactivityClaimFixture(database.client),
        new LegacyFundedInactivityClaimFixture(database.client),
      ];
      const results = await Promise.all(claimers.map((claimer) => claimer.runOnce(NOW)));
      expect(results.reduce((a, b) => a + b, 0)).toBe(1);
      expect(await claimers[0]?.runOnce(NOW)).toBe(0);
      expect(await state()).toMatchObject({
        balance: "5300.00000000",
        trading_status: "BREACH_PROCESSING",
        funded_status: "ACTIVE",
        instance_status: "ACTIVE",
        failures: 1,
      });
    }, 15000);

    it("a lifecycle-mapped account is never claimed by the pre-cutover creator", async () => {
      // The fixture keeps the old creator's mapping guard; mapped accounts have lifecycle authority.
      await plantLegacyInactivityDeadline(NOW);
      expect(await new LegacyFundedInactivityClaimFixture(database.client).runOnce(NOW)).toBe(0);
      expect(await state()).toMatchObject({ trading_status: "ACTIVE", failures: 0 });
    }, 15000);

    it("concurrent identical requests create one payout and one request event", async () => {
      const key = randomUUID();
      const results = await Promise.all([request(payouts, key), request(payouts, key)]);
      expect(results[0]?.id).toBe(results[1]?.id);
      expect(await state()).toMatchObject({ payouts: 1, balance: "5300.00000000" });
      const events = await database.client.query(
        "SELECT id FROM payout_status_events WHERE payout_id=$1",
        [results[0]?.id],
      );
      expect(events.rows).toHaveLength(1);
    }, 15000);

    it.each(["CANCEL", "REJECT", "PAID"] as const)(
      "settlement replay versus payout %s preserves exact financial effects",
      async (action) => {
        const input = await position();
        await closes().close(input);
        // 350 profit after the settled close: the request takes all of it.
        let payout = await request(payouts, randomUUID(), "350.00000000");
        for (const step of action === "CANCEL"
          ? []
          : action === "REJECT"
            ? (["START_REVIEW"] as const)
            : (["START_REVIEW", "APPROVE", "MARK_PROCESSING"] as const)) {
          payout = await payouts.transition({
            payoutId: payout.id,
            expectedVersion: BigInt(payout.version),
            adminId: dutyAdmin(step),
            action: step,
            reason: "Lock regression",
            at: NOW,
          });
        }
        const locked = barrier(),
          resume = barrier();
        const client = observedClient(async (sql) => {
          if (sql.includes("SELECT status,purpose,balance") && sql.includes("FOR UPDATE")) {
            locked.release();
            await resume.opened;
          }
        });
        const close = closes(client).close(input);
        await locked.opened;
        const paidInput = {
          payoutId: payout.id,
          expectedVersion: BigInt(payout.version),
          adminId: PAYER_ID,
          provider: "MANUAL_FIRM_WALLET",
          providerReference: txRef(`ref:${payout.id}`),
          providerIdempotencyKey: `provider:${payout.id}`,
          assetQuantity: payout.traderNetAmount ?? "",
          at: NOW,
        };
        const transition =
          action === "PAID"
            ? payouts.markPaid(paidInput)
            : payouts.transition({
                payoutId: payout.id,
                expectedVersion: BigInt(payout.version),
                adminId: dutyAdmin(action),
                action,
                reason: "Lock regression",
                at: NOW,
              });
        try {
          await waitBlocked();
        } finally {
          resume.release();
        }
        expect(await close).toMatchObject({ replayed: true, balance: "5350.00000000" });
        expect((await transition).status).toBe(
          action === "PAID" ? "PAID" : action === "CANCEL" ? "CANCELLED" : "REJECTED",
        );
        if (action === "PAID") expect((await payouts.markPaid(paidInput)).status).toBe("PAID");
        // Rolling: a settled payout keeps the account held until the admin Proceed.
        expect(await state()).toMatchObject({
          balance: action === "PAID" ? "5000.00000000" : "5350.00000000",
          trading_status: "LOCKED",
          funded_status: "PAYOUT_LOCKED",
          ledgers: action === "PAID" ? 1 : 0,
        });
      },
      15000,
    );

    it("payout racing the UTC fence rolls back, then preserves physical midnight evidence and funded static authority", async () => {
      await seedFundedFixture(true);
      let payout = await payouts.request({
        userId: USER_ID,
        fundedAccountId,
        requestedAmount: "300.00000000",
        destination: {
          asset: "USDT",
          network: "TRON_TRC20",
          wallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
          confirmWallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
        },
        idempotencyKey: randomUUID(),
        passwordReentryVerified: true,
        requestedAt: NOW,
      });
      for (const action of ["START_REVIEW", "APPROVE", "MARK_PROCESSING"] as const) {
        payout = await payouts.transition({
          payoutId: payout.id,
          expectedVersion: BigInt(payout.version),
          adminId: dutyAdmin(action),
          action,
          reason: "UTC fence regression",
          at: NOW,
        });
      }
      const boundary = new boundaryModule.PostgresUtcRiskBoundary(database.client);
      await boundary.recoverAccount(tradingAccountId);
      const freezer = await database.client.pool.connect(),
        midnight = Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate() + 1),
        before = new Date(Math.max(midnight - 119_000, NOW.getTime() + 1_000)),
        after = new Date(midnight + 5_000),
        nextDay = after.toISOString().slice(0, 10);
      const paidInput = {
        payoutId: payout.id,
        expectedVersion: BigInt(payout.version),
        adminId: PAYER_ID,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`midnight:${payout.id}`),
        providerIdempotencyKey: `midnight-provider:${payout.id}`,
        assetQuantity: payout.traderNetAmount ?? "",
        at: before,
      };
      let pending: ReturnType<typeof payouts.markPaid> | undefined;
      try {
        await setDatabaseRiskClock(database, before);
        await freezer.query("BEGIN");
        const fence = (
          await freezer.query<{ id: string }>("SELECT public.freeze_account_day($1) AS id", [
            tradingAccountId,
          ])
        ).rows[0]!.id;
        pending = payouts.markPaid(paidInput);
        const rejected = expect(pending).rejects.toThrow("ACCOUNT_DAY_FENCED");
        await waitBlocked();
        await freezer.query("COMMIT");
        await rejected;
        expect(await state()).toMatchObject({
          balance: "5300.00000000",
          ledgers: 0,
          funded_status: "PAYOUT_LOCKED",
        });
        expect(
          (
            await database.client.query("SELECT status FROM payout_requests WHERE id=$1", [
              payout.id,
            ])
          ).rows[0],
        ).toEqual({ status: "PROCESSING" });
        await database.client.query("SELECT public.witness_account_day_fence($1,$2)", [
          tradingAccountId,
          fence,
        ]);
        await setDatabaseRiskClock(database, after);
        await boundary.recoverAccount(tradingAccountId);
        const completed = { ...paidInput, at: after };
        expect((await payouts.markPaid(completed)).status).toBe("PAID");
        expect((await payouts.markPaid(completed)).status).toBe("PAID");
        expect(await state()).toMatchObject({
          balance: "5000.00000000",
          ledgers: 1,
          funded_status: "PAYOUT_LOCKED",
          trading_status: "LOCKED",
        });
        expect(
          (
            await database.client.query(
              "SELECT closed_balance::text FROM risk_boundary_captures WHERE trading_account_id=$1 AND trading_day=$2",
              [tradingAccountId, nextDay],
            )
          ).rows[0],
        ).toEqual({
          closed_balance: "5300.00000000",
        });
        expect(
          (
            await database.client.query(
              "SELECT before_balance::text,delta::text,after_balance::text,source_event_id FROM balance_mutations WHERE trading_account_id=$1 AND source_type='FUNDED_PAYOUT'",
              [tradingAccountId],
            )
          ).rows,
        ).toEqual([
          {
            before_balance: "5300.00000000",
            delta: "-300.00000000",
            after_balance: "5000.00000000",
            source_event_id: payout.id,
          },
        ]);
        expect(
          (
            await database.client.query(
              "SELECT status,blocked_reason FROM account_day_authorities WHERE trading_account_id=$1",
              [tradingAccountId],
            )
          ).rows[0],
        ).toEqual({ status: "OPEN", blocked_reason: null });
        expect(
          (
            await database.client.query(
              "SELECT current_floor::text,reference_balance::text FROM drawdown_states WHERE trading_account_id=$1",
              [tradingAccountId],
            )
          ).rows[0],
        ).toEqual({ current_floor: "4900.00000000", reference_balance: "5000.00000000" });
        expect(
          (
            await database.client.query(
              "SELECT count(*)::int AS count FROM daily_risk_states WHERE trading_account_id=$1 AND broker_trading_day=$2",
              [tradingAccountId, nextDay],
            )
          ).rows[0],
        ).toEqual({ count: 0 });
        await expect(
          database.client.query("SELECT public.assert_account_day_write($1)", [tradingAccountId]),
        ).resolves.toBeDefined();
      } finally {
        await freezer.query("ROLLBACK");
        await pending?.catch(() => undefined);
        freezer.release();
      }
    }, 15_000);

    it("rejects stale active-instance discovery then refuses the unmapped replacement without writing", async () => {
      const discovered = barrier(),
        resume = barrier();
      let paused = false;
      const service = new DrizzleUniversalPayoutService(
        observedClient(async (sql) => {
          if (!paused && sql.includes("instance.id AS instance_id")) {
            paused = true;
            discovered.release();
            await resume.opened;
          }
        }),
      );
      const key = randomUUID();
      const attempt = request(service, key).then(
        (value) => ({ value }),
        (error) => ({ error: error as unknown }),
      );
      await discovered.opened;
      const oldTradingId = tradingAccountId,
        newTradingId = randomUUID();
      await database.client.query(
        `INSERT INTO trading_accounts
        (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
        SELECT $2,user_id,public_account_id||'-replacement',purpose,currency,starting_balance,balance,equity_snapshot,0,0,0,'ACTIVE',rule_snapshot,rule_snapshot_version,created_at,updated_at,0 FROM trading_accounts WHERE id=$1`,
        [oldTradingId, newTradingId],
      );
      await database.client.query(
        "UPDATE funded_account_instances SET status='REPLACED',ended_at=$2 WHERE trading_account_id=$1",
        [oldTradingId, NOW],
      );
      await database.client.query(
        "INSERT INTO funded_account_instances (id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES ($1,$2,$3,2,'ACTIVE',$4)",
        [randomUUID(), fundedAccountId, newTradingId, NOW],
      );
      resume.release();
      expect(await attempt).toMatchObject({
        error: { message: "PAYOUT_ACCOUNT_AUTHORITY_CHANGED" },
      });
      tradingAccountId = newTradingId;
      expect(await state()).toMatchObject({ payouts: 0, trading_status: "ACTIVE" });
      // The raw replacement instance has no lifecycle mapping (the lifecycle reset maps real ones),
      // so Phase 10 payout authority refuses it instead of evaluating any old policy.
      await expect(request(payouts, key)).rejects.toThrow("PAYOUT_LIFECYCLE_UNMAPPED");
      expect(await state()).toMatchObject({ payouts: 0, trading_status: "ACTIVE" });
      const old = await database.client.query("SELECT status FROM trading_accounts WHERE id=$1", [
        oldTradingId,
      ]);
      expect(old.rows[0]).toMatchObject({ status: "ACTIVE" });
    }, 15000);

    it("breach finalization and payout cancellation keep failed authority terminal", async () => {
      const payout = await request(),
        riskId = randomUUID();
      // Explicit recovery fixture: a claimed breach and pending payout coexist. No ordinary DB writes.
      await database.client.query(
        "UPDATE trading_accounts SET status='BREACH_PROCESSING',lock_reason='FUNDED_STATIC_MAX_LOSS' WHERE id=$1",
        [tradingAccountId],
      );
      await database.client.query(
        `INSERT INTO risk_breaches (id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,threshold,observed_balance,observed_equity,previous_equity,evidence,status,detected_at,created_at)
        VALUES ($1,$2,1,$3,'FUNDED','FUNDED_STATIC_MAX_LOSS',4900,5300,4900,5300,'{}','PROCESSING',$4,$4)`,
        [riskId, tradingAccountId, randomUUID(), NOW],
      );
      const locked = barrier(),
        resume = barrier();
      const client = observedClient(async (sql) => {
        if (sql === "SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE") {
          locked.release();
          await resume.opened;
        }
      });
      const proof = {
        kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF",
        riskBreachId: riskId,
        tradingAccountId,
        liquidationOperationId: `breach-liquidation:${riskId}`,
        finalBalance: "5300",
        finalEquity: "5300",
        finalizedAt: NOW,
      };
      const finalized = new breachModule.DrizzleFundedStaticRiskPersistence(client).finalize(proof);
      await locked.opened;
      const cancelled = payouts.transition({
        payoutId: payout.id,
        expectedVersion: BigInt(payout.version),
        adminId: dutyAdmin("CANCEL"),
        action: "CANCEL",
        reason: "Breach recovery",
        at: NOW,
      });
      try {
        await waitBlocked();
      } finally {
        resume.release();
      }
      expect(await finalized).toMatchObject({ status: "FINALIZED" });
      expect((await cancelled).status).toBe("CANCELLED");
      expect(await state()).toMatchObject({
        balance: "5300.00000000",
        funded_status: "FAILED",
        trading_status: "FAILED",
        instance_status: "FAILED",
        ledgers: 0,
      });
      expect(
        await new breachModule.DrizzleFundedStaticRiskPersistence(database.client).finalize(proof),
      ).toMatchObject({ status: "FINALIZED" });
    }, 15000);
    it("an actual PostgreSQL deadlock rolls payout effects back and permits idempotent retry", async () => {
      const blocker = await database.client.pool.connect();
      const inserted = barrier(),
        resume = barrier();
      let requestPid: number | undefined;
      const key = randomUUID();
      const client = observedClient(async (sql, _rows, pid) => {
        if (sql.includes("INSERT INTO payout_requests")) {
          requestPid = pid;
          inserted.release();
          await resume.opened;
          // Inject a legacy/external conflicting lock after the real method's INSERT.
        }
      });
      // A second wrapper injects the conflicting SQL on the SAME transaction connection.
      const pool = new Proxy(client.pool, {
        get(target, property) {
          if (property !== "connect") return Reflect.get(target, property) as unknown;
          return async () => {
            const connection = await target.connect();
            return new Proxy(connection, {
              get(inner, keyName) {
                if (keyName !== "query") return Reflect.get(inner, keyName) as unknown;
                return async (sql: string, parameters: readonly unknown[] = []) => {
                  const result = await inner.query(sql, [...parameters]);
                  if (sql.includes("INSERT INTO payout_requests"))
                    await inner.query("SELECT id FROM admin_identities WHERE id=$1 FOR UPDATE", [
                      ADMIN_ID,
                    ]);
                  return result;
                };
              },
            });
          };
        },
      });
      let pending:
        | Promise<
            { ok: true; value: Awaited<ReturnType<typeof request>> } | { ok: false; error: unknown }
          >
        | undefined;
      let competing: Promise<{ ok: true } | { ok: false; error: unknown }> | undefined;
      try {
        await blocker.query("BEGIN");
        await blocker.query("SET LOCAL statement_timeout='8s'");
        await blocker.query("SELECT id FROM admin_identities WHERE id=$1 FOR UPDATE", [ADMIN_ID]);
        pending = request(
          new DrizzleUniversalPayoutService({ ...database.client, pool }),
          key,
        ).then(
          (value) => ({ ok: true as const, value }),
          (error) => ({ ok: false as const, error: error as unknown }),
        );
        await inserted.opened;
        expect(requestPid).toBeDefined();
        competing = blocker
          .query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [tradingAccountId])
          .then(
            () => ({ ok: true as const }),
            (error) => ({ ok: false as const, error: error as unknown }),
          );
        await waitBlocked();
        resume.release();
        const first = await Promise.race([
          pending.then((result) => ({ owner: "request", result })),
          competing.then((result) => ({ owner: "blocker", result })),
        ]);
        expect(first.result).toMatchObject({ ok: false, error: { code: "40P01" } });
        await blocker.query("ROLLBACK");
        const outcome = await pending;
        await competing;
        if (!outcome.ok) {
          expect(await state()).toMatchObject({
            payouts: 0,
            trading_status: "ACTIVE",
            funded_status: "ACTIVE",
            balance: "5300.00000000",
          });
        }
        const retry = await request(payouts, key);
        if (outcome.ok) expect(retry.id).toBe(outcome.value.id);
        expect((await request(payouts, key)).id).toBe(retry.id);
        expect(await state()).toMatchObject({
          payouts: 1,
          ledgers: 0,
          balance: "5300.00000000",
          funded_status: "PAYOUT_LOCKED",
          trading_status: "LOCKED",
        });
        expect(
          (
            await database.client.query("SELECT id FROM payout_status_events WHERE payout_id=$1", [
              retry.id,
            ])
          ).rows,
        ).toHaveLength(1);
      } finally {
        resume.release();
        await blocker.query("ROLLBACK");
        if (pending !== undefined) await pending;
        if (competing !== undefined) await competing;
        blocker.release();
      }
    }, 15000);
  });
});
