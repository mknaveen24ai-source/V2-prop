import { AccountOperationsService } from "../../account-operations/account-operations.service.js";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { PayoutChainReconciliationService } from "./payout-chain-reconciliation.service.js";
import type { ChainAdapters } from "./chain/index.js";
import { loadApiConfig } from "@propfirm/config/server";
import { adminPayoutSettlementFactsSchema } from "@propfirm/contracts/admin-operations";
import { rollingPayoutEligibilitySchema } from "@propfirm/contracts/rolling-billing";
import {
  withTransaction,
  lockAccountLifecycle,
  readDatabaseRiskNow,
  terminateAccountLifecycle,
} from "@propfirm/database";
import {
  seedRollingPayoutFixture,
  seedUnmappedPayoutFixture,
} from "./payout-rolling-test-fixtures.js";
import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";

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
/** P-02: a 64-hex transaction reference (TRC20) derived from a seed, so every paid payout has its own. */
const txRef = (seed: string) => createHash("sha256").update(seed).digest("hex");
const ACTIVATED_AT = new Date();
const FIRST_REQUEST_AT = ACTIVATED_AT;
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

// Each case seeds a full mapped lifecycle; under CI load several exceed the 5 s default.
describe("Rolling mapped Funded payout persistence", { timeout: 30_000 }, () => {
  let database: IsolatedTestDatabase;
  let payouts: DrizzleUniversalPayoutService;
  let fundedAccountId: string;
  let tradingAccountId: string;
  let lifecycleId: string;

  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
    ).toString("base64");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    payouts = new DrizzleUniversalPayoutService(database.client);
  }, 30_000);

  async function seed() {
    const fixture = await seedRollingPayoutFixture(database);
    fundedAccountId = fixture.fundedAccountId;
    tradingAccountId = fixture.tradingAccountId;
    lifecycleId = fixture.lifecycleId;
  }
  beforeEach(() => seed(), 30_000);
  afterAll(async () => {
    delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    if (database) {
      await database.close();
      await database.destroy();
    }
  });
  const request = (amount = "300.00000000", at = FIRST_REQUEST_AT, key = randomUUID()) =>
    payouts.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount: amount,
      idempotencyKey: key,
      passwordReentryVerified: true,
      requestedAt: at,
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
        confirmWallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
      },
    });
  type Payout = Awaited<ReturnType<typeof request>>;
  async function transition(
    payout: Payout,
    action: "START_REVIEW" | "APPROVE" | "MARK_PROCESSING" | "REJECT" | "CANCEL",
  ) {
    return payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(payout.version),
      adminId: dutyAdmin(action),
      action,
      reason: "Rolling payout evidence reviewed",
      at: new Date(),
    });
  }
  async function processing(payout: Payout) {
    return transition(
      await transition(await transition(payout, "START_REVIEW"), "APPROVE"),
      "MARK_PROCESSING",
    );
  }
  const payment = (payout: Payout) => ({
    payoutId: payout.id,
    expectedVersion: BigInt(payout.version),
    adminId: PAYER_ID,
    provider: "MANUAL_FIRM_WALLET",
    providerReference: txRef(payout.id),
    providerIdempotencyKey: `paid:${payout.id}`,
    assetQuantity: payout.traderNetAmount ?? "",
    at: new Date(),
  });
  async function state() {
    return (
      await database.client.query<{
        balance: string;
        funded_status: string;
        trading_status: string;
        lock_reason: string;
        holds: number;
        lifecycle_state: string;
      }>(
        `SELECT t.balance::text,f.status AS funded_status,t.status AS trading_status,t.lock_reason,l.state AS lifecycle_state,
      (SELECT count(*)::int FROM account_lifecycle_holds WHERE lifecycle_id=l.id AND reason='PAYOUT_PROCEED_REQUIRED' AND status='ACTIVE') AS holds
      FROM trading_accounts t JOIN funded_accounts f ON f.id=$2 JOIN account_lifecycles l ON l.id=$3 WHERE t.id=$1`,
        [tradingAccountId, fundedAccountId, lifecycleId],
      )
    ).rows[0];
  }
  async function assertHeld() {
    expect(await state()).toMatchObject({
      funded_status: "PAYOUT_LOCKED",
      trading_status: "LOCKED",
      lock_reason: "PAYOUT_ACTIVE",
      holds: 1,
    });
  }
  async function balance(value: string) {
    await queryBalanceFixture(
      database,
      tradingAccountId,
      "UPDATE trading_accounts SET balance=$2,equity_snapshot=$2 WHERE id=$1",
      [tradingAccountId, value],
    );
  }
  async function order(status = "PENDING") {
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO orders (id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,requested_price,status,created_at,version)
      VALUES ($1,$2,$3,'LIMIT','BUY','EURUSD',1,1.1,$4,clock_timestamp(),0)`,
      [id, tradingAccountId, randomUUID(), status],
    );
    return id;
  }
  it.each([
    ["RP-1 Saturday", "2026-09-12T09:00:00Z"],
    ["RP-2 Monday", "2026-09-14T09:00:00Z"],
  ])("%s allows daily request without legacy weekend/cycle", async (_id, at) => {
    const payout = await request("300.00000000", new Date(at));
    expect(payout.status).toBe("REQUESTED");
    await assertHeld();
  });
  it("RP-3 expired coverage commits expiry hold and refuses request", async () => {
    // Adopt historical coverage in this disposable fixture; the request and expiry hold use live guards.
    await database.client.query("ALTER TABLE weekly_subscriptions DISABLE TRIGGER USER", []);
    try {
      await database.client.query(
        "UPDATE weekly_subscriptions SET activated_at=clock_timestamp()-interval '169 hours',paid_through=clock_timestamp()-interval '1 hour' WHERE funded_account_id=$1",
        [fundedAccountId],
      );
    } finally {
      await database.client.query("ALTER TABLE weekly_subscriptions ENABLE TRIGGER USER", []);
    }
    await expect(request()).rejects.toThrow("PAYOUT_SUBSCRIPTION_NOT_ACTIVE");
    expect((await database.client.query("SELECT 1 FROM payout_requests", [])).rowCount).toBe(0);
    expect(
      (
        await database.client.query(
          "SELECT 1 FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND reason='SUBSCRIPTION_EXPIRY' AND status='ACTIVE'",
          [lifecycleId],
        )
      ).rowCount,
    ).toBe(1);
  });
  it.each(["PENDING", "ACCEPTED", "TRIGGERED"])(
    "RP-5/6 %s unexecuted order cancelled atomically",
    async (status) => {
      const id = await order(status);
      const payout = await request();
      expect(payout.eligibility["cancelledOrderIds"]).toEqual([id]);
      expect(
        (await database.client.query("SELECT status,version::text FROM orders WHERE id=$1", [id]))
          .rows[0],
      ).toEqual({ status: "CANCELLED", version: "1" });
      await assertHeld();
    },
  );
  it("RP-8 flatness failure rolls cancellation back", async () => {
    const id = await order();
    await database.client.query("UPDATE trading_accounts SET used_margin_snapshot=1 WHERE id=$1", [
      tradingAccountId,
    ]);
    await expect(request()).rejects.toThrow("PAYOUT_FLATNESS_UNPROVEN");
    expect(
      (await database.client.query("SELECT status FROM orders WHERE id=$1", [id])).rows[0]?.[
        "status"
      ],
    ).toBe("PENDING");
  });
  it("RP-9/10 snapshot derives count and records hold", async () => {
    const p = await request();
    expect(p.eligibility).toMatchObject({
      version: 2,
      policy: "UNIVERSAL_ROLLING_DAILY",
      paidPayoutCountBefore: 0,
      payoutNumber: 1,
      settlementMode: "FULL",
      balanceAtRequest: "10300.00000000",
    });
    await assertHeld();
  });
  it("RP-11 mapped eligibility is the strict ROLLING contract with no calendar compatibility keys", async () => {
    const view = await payouts.eligibility(USER_ID, fundedAccountId, new Date());
    expect(view).toMatchObject({
      model: "ROLLING",
      entitled: true,
      requiresFullAmount: true,
      minimumMet: true,
      proceedHold: { held: false, payoutId: null, payoutStatus: null, since: null },
    });
    for (const key of [
      "paymentWindowOpen",
      "cycleOpen",
      "billingAllowed",
      "cycleStartedAt",
      "eligibleAt",
    ])
      expect(view).not.toHaveProperty(key);
    expect(rollingPayoutEligibilitySchema.safeParse(JSON.parse(JSON.stringify(view))).success).toBe(
      true,
    );
  });
  it("RP-11b a terminal payout leaves the Proceed hold visible in eligibility", async () => {
    const p = await request();
    await transition(p, "START_REVIEW").then((reviewed) => transition(reviewed, "REJECT"));
    const view = (await payouts.eligibility(USER_ID, fundedAccountId, new Date())) as {
      readonly proceedHold: { readonly since: string | null };
    };
    expect(view.proceedHold).toMatchObject({
      held: true,
      payoutId: p.id,
      payoutStatus: "REJECTED",
    });
    expect(view.proceedHold.since).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    expect(rollingPayoutEligibilitySchema.safeParse(JSON.parse(JSON.stringify(view))).success).toBe(
      true,
    );
  });
  it("RP-12 request replay returns same payout and single hold", async () => {
    const key = randomUUID();
    const first = await request("300", new Date(), key);
    expect((await request("300", new Date(), key)).id).toBe(first.id);
    await assertHeld();
  });
  it.each(["REJECT", "CANCEL"] as const)(
    "RP-13/14/27/28 %s preserves lock and PAID count",
    async (action) => {
      let p = await request();
      if (action === "REJECT") p = await transition(p, "START_REVIEW");
      await transition(p, action);
      await assertHeld();
      expect(
        (await payouts.eligibility(USER_ID, fundedAccountId, new Date())).paidPayoutCount,
      ).toBe(0);
    },
  );
  it.each(["299.99999999", "300.00000001"])(
    "RP-17 exact full amount required: %s refused unchanged",
    async (amount) => {
      await expect(request(amount)).rejects.toMatchObject({ code: "PAYOUT_FULL_AMOUNT_REQUIRED" });
      expect((await state())?.balance).toBe("10300.00000000");
    },
  );
  it("RP-18/19/26 first full settlement records evidence, balanced journal, fixed floor and keeps hold", async () => {
    const before = (
      await database.client.query("SELECT * FROM drawdown_states WHERE trading_account_id=$1", [
        tradingAccountId,
      ])
    ).rows;
    const p = await processing(await request());
    const paid = await payouts.markPaid(payment(p));
    expect(paid.status).toBe("PAID");
    expect((await state())?.balance).toBe("10000.00000000");
    await assertHeld();
    expect(
      (
        await database.client.query("SELECT * FROM drawdown_states WHERE trading_account_id=$1", [
          tradingAccountId,
        ])
      ).rows,
    ).toEqual(before);
    expect(
      (
        await database.client.query(
          "SELECT settlement_mode,gross_amount::text,trader_net_amount::text,firm_share_amount::text FROM payout_settlement_evidence WHERE payout_request_id=$1",
          [p.id],
        )
      ).rows[0],
    ).toEqual({
      settlement_mode: "FULL",
      gross_amount: "300.00000000",
      trader_net_amount: "180.00000000",
      firm_share_amount: "120.00000000",
    });
    expect(
      (
        await database.client.query(
          "SELECT sum(CASE WHEN direction='DEBIT' THEN amount ELSE -amount END)::text AS net FROM ledger_entries WHERE ledger_transaction_id=(SELECT id FROM ledger_transactions WHERE source_id=$1)",
          [p.id],
        )
      ).rows[0]?.["net"],
    ).toBe("0.00000000");
  });
  it("RP-20 approval refuses changed balance without evidence", async () => {
    const p = await transition(await request(), "START_REVIEW");
    await balance("10301");
    await expect(transition(p, "APPROVE")).rejects.toThrow("PAYOUT_BALANCE_CHANGED");
    expect(
      (await database.client.query("SELECT 1 FROM payout_settlement_evidence", [])).rowCount,
    ).toBe(0);
  });
  it("RP-36 uncovered obligation stays PROCESSING with no debit or transfer", async () => {
    const p = await processing(await request());
    await balance("10200");
    await expect(payouts.markPaid(payment(p))).rejects.toThrow("PAYOUT_PRINCIPAL_PROTECTED");
    expect((await payouts.adminQueue())[0]?.status).toBe("PROCESSING");
    expect((await state())?.balance).toBe("10200.00000000");
    expect(
      (await database.client.query("SELECT 1 FROM payout_provider_transfers", [])).rowCount,
    ).toBe(0);
    await assertHeld();
  });
  it("RP-37/38/42 duplicate and lost-response evidence return once-debited result", async () => {
    const p = await processing(await request());
    const input = payment(p);
    const paid = await payouts.markPaid(input);
    expect(await payouts.markPaid(input)).toEqual(paid);
    expect(await payouts.markPaid(input)).toEqual(paid);
    expect((await state())?.balance).toBe("10000.00000000");
    expect(
      (await database.client.query("SELECT 1 FROM ledger_transactions WHERE source_id=$1", [p.id]))
        .rowCount,
    ).toBe(1);
  });
  it("RP-40 wrong USD net refuses payment", async () => {
    const p = await processing(await request());
    await expect(
      payouts.markPaid({ ...payment(p), assetQuantity: "179.99999999" }),
    ).rejects.toThrow();
    expect((await state())?.balance).toBe("10300.00000000");
  });
  async function history(count: number) {
    for (let index = 0; index < count; index++) {
      const id = randomUUID();
      await withTransaction(database.client.pool, async (tx) => {
        await tx.query(
          `INSERT INTO payout_requests
        (id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,requested_gross_amount,eligible_gross_amount_snapshot,eligibility_snapshot,reserved_gross_amount,approved_gross_amount,trader_net_amount,firm_share,amount_currency,split_trader_pct,split_firm_pct,asset,network,wallet_address_encrypted,wallet_normalized_hash,status,requested_at,paid_at,version)
        VALUES ($1::uuid,$1::text,$1::text,$2,'FUNDED_UNIVERSAL',$3,300,300,'{"fixture":"historical PAID adopted obligation"}',0,300,300,0,'USD',100,0,'USDT','TRON_TRC20','fixture','fixture','PAID',clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day',4)`,
          [id, USER_ID, fundedAccountId],
        );
        for (const [status, admin] of [
          ["UNDER_REVIEW", ADMIN_ID],
          ["APPROVED", APPROVER_ID],
          ["PAID", PAYER_ID],
        ]) {
          await tx.query(
            `INSERT INTO payout_status_events (id,payout_id,from_status,to_status,actor_type,actor_id,created_at)
            VALUES ($1,$2,NULL,$3,'ADMIN',$4,clock_timestamp())`,
            [randomUUID(), id, status, admin],
          );
        }
      });
    }
  }
  it.each([0, 1, 2, 3, 4])(
    "RP-15/16/17..21 N=%i full settlement derives historical tier and protects principal",
    async (count) => {
      await history(count);
      const p = await processing(await request());
      expect(p.eligibility["paidPayoutCountBefore"]).toBe(count);
      expect(p.splitTraderPct).toBe(
        ["60.00000000", "70.00000000", "80.00000000", "90.00000000", "100.00000000"][count],
      );
      await payouts.markPaid(payment(p));
      expect((await state())?.balance).toBe("10000.00000000");
      await assertHeld();
      expect(
        (await payouts.eligibility(USER_ID, fundedAccountId, new Date())).paidPayoutCount,
      ).toBe(count + 1);
    },
  );
  it.each([
    ["RP-22", "200", "10100.00000000"],
    ["RP-23", "300", "10000.00000000"],
  ])("%s N=5 allows partial/full gross %s", async (_id, gross, remainder) => {
    await history(5);
    const p = await processing(await request(gross));
    await payouts.markPaid(payment(p));
    expect((await state())?.balance).toBe(remainder);
    await assertHeld();
    expect(
      (
        await database.client.query(
          "SELECT settlement_mode FROM payout_settlement_evidence WHERE payout_request_id=$1",
          [p.id],
        )
      ).rows[0]?.["settlement_mode"],
    ).toBe(gross === "300" ? "FULL" : "PARTIAL");
  });
  it.each([
    ["RP-24", "199.99999999", "PAYOUT_MINIMUM_NOT_MET"],
    ["RP-25", "300.00000001", "PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE"],
  ])("%s partial refusal %s", async (_id, gross, code) => {
    await history(5);
    await expect(request(gross)).rejects.toMatchObject({ code });
    expect((await state())?.balance).toBe("10300.00000000");
  });
  it("RP-4 manually flat positions required", async () => {
    await database.client.query(
      `INSERT INTO positions (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
      VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,clock_timestamp(),'OPEN',0)`,
      [randomUUID(), tradingAccountId],
    );
    await expect(request()).rejects.toMatchObject({ code: "PAYOUT_OPEN_POSITIONS" });
    expect((await state())?.holds).toBe(0);
  });
  it("RP-21 stale historical count refuses approval atomically", async () => {
    const p = await transition(await request(), "START_REVIEW");
    await history(1);
    await expect(transition(p, "APPROVE")).rejects.toThrow("PAYOUT_TIER_CONFLICT");
    expect(
      (await database.client.query("SELECT 1 FROM payout_settlement_evidence", [])).rowCount,
    ).toBe(0);
  });
  it.each(["INACTIVITY", "UNPAID_EXPIRY"] as const)(
    "RP-31/32/33/34 terminal %s retains rows and permits one settlement",
    async (reason) => {
      const p = await processing(await request());
      // Plant historical due times only; terminal claim and payment execute real guarded primitives.
      await database.client.query("ALTER TABLE account_lifecycles DISABLE TRIGGER USER", []);
      try {
        await database.client.query(
          "WITH clock AS (SELECT clock_timestamp() AS at) UPDATE account_lifecycles SET activated_at=clock.at-interval '241 hours',inactivity_deadline_at=clock.at-interval '1 hour' FROM clock WHERE id=$1",
          [lifecycleId],
        );
      } finally {
        await database.client.query("ALTER TABLE account_lifecycles ENABLE TRIGGER USER", []);
      }
      if (reason === "UNPAID_EXPIRY") {
        await database.client.query("ALTER TABLE weekly_subscriptions DISABLE TRIGGER USER", []);
        try {
          await database.client.query(
            "UPDATE weekly_subscriptions SET activated_at=clock_timestamp()-interval '410 hours',paid_through=clock_timestamp()-interval '241 hours' WHERE funded_account_id=$1",
            [fundedAccountId],
          );
        } finally {
          await database.client.query("ALTER TABLE weekly_subscriptions ENABLE TRIGGER USER", []);
        }
      }
      await withTransaction(database.client.pool, async (tx) => {
        const lifecycle = await lockAccountLifecycle(tx, tradingAccountId);
        if (!lifecycle) throw new Error("fixture unmapped");
        const now = await readDatabaseRiskNow(tx);
        await terminateAccountLifecycle(tx, lifecycle, {
          reasons: [reason],
          effectiveText:
            reason === "INACTIVITY" ? (lifecycle.inactivityDeadlineText ?? now.text) : now.text,
          now,
        });
      });
      await assertHeld();
      expect((await state())?.lifecycle_state).toBe("PERMANENTLY_CLOSED");
      await payouts.markPaid(payment(p));
      expect((await state())?.balance).toBe("10000.00000000");
      await assertHeld();
      expect((await state())?.lifecycle_state).toBe("PERMANENTLY_CLOSED");
    },
  );
  it("RP-41 wrong network transaction shape refuses with no debit", async () => {
    const p = await processing(await request());
    await expect(
      payouts.markPaid({ ...payment(p), providerReference: "not-a-chain-reference" }),
    ).rejects.toThrow();
    expect((await state())?.balance).toBe("10300.00000000");
  });
  it("RP-30 generic Admin UNLOCK refuses active payout hold", async () => {
    await request();
    const operations = new AccountOperationsService({
      database: database.client,
    } as unknown as RuntimeClients);
    await expect(
      operations.changeStatus(
        tradingAccountId,
        "UNLOCK",
        { reason: "Review payout release", idempotencyKey: randomUUID() },
        {
          actorId: ADMIN_ID,
          actorRole: "SUPER_ADMIN",
          sessionId: randomUUID(),
          requestId: randomUUID(),
          correlationId: null,
        },
      ),
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
    await assertHeld();
  });
  it("RP-29 chain reconciliation cannot release hold or unlock account", async () => {
    const p = await processing(await request());
    await payouts.markPaid(payment(p));
    const adapter = (chain: "BTC" | "TRON" | "ETHEREUM" | "BSC") => ({
      chain,
      source: "rolling.fixture",
      lookup: () => Promise.resolve({ found: false as const }),
    });
    const adapters: ChainAdapters = {
      BTC: adapter("BTC"),
      TRON: adapter("TRON"),
      ETHEREUM: adapter("ETHEREUM"),
      BSC: adapter("BSC"),
    };
    const reconciler = new PayoutChainReconciliationService(
      database.client,
      loadApiConfig(),
      adapters,
    );
    expect((await reconciler.runBatch()).claimed).toBe(1);
    await assertHeld();
    const queued = (await payouts.adminQueue())[0]!;
    expect(queued.status).toBe("PAID");
    // Server settlement facts: the authoritative PAID count and the Phase 7 mode (FULL before five).
    expect(queued).toMatchObject({
      paidPayoutCount: 1,
      settlementMode: "FULL",
      requestSettlementMode: "FULL",
    });
    expect(
      adminPayoutSettlementFactsSchema.safeParse({
        paidPayoutCount: queued.paidPayoutCount,
        settlementMode: queued.settlementMode,
        requestSettlementMode: queued.requestSettlementMode,
      }).error?.issues,
    ).toBeUndefined();
  });
  it("RP-7 accepted order with execution refuses draining and preserves other pending orders", async () => {
    const cancellable = await order();
    const executing = await order("ACCEPTED");
    await database.client.query(
      `INSERT INTO trade_executions (id,trading_account_id,order_id,execution_type,symbol,side,volume,execution_price,executed_at,created_at)
      VALUES ($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,clock_timestamp(),clock_timestamp())`,
      [randomUUID(), tradingAccountId, executing],
    );
    await expect(request()).rejects.toMatchObject({ code: "PAYOUT_ORDERS_DRAINING" });
    expect(
      (await database.client.query("SELECT status FROM orders WHERE id=$1", [cancellable]))
        .rows[0]?.["status"],
    ).toBe("PENDING");
    expect((await state())?.holds).toBe(0);
  });
  it("RP-39 transaction reference already bound to historical payout cannot pay another", async () => {
    await history(1);
    const prior = (
      await database.client.query<{ id: string }>(
        "SELECT id FROM payout_requests WHERE status='PAID'",
        [],
      )
    ).rows[0];
    if (!prior) throw new Error("history missing");
    const reference = txRef(prior.id);
    await database.client.query(
      `INSERT INTO payout_provider_transfers
      (id,payout_id,provider,provider_idempotency_key,provider_reference,status,outcome_state,request_fingerprint,asset_quantity,asset,network,created_at,updated_at,last_reconciled_at,version,marked_paid_by_admin_id,reconciliation_next_attempt_at)
      VALUES ($1::uuid,$2,'MANUAL_FIRM_WALLET',$1::text,$3,'CONFIRMED','CONFIRMED',$4,300,'USDT','TRON_TRC20',clock_timestamp(),clock_timestamp(),clock_timestamp(),0,$5,clock_timestamp())`,
      [randomUUID(), prior.id, reference, "a".repeat(64), PAYER_ID],
    );
    const p = await processing(await request());
    await expect(payouts.markPaid({ ...payment(p), providerReference: reference })).rejects.toThrow(
      "PAYOUT_TX_REFERENCE_ALREADY_USED",
    );
    expect((await state())?.balance).toBe("10300.00000000");
    expect((await payouts.adminQueue()).find((row) => row.id === p.id)?.status).toBe("PROCESSING");
  });

  // Phase 10 (PAY-LEG): payout authority exists only for a lifecycle-mapped funded account. The
  // calendar branch, the seven day cycle and the automatic unlock are gone.
  describe("PAY-LEG unmapped funded accounts fail closed", () => {
    type PlantedStatus = "REQUESTED" | "UNDER_REVIEW" | "APPROVED" | "PROCESSING";

    /** An in-flight payout of the pre-cutover shape (no lifecycle, no Proceed hold). */
    async function plantLegacyPayout(status: PlantedStatus) {
      const id = randomUUID();
      const reviewed = status !== "REQUESTED";
      const approved = status === "APPROVED" || status === "PROCESSING";
      // The duty-evidence triggers cannot be satisfied by a row that predates them, so the plant
      // skips user triggers for this one insert in a disposable database.
      await withTransaction(database.client.pool, async (transaction) => {
        await transaction.query("SET LOCAL session_replication_role = replica", []);
        await transaction.query(
          `INSERT INTO payout_requests
           (id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
            scaling_cycle_id,requested_gross_amount,eligible_gross_amount_snapshot,
            eligibility_snapshot,reserved_gross_amount,approved_gross_amount,trader_net_amount,
            firm_share,forfeited_amount,amount_currency,split_trader_pct,split_firm_pct,asset,
            network,wallet_address_encrypted,wallet_normalized_hash,status,requested_at,
            review_started_at,approved_at,processing_at,version)
         VALUES ($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,NULL,300,300,
                 '{"version":1,"policy":"PLANTED_PRE_CUTOVER","paidPayoutCountBefore":0}'::jsonb,
                 300,$6,180,120,0,'USD',60,40,'USDT','TRON_TRC20','enc','hash',$7,now(),
                 $8,$9,$10,0)`,
          [
            id,
            `PAYOUT-${Math.floor(Math.random() * 90000000 + 10000000)}`,
            randomUUID(),
            USER_ID,
            fundedAccountId,
            approved ? 300 : null,
            status,
            reviewed ? new Date() : null,
            approved ? new Date() : null,
            status === "PROCESSING" ? new Date() : null,
          ],
        );
      });
      await database.client.query(
        "UPDATE trading_accounts SET status='LOCKED',lock_reason='PAYOUT_ACTIVE' WHERE id=$1",
        [tradingAccountId],
      );
      await database.client.query("UPDATE funded_accounts SET status='PAYOUT_LOCKED' WHERE id=$1", [
        fundedAccountId,
      ]);
      return id;
    }
    const unmappedState = async () =>
      (
        await database.client.query<{
          trading: string;
          lock_reason: string | null;
          funded: string;
          balance: string;
          payouts: number;
          ledger: number;
          transfers: number;
        }>(
          `SELECT t.status AS trading,t.lock_reason,f.status AS funded,t.balance::text,
                  (SELECT count(*)::int FROM payout_requests) AS payouts,
                  (SELECT count(*)::int FROM ledger_transactions WHERE transaction_type='PAYOUT_DEBIT') AS ledger,
                  (SELECT count(*)::int FROM payout_provider_transfers) AS transfers
             FROM trading_accounts t JOIN funded_accounts f ON f.id=$2 WHERE t.id=$1`,
          [tradingAccountId, fundedAccountId],
        )
      ).rows[0]!;
    async function seedUnmapped() {
      const fixture = await seedUnmappedPayoutFixture(database);
      fundedAccountId = fixture.fundedAccountId;
      tradingAccountId = fixture.tradingAccountId;
    }
    const payoutRow = async (id: string) =>
      (
        await database.client.query<{ status: string; version: string }>(
          "SELECT status,version::text FROM payout_requests WHERE id=$1",
          [id],
        )
      ).rows[0]!;
    const act = (
      id: string,
      version: string,
      action: "START_REVIEW" | "APPROVE" | "MARK_PROCESSING" | "REJECT" | "CANCEL",
    ) =>
      payouts.transition({
        payoutId: id,
        expectedVersion: BigInt(version),
        adminId: dutyAdmin(action),
        action,
        reason: "Pre-cutover payout handling",
        at: new Date(),
      });

    it("PAY-LEG-1 a request on an unmapped account fails closed and writes nothing", async () => {
      await seedUnmapped();
      const before = await unmappedState();
      await expect(request()).rejects.toThrow("PAYOUT_LIFECYCLE_UNMAPPED");
      expect(await unmappedState()).toEqual(before);
      expect(before).toMatchObject({ trading: "ACTIVE", funded: "ACTIVE", payouts: 0 });
      expect(
        (
          await database.client.query(
            "SELECT 1 FROM outbox_messages WHERE event_type LIKE 'UniversalPayout%'",
            [],
          )
        ).rowCount,
      ).toBe(0);
    });

    it("PAY-LEG-2 approval and processing of an unmapped in-flight payout fail closed; no path reaches ACTIVE", async () => {
      await seedUnmapped();
      const reviewing = await plantLegacyPayout("UNDER_REVIEW");
      const before = await unmappedState();
      const row = await payoutRow(reviewing);
      await expect(act(reviewing, row.version, "APPROVE")).rejects.toThrow(
        "PAYOUT_LIFECYCLE_UNMAPPED",
      );
      expect(await payoutRow(reviewing)).toEqual(row);
      expect(await unmappedState()).toEqual(before);
      // Rejecting needs no authority and never revives the account.
      await act(reviewing, row.version, "REJECT");
      expect((await payoutRow(reviewing)).status).toBe("REJECTED");
      expect(await unmappedState()).toMatchObject({
        trading: "LOCKED",
        lock_reason: "PAYOUT_ACTIVE",
        funded: "PAYOUT_LOCKED",
      });
      const approved = await plantLegacyPayout("APPROVED");
      const approvedRow = await payoutRow(approved);
      await expect(act(approved, approvedRow.version, "MARK_PROCESSING")).rejects.toThrow(
        "PAYOUT_LIFECYCLE_UNMAPPED",
      );
      await act(approved, approvedRow.version, "CANCEL");
      expect((await payoutRow(approved)).status).toBe("CANCELLED");
      expect(await unmappedState()).toMatchObject({ trading: "LOCKED", funded: "PAYOUT_LOCKED" });
    });

    it("PAY-LEG-3 payment of an unmapped PROCESSING payout fails closed with no debit, ledger or transfer", async () => {
      await seedUnmapped();
      const id = await plantLegacyPayout("PROCESSING");
      const before = await unmappedState();
      const row = await payoutRow(id);
      await expect(
        payouts.markPaid({
          payoutId: id,
          expectedVersion: BigInt(row.version),
          adminId: PAYER_ID,
          provider: "MANUAL_FIRM_WALLET",
          providerReference: txRef(id),
          providerIdempotencyKey: `paid:${id}`,
          assetQuantity: "180.00000000",
          at: new Date(),
        }),
      ).rejects.toThrow("PAYOUT_LIFECYCLE_UNMAPPED");
      expect(await payoutRow(id)).toEqual(row);
      expect(await unmappedState()).toEqual(before);
      expect(before).toMatchObject({ balance: "10300.00000000", ledger: 0, transfers: 0 });
    });

    it("PAY-LEG-4 eligibility of an unmapped account is refused, mapped paths are unchanged and no retired policy is reachable", async () => {
      await seedUnmapped();
      await expect(payouts.eligibility(USER_ID, fundedAccountId)).rejects.toThrow(
        "PAYOUT_LIFECYCLE_UNMAPPED",
      );
      await seed();
      const view = rollingPayoutEligibilitySchema.parse(
        await payouts.eligibility(USER_ID, fundedAccountId),
      );
      expect(view).toMatchObject({ model: "ROLLING", entitled: true, balanceEligible: true });
      const paid = await payouts.markPaid(payment(await processing(await request())));
      expect(paid.status).toBe("PAID");
      expect((await state())?.holds).toBe(1);
      expect(await state()).toMatchObject({
        funded_status: "PAYOUT_LOCKED",
        trading_status: "LOCKED",
      });
      const service = readFileSync(
        fileURLToPath(new URL("./drizzle-universal-payout-service.ts", import.meta.url)),
        "utf8",
      );
      for (const retired of [
        "WeeklyBillingCalendar",
        "UNIVERSAL_ROLLING_7_DAY",
        "unlockAccount",
        "assertFundedBillingAllowsPayout",
        "assertUniversalPayoutEligible",
      ])
        expect(service).not.toContain(retired);
    });
  });
});
