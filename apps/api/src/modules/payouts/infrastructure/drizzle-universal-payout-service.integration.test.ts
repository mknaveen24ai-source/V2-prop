import { seedVerifiedCalendarFixture } from "@propfirm/database/test-utils";
import {
  insertAccountRiskHold,
  recordRiskFlag,
  withTransaction,
  type DatabaseClient,
} from "@propfirm/database";
import { queryBalanceFixture } from "@propfirm/database/test-utils";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { decimalFromString } from "@propfirm/shared/decimal";
import { runWithAdminAudit } from "../../../platform/audit/index.js";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { seedKycEvidence } from "../../compliance/infrastructure/kyc-evidence-fixture.js";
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
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const FIRST_REQUEST_AT = new Date("2026-09-12T09:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Day 55 Universal Funded payout persistence", () => {
  let database: IsolatedTestDatabase;
  let payouts: DrizzleUniversalPayoutService;
  let fundedAccountId: string;
  let tradingAccountId: string;
  let kycCaseId: string;
  let minimumScenarios: Promise<void> | undefined;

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

  async function seed(size = "5000") {
    // Each policy scenario has a fresh authority; capital containment from a
    // previous paid test cannot authorize synthetic trading profit in this one.
    await resetDatabaseTables(database);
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
       VALUES ('FUNDED',5501,$1),('PAYOUT',5501,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
      VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
      [randomUUID(), ACTIVATED_AT],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
      [],
    );
    const productId = product.rows[0]?.id;
    if (productId === undefined) throw new Error("Current weekly 10K fixture missing");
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
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,$5,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, ACTIVATED_AT, size],
    );
    kycCaseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [kycCaseId, USER_ID, challengeId, ACTIVATED_AT],
    );
    // F-03: an approved case carries the identity evidence (allowed country, adult DOB) the gates read.
    await seedKycEvidence(database.client, { kycCaseId, submittedAt: ACTIVATED_AT });
    const funded = await new DrizzleUniversalFundedService(
      database.client,
    ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
    fundedAccountId = funded.fundedAccountId;
    tradingAccountId = funded.tradingAccountId ?? "";
    await queryBalanceFixture(
      database,
      tradingAccountId,
      `UPDATE trading_accounts SET balance='5300.00000000',equity_snapshot='5300.00000000',
              realized_pnl_snapshot='300.00000000' WHERE id=$1`,
      [tradingAccountId],
    );
  }
  beforeEach(() => seed(), 30_000);

  afterEach(async () => {
    // Vitest timeouts do not cancel an async test body. Drain every size before
    // the next hook truncates/reseeds the same isolated database. The test's
    // returned promise still reports any rejection to Vitest.
    if (minimumScenarios !== undefined) {
      await Promise.allSettled([minimumScenarios]);
      minimumScenarios = undefined;
    }
  });

  afterAll(async () => {
    delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  function request(
    idempotencyKey: string,
    requestedAt = FIRST_REQUEST_AT,
    requestedAmount = "100.00000000",
  ) {
    return payouts.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount,
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TWallet_Universal_123",
        confirmWallet: "TWallet_Universal_123",
      },
      idempotencyKey,
      passwordReentryVerified: true,
      requestedAt,
    });
  }

  async function pay(payout: Awaited<ReturnType<typeof request>>, at: Date) {
    let current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(payout.version),
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Evidence review started",
      at,
    });
    current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("APPROVE"),
      action: "APPROVE",
      reason: "Evidence verified",
      at,
    });
    current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("MARK_PROCESSING"),
      action: "MARK_PROCESSING",
      reason: "Provider transfer accepted",
      at,
    });
    return payouts.markPaid({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: PAYER_ID,
      provider: "MANUAL_FIRM_WALLET",
      providerReference: txRef(`provider-${payout.id}`),
      providerIdempotencyKey: `provider-key-${payout.id}`,
      assetQuantity: payout.traderNetAmount ?? "",
      at,
    });
  }

  it("O-02: review, approval, processing and payment each write one admin audit row in their transaction", async () => {
    const payout = await request("audit-trail-payout");
    const asAdmin = <Result>(adminId: string, requestId: string, run: () => Promise<Result>) =>
      runWithAdminAudit(
        {
          handler: "AdminPayoutApiController.test",
          surface: "ADMIN",
          action: "PAYOUT_TEST",
          targetType: "PAYOUT",
          routeTargetId: payout.id,
          ip: "203.0.113.20",
          userAgent: "payout-audit-test",
          requestId,
          actor: { id: adminId, role: "SUPER_ADMIN" },
          recorded: 0,
        },
        run,
      );
    let current = await asAdmin(dutyAdmin("START_REVIEW"), "req-review", () =>
      payouts.transition({
        payoutId: payout.id,
        expectedVersion: BigInt(payout.version),
        adminId: dutyAdmin("START_REVIEW"),
        action: "START_REVIEW",
        reason: "Evidence review started",
        at: FIRST_REQUEST_AT,
      }),
    );
    current = await asAdmin(dutyAdmin("APPROVE"), "req-approve", () =>
      payouts.transition({
        payoutId: payout.id,
        expectedVersion: BigInt(current.version),
        adminId: dutyAdmin("APPROVE"),
        action: "APPROVE",
        reason: "Evidence verified",
        at: FIRST_REQUEST_AT,
      }),
    );
    current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("MARK_PROCESSING"),
      action: "MARK_PROCESSING",
      reason: "Provider transfer accepted",
      at: FIRST_REQUEST_AT,
    });
    await asAdmin(PAYER_ID, "req-paid", () =>
      payouts.markPaid({
        payoutId: payout.id,
        expectedVersion: BigInt(current.version),
        adminId: PAYER_ID,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`provider-${payout.id}`),
        providerIdempotencyKey: `provider-key-${payout.id}`,
        assetQuantity: payout.traderNetAmount ?? "",
        at: FIRST_REQUEST_AT,
      }),
    );
    const rows = await database.client.query<{
      request_id: string;
      actor_id: string;
      before: Record<string, unknown>;
      after: Record<string, unknown>;
      target_id: string;
      ip: string;
    }>(
      `SELECT request_id,actor_id,before,after,target_id,host(ip) AS ip
         FROM admin_audit_events WHERE target_id=$1 ORDER BY occurred_at,id`,
      [payout.id],
    );
    expect(rows.rows.map((row) => row.request_id)).toEqual([
      "req-review",
      "req-approve",
      "req-paid",
    ]);
    expect(rows.rows.map((row) => row.actor_id)).toEqual([ADMIN_ID, APPROVER_ID, PAYER_ID]);
    expect(rows.rows[0]).toMatchObject({
      target_id: payout.id,
      ip: "203.0.113.20",
      before: { status: "REQUESTED" },
      after: { status: "UNDER_REVIEW", action: "START_REVIEW" },
    });
    expect(rows.rows[1]?.after).toMatchObject({ status: "APPROVED", reason: "Evidence verified" });
    expect(rows.rows[2]).toMatchObject({
      before: { status: "PROCESSING" },
      after: {
        status: "PAID",
        provider: "MANUAL_FIRM_WALLET",
        assetQuantity: payout.traderNetAmount,
      },
    });
  });

  it("coalesces duplicate creation and advances the paid tier exactly once", async () => {
    const [first, replay] = await Promise.all([
      request("payout-request-1"),
      request("payout-request-1"),
    ]);
    expect(replay.id).toBe(first.id);
    expect(first).toMatchObject({
      status: "REQUESTED",
      splitTraderPct: "60.00000000",
      traderNetAmount: "60.00000000",
      firmShare: "40.00000000",
    });
    const paid = await pay(first, new Date("2026-09-16T09:00:00.000Z"));
    expect(paid.status).toBe("PAID");
    await expect(
      payouts.markPaid({
        payoutId: first.id,
        expectedVersion: 3n,
        adminId: PAYER_ID,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`provider-${first.id}`),
        providerIdempotencyKey: `provider-key-${first.id}`,
        assetQuantity: first.traderNetAmount ?? "",
        at: FIRST_REQUEST_AT,
      }),
    ).resolves.toEqual(paid);
    // P-02: an unknown rail is refused outright; the other differences are conflicting evidence.
    const conflictingReplays: [Record<string, string>, string][] = [
      [{ provider: "OTHER_PROVIDER" }, "PAYOUT_RAIL_UNKNOWN"],
      [
        { providerReference: txRef("other-provider-reference") },
        "PAYOUT_PROVIDER_EVIDENCE_CONFLICT",
      ],
      [{ providerIdempotencyKey: "other-provider-key" }, "PAYOUT_PROVIDER_EVIDENCE_CONFLICT"],
      [{ assetQuantity: "59.00000000" }, "PAYOUT_PROVIDER_EVIDENCE_CONFLICT"],
    ];
    for (const [conflict, error] of conflictingReplays) {
      await expect(
        payouts.markPaid({
          payoutId: first.id,
          expectedVersion: 3n,
          adminId: PAYER_ID,
          provider: "MANUAL_FIRM_WALLET",
          providerReference: txRef(`provider-${first.id}`),
          providerIdempotencyKey: `provider-key-${first.id}`,
          assetQuantity: first.traderNetAmount ?? "",
          at: FIRST_REQUEST_AT,
          ...conflict,
        }),
      ).rejects.toThrow(error);
    }
    const settled = await database.client.query<
      { balance: string; paid_count: number; debit_count: number } & Record<string, unknown>
    >(
      `SELECT balance::text,
              (SELECT COUNT(*)::int FROM payout_requests WHERE status='PAID') AS paid_count,
              (SELECT COUNT(*)::int FROM ledger_transactions WHERE transaction_type='PAYOUT_DEBIT') AS debit_count
         FROM trading_accounts WHERE id=$1`,
      [tradingAccountId],
    );
    expect(
      (
        await database.client.query(
          `SELECT before_balance::text,delta::text,after_balance::text,source_event_id
         FROM balance_mutations WHERE trading_account_id=$1 AND source_type='FUNDED_PAYOUT'`,
          [tradingAccountId],
        )
      ).rows,
    ).toEqual([
      {
        before_balance: "5300.00000000",
        delta: "-100.00000000",
        after_balance: "5200.00000000",
        source_event_id: first.id,
      },
    ]);
    expect(settled.rows[0]).toMatchObject({
      balance: "5200.00000000",
      paid_count: 1,
      debit_count: 1,
    });
  });

  it("keeps the next cycle anchored to activation after a late payout", async () => {
    await pay(await request("late-payout-anchor"), new Date("2026-09-19T09:00:00.000Z"));
    const eligible = await payouts.eligibility(
      USER_ID,
      fundedAccountId,
      new Date("2026-09-19T09:00:00.000Z"),
    );
    expect(eligible).toMatchObject({
      cycleOpen: true,
      cycleStartedAt: "2026-09-08T09:00:00.000Z",
      eligibleAt: "2026-09-15T09:00:00.000Z",
      nextTraderSplitPct: "70.00000000",
    });
    const second = await request("payout-request-2", new Date("2026-09-19T09:00:00.000Z"));
    expect(second).toMatchObject({
      splitTraderPct: "70.00000000",
      traderNetAmount: "70.00000000",
      firmShare: "30.00000000",
    });
  });

  // Six serial full-database fixtures took >5s in four-worker CI. Keep this
  // budget local; afterEach also drains the body before any subsequent reset.
  it("enforces all six original-size minimums under the account lock", () => {
    minimumScenarios = (async () => {
      const now = new Date("2026-11-01T00:00:00Z");
      for (const [size, minimum] of [
        ["5000", "100"],
        ["10000", "200"],
        ["25000", "500"],
        ["50000", "1000"],
        ["100000", "2000"],
        ["200000", "4000"],
      ] as const) {
        // The hook already provisioned 5K; every later size gets fresh immutable
        // original capital without redundantly resetting the first fixture.
        if (size !== "5000") await seed(size);
        await queryBalanceFixture(
          database,
          tradingAccountId,
          "UPDATE trading_accounts SET balance=$2,equity_snapshot=$2 WHERE id=$1",
          [tradingAccountId, decimalFromString(size).plus(minimum).toFixed(8)],
        );
        const eligible = await payouts.eligibility(USER_ID, fundedAccountId, now);
        expect(eligible.minimumGrossAmount).toBe(decimalFromString(minimum).toFixed(8));
        expect(eligible.minimumMet).toBe(true);
        await expect(
          request(`below-${size}`, now, decimalFromString(minimum).minus("0.00000001").toFixed(8)),
        ).rejects.toThrow("Minimum gross payout");
        const exact = await request(`exact-${size}`, now, decimalFromString(minimum).toFixed(8));
        expect(exact.eligibility["minimumGrossAmount"]).toBe(eligible.minimumGrossAmount);
        await payouts.transition({
          payoutId: exact.id,
          expectedVersion: BigInt(exact.version),
          adminId: dutyAdmin("CANCEL"),
          action: "CANCEL",
          reason: "Minimum boundary test",
          at: now,
        });
        await queryBalanceFixture(
          database,
          tradingAccountId,
          "UPDATE trading_accounts SET balance=balance-0.00000001,equity_snapshot=balance-0.00000001 WHERE id=$1",
          [tradingAccountId],
        );
        expect((await payouts.eligibility(USER_ID, fundedAccountId, now)).minimumMet).toBe(false);
        await expect(request(`profit-below-${size}`, now, minimum)).rejects.toThrow(
          "Minimum gross payout",
        );
      }
    })();
    return minimumScenarios;
  }, 30_000);

  it("protects concurrent requests, advances approved PAID tiers, and preserves static risk", async () => {
    await queryBalanceFixture(
      database,
      tradingAccountId,
      "UPDATE trading_accounts SET balance=6000,equity_snapshot=6000 WHERE id=$1",
      [tradingAccountId],
    );
    await pay(await request("paid-tier-anchor"), FIRST_REQUEST_AT);
    const now = new Date("2026-11-01T00:00:00Z");
    const competing = await Promise.allSettled([
      request("competing-a", now),
      request("competing-b", now),
    ]);
    expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(competing.filter((result) => result.status === "rejected")).toHaveLength(1);
    const first = competing.find((result) => result.status === "fulfilled");
    if (first?.status !== "fulfilled") throw new Error("Expected one successful request");
    let current = first.value;
    for (const split of ["70", "80", "90", "100", "100", "100"]) {
      expect(current.splitTraderPct).toBe(decimalFromString(split).toFixed(8));
      const beforePaid = await payouts.eligibility(USER_ID, fundedAccountId, now);
      expect(beforePaid.nextTraderSplitPct).toBe(current.splitTraderPct);
      await pay(current, now);
      const accounting = await database.client.query<{
        debit: string;
        credit: string;
        baseline: string;
        floor: string;
      }>(
        `SELECT SUM(e.amount) FILTER (WHERE e.direction='DEBIT')::text AS debit,
                SUM(e.amount) FILTER (WHERE e.direction='CREDIT')::text AS credit,
                t.starting_balance::text AS baseline,d.current_floor::text AS floor
         FROM ledger_entries e JOIN ledger_transactions l ON l.id=e.ledger_transaction_id
         JOIN trading_accounts t ON t.id=$2 JOIN drawdown_states d ON d.trading_account_id=t.id
         WHERE l.source_id=$1 GROUP BY t.starting_balance,d.current_floor`,
        [current.id, tradingAccountId],
      );
      expect(accounting.rows[0]).toEqual({
        debit: "100.00000000",
        credit: "100.00000000",
        baseline: "5000.00000000",
        floor: "4900.00000000",
      });
      if (split !== "100" || beforePaid.paidPayoutCount < 6)
        current = await request(`tier-${beforePaid.paidPayoutCount + 2}`, now);
    }
  });
  it.each([
    [
      "margin",
      "UPDATE trading_accounts SET used_margin_snapshot=1 WHERE id=$1",
      "PAYOUT_FLATNESS_UNPROVEN",
    ],
    [
      "equity",
      "UPDATE trading_accounts SET equity_snapshot=5200 WHERE id=$1",
      "PAYOUT_FLATNESS_UNPROVEN",
    ],
    [
      "floating",
      "UPDATE trading_accounts SET floating_pnl_snapshot=1 WHERE id=$1",
      "PAYOUT_FLATNESS_UNPROVEN",
    ],
    [
      "principal",
      "UPDATE trading_accounts SET balance=5050,equity_snapshot=5050 WHERE id=$1",
      "PAYOUT_PRINCIPAL_PROTECTED",
    ],
  ])(
    "rejects stale %s settlement facts without provider or ledger effects",
    async (_scenario, sql, error) => {
      const payout = await request(`stale-${_scenario}`);
      await queryBalanceFixture(database, tradingAccountId, sql, [tradingAccountId]);
      await expect(pay(payout, FIRST_REQUEST_AT)).rejects.toThrow(error);
      expect(
        (
          await database.client.query(
            `SELECT
      (SELECT count(*)::int FROM payout_provider_transfers WHERE payout_id=$1) AS transfers,
      (SELECT count(*)::int FROM ledger_transactions WHERE source_id=$1) AS ledgers,
      (SELECT status FROM payout_requests WHERE id=$1) AS status`,
            [payout.id],
          )
        ).rows[0],
      ).toEqual({ transfers: 0, ledgers: 0, status: "PROCESSING" });
    },
  );

  it("rejects conflicting preexisting provider evidence before any capital posting", async () => {
    const payout = await request("provider-conflict");
    await database.client.query(
      `INSERT INTO payout_provider_transfers(id,payout_id,provider,provider_idempotency_key,provider_reference,status,outcome_state,request_fingerprint,asset_quantity,asset,network,created_at,updated_at,version)
      VALUES($1,$2,'OTHER_PROVIDER',$3,'other-reference','CONFIRMED','CONFIRMED','different-command',100,'USDT','TRON_TRC20',$4,$4,0)`,
      [randomUUID(), payout.id, randomUUID(), FIRST_REQUEST_AT],
    );
    await expect(pay(payout, FIRST_REQUEST_AT)).rejects.toThrow(
      "PAYOUT_PROVIDER_EVIDENCE_CONFLICT",
    );
    expect(
      (
        await database.client.query(
          `SELECT t.balance::text,
      (SELECT count(*)::int FROM ledger_transactions WHERE source_id=$2) AS ledgers
      FROM trading_accounts t WHERE id=$1`,
          [tradingAccountId, payout.id],
        )
      ).rows[0],
    ).toEqual({ balance: "5300.00000000", ledgers: 0 });
  });

  it("atomically audits a funded admin adjustment, reopens authority, and replays without stale hot balances", async () => {
    const adminModule = (await import(
      new URL(
        "../../../../../engine/dist/modules/orders/application/admin-balance-adjustment-service.js",
        import.meta.url,
      ).href
    )) as {
      AdminBalanceAdjustmentService: new (
        client: DatabaseClient,
        runtime: unknown,
        marketData: unknown,
      ) => {
        setBalance(command: Record<string, unknown>): Promise<Record<string, unknown>>;
      };
    };
    const approver = randomUUID(),
      session = randomUUID(),
      elevation = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
      VALUES($1,$2,$2,'Balance approver','SUPER_ADMIN','ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
      [approver, `${approver}@test.example`],
    );
    await database.client.query(
      `INSERT INTO admin_sessions(id,admin_id,refresh_family_id,refresh_secret_hash,token_version,created_at,last_active_at,expires_at,idle_expires_at)
      VALUES($1,$2,$3,'fixture',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+interval '5 minutes',CURRENT_TIMESTAMP+interval '5 minutes')`,
      [session, ADMIN_ID, randomUUID()],
    );
    await database.client.query(
      `INSERT INTO admin_break_glass_sessions(id,admin_id,admin_session_id,reason,request_id,activated_at,expires_at)
      VALUES($1,$2,$3,'Financial proof','fixture',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP+interval '5 minutes')`,
      [elevation, ADMIN_ID, session],
    );
    const hot = {
      balance: "5300.00000000",
      equitySnapshot: "5300.00000000",
      floatingPnlSnapshot: "0.00000000",
      usedMarginSnapshot: "0.00000000",
      realizedPnlSnapshot: "300.00000000",
      status: "ACTIVE",
      lockReason: null as string | null,
      version: 0n,
      riskAsOf: "2026-09-01T09:00:00.000Z" as string | null,
      positions: [] as readonly { id: string }[],
    };
    const runtime = {
      executeAccountCommand: async (_id: string, run: (account: typeof hot) => Promise<unknown>) =>
        run(hot),
      rehydrateSerializedAccount: async (accountId: string) => {
        const row = (
          await database.client.query<{
            balance: string;
            equity_snapshot: string;
            floating_pnl_snapshot: string;
            used_margin_snapshot: string;
            realized_pnl_snapshot: string;
            status: string;
            lock_reason: string | null;
            version: string;
          }>(
            `SELECT balance::text,equity_snapshot::text,floating_pnl_snapshot::text,used_margin_snapshot::text,
          realized_pnl_snapshot::text,status,lock_reason,version::text FROM trading_accounts WHERE id=$1`,
            [accountId],
          )
        ).rows[0]!;
        const positions = (
          await database.client.query<{ id: string }>(
            "SELECT id FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING')",
            [accountId],
          )
        ).rows;
        Object.assign(hot, {
          balance: row.balance,
          equitySnapshot: row.equity_snapshot,
          floatingPnlSnapshot: row.floating_pnl_snapshot,
          usedMarginSnapshot: row.used_margin_snapshot,
          realizedPnlSnapshot: row.realized_pnl_snapshot,
          status: row.status,
          lockReason: row.lock_reason,
          version: BigInt(row.version),
          riskAsOf: null,
          positions,
        });
      },
    };
    const service = new adminModule.AdminBalanceAdjustmentService(database.client, runtime, {});
    async function command(targetBalance: string, expectedBalance: string) {
      const governance = randomUUID();
      await database.client.query(
        `INSERT INTO admin_governance_requests(id,requester_admin_id,approver_admin_id,action_type,target_type,target_id,reason,payload,status,execution_status,created_at)
        VALUES($1,$2,$3,'FORCE_SET_BALANCE','TRADING_ACCOUNT',$4,'Financial proof',$5::jsonb,'APPROVED','AWAITING_EXECUTION',CURRENT_TIMESTAMP)`,
        [
          governance,
          ADMIN_ID,
          approver,
          tradingAccountId,
          JSON.stringify({ targetBalance: decimalFromString(targetBalance).toString() }),
        ],
      );
      return {
        accountId: tradingAccountId,
        adminId: ADMIN_ID,
        adminSessionId: session,
        breakGlassId: elevation,
        governanceRequestId: governance,
        targetBalance,
        expectedBalance,
        reason: "Financial proof",
        requestId: "fixture",
        idempotencyKey: randomUUID(),
        auditIp: "203.0.113.40",
        auditUserAgent: "force-balance-audit-test",
      };
    }
    const firstCommand = await command("5200.00000000", "5300.00000000");
    const first = await service.setBalance(firstCommand);
    expect(first).toMatchObject({
      before: "5300.00000000",
      after: "5200",
      replay: false,
      riskStatus: "VERIFIED_FLAT",
    });
    expect(hot).toMatchObject({
      balance: "5200.00000000",
      equitySnapshot: "5200.00000000",
      floatingPnlSnapshot: "0.00000000",
      usedMarginSnapshot: "0.00000000",
      status: "ACTIVE",
      lockReason: null,
      riskAsOf: null,
    });
    await service.setBalance(await command("5100.00000000", "5200.00000000"));
    expect(await service.setBalance(firstCommand)).toMatchObject({
      after: "5200.00000000",
      replay: true,
    });
    expect(hot).toMatchObject({
      balance: "5100.00000000",
      equitySnapshot: "5100.00000000",
      floatingPnlSnapshot: "0.00000000",
      usedMarginSnapshot: "0.00000000",
      status: "ACTIVE",
      lockReason: null,
      riskAsOf: null,
    });
    await expect(
      service.setBalance({ ...firstCommand, reason: "Conflicting reason" }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
    await expect(
      service.setBalance(await command("5100.00000000", "5100.00000000")),
    ).rejects.toMatchObject({ code: "BALANCE_UNCHANGED" });
    await expect(
      service.setBalance(await command("4900.00000000", "5100.00000000")),
    ).rejects.toMatchObject({ code: "STATIC_FLOOR_BREACH" });
    const state = (
      await database.client.query(
        `SELECT t.status,t.lock_reason,t.balance::text,a.status AS authority_status,d.current_floor::text,
      (SELECT count(*)::int FROM balance_adjustments WHERE trading_account_id=t.id) AS adjustments,
      (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=t.id AND event_type='AdminFundedBalanceAdjusted') AS outbox
      FROM trading_accounts t JOIN account_day_authorities a ON a.trading_account_id=t.id
      JOIN drawdown_states d ON d.trading_account_id=t.id WHERE t.id=$1`,
        [tradingAccountId],
      )
    ).rows[0];
    expect(state).toEqual({
      status: "ACTIVE",
      lock_reason: null,
      balance: "5100.00000000",
      authority_status: "OPEN",
      current_floor: "4900.00000000",
      adjustments: 2,
      outbox: 2,
    });
    // O-02: exactly one admin audit row per applied adjustment, written in the balance
    // transaction. The replay and the three refused commands above added none.
    const auditRows = async () =>
      (
        await database.client.query<{
          actor_id: string;
          actor_role: string;
          action: string;
          target_type: string;
          target_id: string;
          before: Record<string, unknown>;
          after: Record<string, unknown>;
          ip: string;
          user_agent: string;
          request_id: string;
          recorded_in_transaction: boolean;
        }>(
          `SELECT actor_id,actor_role,action,target_type,target_id,before,after,host(ip) AS ip,
                  user_agent,request_id,recorded_in_transaction
             FROM admin_audit_events WHERE target_id=$1 ORDER BY occurred_at,id`,
          [tradingAccountId],
        )
      ).rows;
    const audited = await auditRows();
    expect(audited).toHaveLength(2);
    expect(audited[0]).toMatchObject({
      actor_id: ADMIN_ID,
      actor_role: "SUPER_ADMIN",
      action: "FORCE_SET_BALANCE",
      target_type: "TRADING_ACCOUNT",
      target_id: tradingAccountId,
      ip: "203.0.113.40",
      user_agent: "force-balance-audit-test",
      request_id: "fixture",
      recorded_in_transaction: true,
      before: { balance: "5300.00000000" },
      after: { balance: "5200", delta: "-100", reason: "Financial proof" },
    });
    expect(audited[1]?.before).toEqual({ balance: "5200.00000000" });
    // A failure after the audit insert rolls the audit row back with the adjustment.
    await database.client.query(
      `CREATE FUNCTION public.test_fail_adjustment_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'FORCED_AFTER_AUDIT'; END $$`,
      [],
    );
    await database.client.query(
      `CREATE TRIGGER test_fail_adjustment_outbox BEFORE INSERT ON outbox_messages
         FOR EACH ROW WHEN (NEW.event_type='AdminFundedBalanceAdjusted')
         EXECUTE FUNCTION public.test_fail_adjustment_outbox()`,
      [],
    );
    try {
      await expect(
        service.setBalance(await command("5000.00000000", "5100.00000000")),
      ).rejects.toThrow("FORCED_AFTER_AUDIT");
    } finally {
      await database.client.query(
        "DROP TRIGGER test_fail_adjustment_outbox ON outbox_messages",
        [],
      );
      await database.client.query("DROP FUNCTION public.test_fail_adjustment_outbox()", []);
    }
    expect(await auditRows()).toHaveLength(2);
    expect(
      (
        await database.client.query(
          "SELECT balance::text AS balance,(SELECT count(*)::int FROM balance_adjustments) AS adjustments FROM trading_accounts WHERE id=$1",
          [tradingAccountId],
        )
      ).rows[0],
    ).toEqual({ balance: "5100.00000000", adjustments: 2 });
    expect(
      (
        await database.client.query(
          `SELECT sum(CASE direction WHEN 'DEBIT' THEN amount ELSE -amount END)::text AS net
      FROM ledger_entries e JOIN ledger_transactions t ON t.id=e.ledger_transaction_id WHERE t.transaction_type='ADMIN_FORCE_BALANCE_ADJUSTMENT'`,
          [],
        )
      ).rows[0]?.["net"],
    ).toBe("0.00000000");
    // A later, explicitly synthetic trading fixture has genuine nonflat shape.
    // Replay must load its current complete projection rather than restoring the
    // adjustment's old flat balance/equity/margin or stale risk timestamp.
    const position = randomUUID();
    await seedVerifiedCalendarFixture(database);
    await database.client.query(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
      VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [position, tradingAccountId, FIRST_REQUEST_AT],
    );
    await database.client.query(
      `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,executed_at,created_at,required_margin)
      VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,$4,$4,100)`,
      [randomUUID(), tradingAccountId, position, FIRST_REQUEST_AT],
    );
    await queryBalanceFixture(
      database,
      tradingAccountId,
      "UPDATE trading_accounts SET balance=5150,equity_snapshot=5140,floating_pnl_snapshot=-10,used_margin_snapshot=100,realized_pnl_snapshot=350,version=version+1 WHERE id=$1",
      [tradingAccountId],
    );
    expect(await service.setBalance(firstCommand)).toMatchObject({
      after: "5200.00000000",
      replay: true,
    });
    expect(hot).toMatchObject({
      balance: "5150.00000000",
      equitySnapshot: "5140.00000000",
      floatingPnlSnapshot: "-10.00000000",
      usedMarginSnapshot: "100.00000000",
      realizedPnlSnapshot: "350.00000000",
      status: "ACTIVE",
      lockReason: null,
      riskAsOf: null,
      positions: [{ id: position }],
    });
    const currentVersion = (
      await database.client.query<{ version: string }>(
        "SELECT version::text FROM trading_accounts WHERE id=$1",
        [tradingAccountId],
      )
    ).rows[0]!.version;
    expect(hot.version).toBe(BigInt(currentVersion));
  });

  /** C3: a shared risk hold created inside its own account-locked transaction. */
  async function hold(open?: (client: { query: DatabaseClient["query"] }) => Promise<void>) {
    const holdId = randomUUID();
    const insert = (executor: Parameters<typeof insertAccountRiskHold>[0]) =>
      insertAccountRiskHold(executor, {
        id: holdId,
        tradingAccountId,
        holdKind: "EPOCH_SUPERSEDED_BREACH",
        sourceKey: `${tradingAccountId}:hold-${holdId}`,
        continuityEpochId: null,
        affectedFrom: FIRST_REQUEST_AT,
        affectedUntil: null,
        evidence: { kind: "EPOCH_SUPERSEDED_BREACH", fixture: holdId },
        createdAt: FIRST_REQUEST_AT,
      });
    if (open === undefined) {
      await withTransaction(database.client.pool, insert);
      return holdId;
    }
    const client = await database.client.pool.connect();
    try {
      await client.query("BEGIN");
      await insert(client);
      // While the hold transaction is uncommitted it holds the account lock.
      await open(client);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    return holdId;
  }

  async function debits() {
    return (
      await database.client.query<{ balance: string; paid: number }>(
        `SELECT balance::text,(SELECT count(*)::int FROM payout_requests WHERE status='PAID') AS paid
           FROM trading_accounts WHERE id=$1`,
        [tradingAccountId],
      )
    ).rows[0];
  }

  it("refuses payout request, review progress and the final debit under a pending risk hold", async () => {
    const approved = await request("hold-before-processing");
    let current = await payouts.transition({
      payoutId: approved.id,
      expectedVersion: BigInt(approved.version),
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Evidence review started",
      at: FIRST_REQUEST_AT,
    });
    current = await payouts.transition({
      payoutId: approved.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("APPROVE"),
      action: "APPROVE",
      reason: "Evidence verified",
      at: FIRST_REQUEST_AT,
    });
    current = await payouts.transition({
      payoutId: approved.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("MARK_PROCESSING"),
      action: "MARK_PROCESSING",
      reason: "Provider transfer accepted",
      at: FIRST_REQUEST_AT,
    });
    const before = await debits();
    await hold();
    await expect(
      payouts.markPaid({
        payoutId: approved.id,
        expectedVersion: BigInt(current.version),
        adminId: PAYER_ID,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`provider-${approved.id}`),
        providerIdempotencyKey: `provider-key-${approved.id}`,
        assetQuantity: approved.traderNetAmount ?? "",
        at: FIRST_REQUEST_AT,
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });
    expect(await debits()).toEqual(before);
    await expect(request("hold-new-request")).rejects.toMatchObject({
      code: "ACCOUNT_RISK_HOLD_PENDING",
    });
    expect(await debits()).toEqual(before);
  });

  it("refuses review progress after a hold commits between request and review", async () => {
    const requested = await request("hold-before-review");
    await hold();
    await expect(
      payouts.transition({
        payoutId: requested.id,
        expectedVersion: BigInt(requested.version),
        adminId: dutyAdmin("START_REVIEW"),
        action: "START_REVIEW",
        reason: "Evidence review started",
        at: FIRST_REQUEST_AT,
      }),
    ).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });
    // Cancellation (and its unlock) remains available; it grants nothing.
    await expect(
      payouts.transition({
        payoutId: requested.id,
        expectedVersion: BigInt(requested.version),
        adminId: dutyAdmin("CANCEL"),
        action: "CANCEL",
        reason: "Cancelled pending risk review",
        at: FIRST_REQUEST_AT,
      }),
    ).resolves.toMatchObject({ status: "CANCELLED" });
  });

  it("serializes a payout request racing a hold insertion and never pays past the hold", async () => {
    let started!: Promise<unknown>;
    await hold(async () => {
      // The payout transaction must wait for the account lock the hold transaction holds.
      started = request("race-request").then(
        () => "PAYOUT_CREATED",
        (error: { code?: string }) => error.code ?? "UNKNOWN",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(await started).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(
      (await database.client.query("SELECT count(*)::int AS n FROM payout_requests", [])).rows,
    ).toEqual([{ n: 0 }]);
  });

  it("serializes a final debit racing a hold insertion", async () => {
    const payout = await request("race-finalize");
    let current = await payouts.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(payout.version),
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Evidence review started",
      at: FIRST_REQUEST_AT,
    });
    for (const action of ["APPROVE", "MARK_PROCESSING"] as const)
      current = await payouts.transition({
        payoutId: payout.id,
        expectedVersion: BigInt(current.version),
        adminId: dutyAdmin(action),
        action,
        reason: "Evidence verified",
        at: FIRST_REQUEST_AT,
      });
    const before = await debits();
    let finalized!: Promise<unknown>;
    await hold(async () => {
      finalized = payouts
        .markPaid({
          payoutId: payout.id,
          expectedVersion: BigInt(current.version),
          adminId: PAYER_ID,
          provider: "MANUAL_FIRM_WALLET",
          providerReference: txRef(`provider-${payout.id}`),
          providerIdempotencyKey: `provider-key-${payout.id}`,
          assetQuantity: payout.traderNetAmount ?? "",
          at: FIRST_REQUEST_AT,
        })
        .then(
          () => "PAID",
          (error: { code?: string }) => error.code ?? "UNKNOWN",
        );
      await new Promise((resolve) => setTimeout(resolve, 250));
    });
    expect(await finalized).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(await debits()).toEqual(before);
  });

  it("waits for Engine continuity proof after recent exposure, then pays normally", async () => {
    const epochId = randomUUID();
    await database.client.query(
      `INSERT INTO engine_risk_continuity_epochs(id,engine_instance_id,status,predecessor_state,
         opened_at,evidence_complete_through,checkpointed_at,bootstrap_held_account_count)
       VALUES($1,'payout-engine','OPEN','NONE_BOOTSTRAP',clock_timestamp(),clock_timestamp(),
              clock_timestamp(),0)`,
      [epochId],
    );
    // The seed's settlement balance mutation is newer than the open tenure's proven horizon.
    await expect(request("continuity-unproven")).rejects.toMatchObject({
      code: "ACCOUNT_RISK_CONTINUITY_UNPROVEN",
    });
    await database.client.query(
      `UPDATE engine_risk_continuity_epochs
          SET evidence_complete_through=clock_timestamp() + interval '2 minutes',
              checkpointed_at=clock_timestamp(),version=version+1 WHERE id=$1`,
      [epochId],
    );
    const payout = await request("continuity-proven");
    await expect(pay(payout, FIRST_REQUEST_AT)).resolves.toMatchObject({ status: "PAID" });
  });
  /** F-01/F-02/P-02: a holding risk flag naming the payout's user, as subject or related user. */
  async function holdingFlag(key: string, asRelated = false) {
    const otherUserId = randomUUID();
    if (asRelated)
      await database.client.query(
        `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
         VALUES($1,550099,'linked@example.test','linked@example.test','ACTIVE',$2,$2)`,
        [otherUserId, FIRST_REQUEST_AT],
      );
    return (
      await recordRiskFlag(database.client, {
        flagType: "LINKED_CAPITAL_LIMIT",
        detector: "IDENTITY_LINKAGE",
        dedupeKey: `gate-test:${key}`,
        subjectUserId: asRelated ? otherUserId : USER_ID,
        relatedUserIds: asRelated ? [USER_ID] : [],
        score: 100,
        holdsPayouts: true,
        evidence: { fixture: key },
        detectedAt: FIRST_REQUEST_AT,
      })
    ).id;
  }

  async function clearFlag(flagId: string) {
    await database.client.query(
      `UPDATE risk_flags SET status='CLEARED',reviewed_by_admin_id=$2,
              review_reason='Reviewed the evidence; no linked funded capital.',
              reviewed_at=$3,version=version+1 WHERE id=$1`,
      [flagId, ADMIN_ID, FIRST_REQUEST_AT],
    );
  }

  it("F-01: a holding risk flag refuses approval, processing and payment until an admin clears it", async () => {
    const requested = await request("flag-gate");
    const step = (
      current: { readonly id: string; readonly version: bigint | string },
      action: "START_REVIEW" | "APPROVE" | "MARK_PROCESSING",
    ) =>
      payouts.transition({
        payoutId: current.id,
        expectedVersion: BigInt(current.version),
        adminId: dutyAdmin(action),
        action,
        reason: "Evidence verified",
        at: FIRST_REQUEST_AT,
      });
    // Starting a review stays possible while a flag is open.
    const beforeReview = await holdingFlag("before-review");
    let current = await step(requested, "START_REVIEW");
    await expect(step(current, "APPROVE")).rejects.toMatchObject({ code: "PAYOUT_RISK_FLAG_HOLD" });
    await clearFlag(beforeReview);
    current = await step(current, "APPROVE");
    const related = await holdingFlag("before-processing", true);
    await expect(step(current, "MARK_PROCESSING")).rejects.toMatchObject({
      code: "PAYOUT_RISK_FLAG_HOLD",
      flagIds: [related],
    });
    await clearFlag(related);
    current = await step(current, "MARK_PROCESSING");
    const beforePaid = await holdingFlag("before-paid");
    const before = await debits();
    const paid = () =>
      payouts.markPaid({
        payoutId: current.id,
        expectedVersion: BigInt(current.version),
        adminId: PAYER_ID,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`provider-${current.id}`),
        providerIdempotencyKey: `provider-key-${current.id}`,
        assetQuantity: current.traderNetAmount ?? "",
        at: FIRST_REQUEST_AT,
      });
    await expect(paid()).rejects.toMatchObject({ code: "PAYOUT_RISK_FLAG_HOLD" });
    expect(await debits()).toEqual(before);
    await clearFlag(beforePaid);
    await expect(paid()).resolves.toMatchObject({ status: "PAID" });
  });

  it("F-01: rejection and cancellation stay available under a holding risk flag", async () => {
    const rejected = await request("flag-reject");
    const review = await payouts.transition({
      payoutId: rejected.id,
      expectedVersion: BigInt(rejected.version),
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Evidence review started",
      at: FIRST_REQUEST_AT,
    });
    await holdingFlag("reject");
    await expect(
      payouts.transition({
        payoutId: review.id,
        expectedVersion: BigInt(review.version),
        adminId: dutyAdmin("REJECT"),
        action: "REJECT",
        reason: "Rejected after fraud review",
        at: FIRST_REQUEST_AT,
      }),
    ).resolves.toMatchObject({ status: "REJECTED" });
    const cancelled = await request("flag-cancel", new Date(FIRST_REQUEST_AT.getTime() + 1_000));
    await expect(
      payouts.transition({
        payoutId: cancelled.id,
        expectedVersion: BigInt(cancelled.version),
        adminId: dutyAdmin("CANCEL"),
        action: "CANCEL",
        reason: "Cancelled after fraud review",
        at: FIRST_REQUEST_AT,
      }),
    ).resolves.toMatchObject({ status: "CANCELLED" });
  });

  it("P-01: refuses one admin account holding two of review, approval and payment", async () => {
    const at = new Date("2026-09-16T09:00:00.000Z");
    const denied = "PAYOUT_SEPARATION_OF_DUTIES_PERMISSION_DENIED";
    const step = (
      payout: { id: string; version: string | bigint },
      adminId: string,
      action: "START_REVIEW" | "APPROVE" | "MARK_PROCESSING",
    ) =>
      payouts.transition({
        payoutId: payout.id,
        expectedVersion: BigInt(payout.version),
        adminId,
        action,
        reason: "Separation of duties",
        at,
      });
    const paid = (
      payout: { id: string; version: string | bigint; traderNetAmount: string | null },
      adminId: string,
    ) =>
      payouts.markPaid({
        payoutId: payout.id,
        expectedVersion: BigInt(payout.version),
        adminId,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`sod-${payout.id}`),
        providerIdempotencyKey: `sod-key-${payout.id}`,
        assetQuantity: payout.traderNetAmount ?? "",
        at,
      });
    const reviewed = await step(await request("sod-service"), ADMIN_ID, "START_REVIEW");
    await expect(step(reviewed, ADMIN_ID, "APPROVE")).rejects.toThrow(denied);
    const approved = await step(reviewed, APPROVER_ID, "APPROVE");
    for (const admin of [ADMIN_ID, APPROVER_ID]) {
      await expect(step(approved, admin, "MARK_PROCESSING")).rejects.toThrow(denied);
    }
    const processing = await step(approved, PAYER_ID, "MARK_PROCESSING");
    for (const admin of [ADMIN_ID, APPROVER_ID]) {
      await expect(paid(processing, admin)).rejects.toThrow(denied);
    }
    // D-23: no dual-approval threshold, so one distinct approver suffices.
    expect((await paid(processing, PAYER_ID)).status).toBe("PAID");
    const duties = await database.client.query<{ to_status: string; actor_id: string }>(
      `SELECT to_status,actor_id::text FROM payout_status_events
        WHERE payout_id=$1 AND actor_type='ADMIN' ORDER BY created_at,to_status`,
      [processing.id],
    );
    expect(Object.fromEntries(duties.rows.map((row) => [row.to_status, row.actor_id]))).toEqual({
      UNDER_REVIEW: ADMIN_ID,
      APPROVED: APPROVER_ID,
      PROCESSING: PAYER_ID,
      PAID: PAYER_ID,
    });
  });

  it("P-01: the database rejects direct SQL that skips, forges or rewrites duty evidence", async () => {
    const at = new Date("2026-09-16T09:00:00.000Z");
    const reviewed = await payouts.transition({
      payoutId: (await request("sod-sql")).id,
      expectedVersion: 0n,
      adminId: ADMIN_ID,
      action: "START_REVIEW",
      reason: "Separation of duties",
      at,
    });
    const event = (actorId: string) =>
      `INSERT INTO payout_status_events(id,payout_id,from_status,to_status,actor_type,actor_id,reason,created_at)
       VALUES (gen_random_uuid(),$1,'UNDER_REVIEW','APPROVED','ADMIN','${actorId}','bypass',now())`;
    const approve = "UPDATE payout_requests SET status='APPROVED',approved_at=now() WHERE id=$1";
    const attempts: readonly (readonly [label: string, statements: readonly string[]])[] = [
      ["status change with no approval event", [approve]],
      ["approval event forged for the reviewer", [approve, event(ADMIN_ID)]],
      ["approval event naming a non-admin actor", [approve, event(USER_ID)]],
      [
        "payout inserted already paid",
        [
          `INSERT INTO payout_requests SELECT (jsonb_populate_record(NULL::payout_requests,
             to_jsonb(r) || jsonb_build_object('id',gen_random_uuid(),'public_payout_id','PAYOUT-BYPASS',
               'idempotency_key','bypass','status','PAID','paid_at',now()))).*
             FROM payout_requests r WHERE id=$1`,
        ],
      ],
    ];
    for (const [label, statements] of attempts) {
      await expect(
        withTransaction(database.client.pool, async (transaction) => {
          for (const statement of statements) await transaction.query(statement, [reviewed.id]);
        }),
        label,
      ).rejects.toThrow("PAYOUT_SEPARATION_OF_DUTIES");
    }
    for (const statement of [
      `UPDATE payout_status_events SET actor_id='${APPROVER_ID}' WHERE payout_id=$1`,
      "DELETE FROM payout_status_events WHERE payout_id=$1",
    ]) {
      await expect(database.client.query(statement, [reviewed.id])).rejects.toThrow(
        "PAYOUT_STATUS_EVENTS_IMMUTABLE",
      );
    }
    const state = await database.client.query<{ status: string; events: number; payouts: number }>(
      `SELECT status,
              (SELECT count(*)::int FROM payout_status_events WHERE payout_id=$1) AS events,
              (SELECT count(*)::int FROM payout_requests) AS payouts
         FROM payout_requests WHERE id=$1`,
      [reviewed.id],
    );
    expect(state.rows).toEqual([{ status: "UNDER_REVIEW", events: 2, payouts: 1 }]);
  });
});
