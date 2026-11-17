import { NowPaymentsTestRig, testPaymentPolicy } from "../commerce/testing/nowpayments-test-rig.js";
import { deployRollingCatalog } from "../commerce/testing/payment-test-database.js";
/**
 * PV-ROLLING-MODEL-002 Phase 5 concurrency matrix (RACE-1 .. RACE-13, design section 7.1).
 *
 * Every race proves its overlap before it releases anything: a blocker connection holds the contended
 * row lock, the contenders start un-awaited, and the test polls `pg_stat_activity` until the required
 * number of backends wait on a Lock (5 s, then fail). No sleep is used as a synchronizer. The final
 * durable state is asserted (rows, money to 8 dp, versions) for every race.
 *
 * Rolling grants use the real database clock (the billing-period guard requires `activated_at` within
 * real time), so `setDatabaseRiskClock` is never used here. Expired coverage is planted by shifting the
 * subscription and its periods back with the user triggers of those two tables off in the disposable
 * database; every grant, hold and release itself runs through the real writers and guards.
 */
import { randomUUID } from "node:crypto";
import { processDueLifecycle, withTransaction } from "@propfirm/database";
import { type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import {
  MockPaymentProvider,
  PaymentProviderError,
  type PaymentInvoice,
} from "@propfirm/providers";
import { type Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "../affiliates/affiliate-attribution-service.js";
import { AffiliateCommissionService } from "../affiliates/affiliate-commission-service.js";
import { AffiliateDiscountService } from "../affiliates/affiliate-discount-service.js";
import { AffiliateOverrideService } from "../affiliates/affiliate-override-service.js";
import { AffiliateWithdrawalService } from "../affiliates/affiliate-withdrawal-service.js";
import {
  openFactoryDatabase,
  seedAdmin,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAdmin,
  type SeededAffiliate,
} from "../affiliates/affiliate-test-fixtures.js";
import { CreateChallengeUseCase } from "../challenges/application/index.js";
import {
  DrizzleChallengeLifecyclePersistence,
  DrizzleChallengeRiskBootstrap,
  UtcEvaluationTradingDay,
} from "../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { DrizzleActiveChallengeRuleResolver } from "../commerce/infrastructure/drizzle-active-challenge-rule-resolver.js";
import { DrizzleCommercePersistence } from "../commerce/infrastructure/drizzle-commerce-persistence.js";
import { DrizzlePaymentPersistence } from "../commerce/infrastructure/drizzle-payment-persistence.js";
import { BillingRouter } from "./billing-router.js";
import { InitiateBillingPayment } from "./initiate-billing-payment.js";
import { RollingBillingService } from "./rolling-billing-service.js";
import { LegacyBillingRetirement } from "./legacy-billing-retirement.js";

const WEEK_HOURS = 168;
const WALLET = "TSRCTF8khRSFmBwC7aWuYNnLTS7S2gcBYB";
const destination = {
  asset: "USDT" as const,
  network: "TRC20",
  wallet: WALLET,
  confirmWallet: WALLET,
};

/** Real clock plus a movable offset (late-transfer cases move it after the invoice is created). */
class OffsetClock implements Clock {
  offsetMs = 0;
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
}

interface Blocker {
  readonly pid: number;
  query(sql: string, params?: readonly unknown[]): Promise<unknown>;
  release(end?: "COMMIT" | "ROLLBACK"): Promise<void>;
}

interface Account {
  readonly userId: string;
  readonly subscriptionId: string;
  readonly lifecycleId: string;
  readonly obligationId: string;
}

interface DueRenewal {
  readonly obligationId: string;
  readonly paymentId: string;
  readonly invoice: PaymentInvoice;
}

describe("rolling billing concurrency matrix (RACE-1..13)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  const clock = new OffsetClock();
  let provider: MockPaymentProvider;
  let rolling: RollingBillingService;
  let payments: DrizzlePaymentPersistence;
  let initiation: InitiateBillingPayment;
  let settlement: NowPaymentsTestRig;
  let productId: string;
  const attribution = new AffiliateAttributionService();
  const commission = new AffiliateCommissionService();
  let overrides: AffiliateOverrideService;
  let discounts: AffiliateDiscountService;
  let withdrawals: AffiliateWithdrawalService;
  let serial = 0;

  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ) => db.client.query<T>(sql, [...params]);
  const row = async <T extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<T> => {
    const found = (await q<T>(sql, params)).rows[0];
    if (found === undefined) throw new Error(`ROW_EXPECTED: ${sql.slice(0, 80)}`);
    return found;
  };
  const audited = async (action: string) => ({
    adminId: admin.adminId,
    auditEventId: await admin.audit(action),
  });

  beforeAll(async () => {
    db = await openFactoryDatabase();
    // The deployed catalog (P0-7): production never sells from the pre-flip 9..99 rows.
    await deployRollingCatalog(db);
    admin = await seedAdmin(db, new Date());
    await q("UPDATE challenge_model_rule_versions SET effective_at=$1 WHERE status='ACTIVE'", [
      new Date("2026-01-01T00:00:00Z"),
    ]);
    const creation = new CreateChallengeUseCase(
      new DrizzleChallengeLifecyclePersistence(db.client),
      new DrizzleChallengeRiskBootstrap(),
      new UtcEvaluationTradingDay(),
      clock,
      { generate: randomUUID },
    );
    const commerce = new DrizzleCommercePersistence(db.client);
    const orders = new CreateChallengeOrderUseCase(
      commerce,
      creation,
      new DrizzleActiveChallengeRuleResolver(db.client),
      clock,
      { generate: randomUUID },
    );
    const fulfillment = new FulfillPaidChallengeOrderUseCase(commerce, creation, clock);
    discounts = new AffiliateDiscountService(db.client);
    overrides = new AffiliateOverrideService(db.client);
    withdrawals = new AffiliateWithdrawalService(db.client);
    rolling = new RollingBillingService({
      database: db.client,
      clock,
      orders,
      fulfillment,
      attribution,
      commission,
      discounts,
    });
    const router = new BillingRouter(new LegacyBillingRetirement(db.client, clock), rolling);
    payments = new DrizzlePaymentPersistence(db.client, router);
    provider = new MockPaymentProvider({ clock });
    initiation = new InitiateBillingPayment(router, payments, provider, testPaymentPolicy());
    settlement = new NowPaymentsTestRig({
      persistence: payments,
      provider,
      fulfillment: fulfillment,
      clock: clock,
      billing: router,
    });
    productId = (
      await row<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type='ONE_STEP' AND account_size=10000 AND status='ACTIVE'",
      )
    ).id;
  }, 120_000);

  afterEach(() => {
    clock.offsetMs = 0;
  });

  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  // ---------------------------------------------------------------------------------------------
  // Barrier: blocker holds the contended lock, contenders start un-awaited, both wait on a Lock
  // ---------------------------------------------------------------------------------------------

  async function hold(sql: string, params: readonly unknown[]): Promise<Blocker> {
    const client = await db.client.pool.connect();
    try {
      await client.query("BEGIN");
      const pid = Number(
        (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid,
      );
      await client.query(sql, [...params]);
      return {
        pid,
        query: (statement, values = []) => client.query(statement, [...values]),
        release: async (end = "COMMIT") => {
          try {
            await client.query(end);
          } finally {
            client.release();
          }
        },
      };
    } catch (error) {
      client.release(true);
      throw error;
    }
  }

  async function waitForLockWaiters(blockerPid: number, minimum: number): Promise<void> {
    const limit = Date.now() + 5000;
    for (;;) {
      const seen = Number(
        (
          await row<{ n: string }>(
            `SELECT count(*)::text AS n FROM pg_stat_activity
              WHERE datname = current_database() AND pid NOT IN ($1, pg_backend_pid())
                AND wait_event_type = 'Lock' AND state = 'active'`,
            [blockerPid],
          )
        ).n,
      );
      if (seen >= minimum) return;
      if (Date.now() > limit) throw new Error(`NO_LOCK_WAIT_OBSERVED:${seen}/${minimum}`);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Starts every contender un-awaited, waits until `waiters` of them wait on a Lock, then releases. */
  async function race(
    blocker: Blocker,
    contenders: readonly (() => Promise<unknown>)[],
    options: { waiters?: number; whileHeld?: (held: Blocker) => Promise<unknown> } = {},
  ): Promise<PromiseSettledResult<unknown>[]> {
    const settled = Promise.allSettled(contenders.map((start) => start()));
    try {
      await waitForLockWaiters(blocker.pid, options.waiters ?? contenders.length);
      if (options.whileHeld !== undefined) await options.whileHeld(blocker);
    } catch (error) {
      await blocker.release("ROLLBACK");
      await settled;
      throw error;
    }
    await blocker.release("COMMIT");
    return settled;
  }

  const lockSubscription = (subscriptionId: string) =>
    hold("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE", [subscriptionId]);
  const lockLifecycle = (lifecycleId: string) =>
    hold("SELECT id FROM account_lifecycles WHERE id=$1 FOR UPDATE", [lifecycleId]);
  const lockProgress = (affiliateId: string) =>
    hold("SELECT affiliate_id FROM affiliate_renewal_progress WHERE affiliate_id=$1 FOR UPDATE", [
      affiliateId,
    ]);
  const lockCode = (codeId: string) =>
    hold("SELECT id FROM affiliate_codes WHERE id=$1 FOR UPDATE", [codeId]);

  const fulfilled = <T>(result: PromiseSettledResult<T>): T => {
    if (result.status !== "fulfilled")
      throw new Error(`UNEXPECTED_REJECTION: ${String(result.reason)}`);
    return result.value;
  };
  const rejectionCode = (result: PromiseSettledResult<unknown>): string => {
    if (result.status !== "rejected") return "";
    const reason: unknown = result.reason;
    if (typeof reason === "object" && reason !== null && "code" in reason)
      return String(reason.code);
    return reason instanceof Error ? reason.message : String(reason);
  };
  const refusal = (value: unknown): string => {
    const reason = (value as { reason?: unknown }).reason;
    return typeof reason === "string" ? reason : JSON.stringify(reason ?? null);
  };

  // ---------------------------------------------------------------------------------------------
  // Fixtures (all through the real services)
  // ---------------------------------------------------------------------------------------------

  async function invoiceFor(userId: string, obligationId: string): Promise<DueRenewal> {
    const created = await initiation.execute({
      userId,
      obligationId,
      idempotencyKey: randomUUID(),
    });
    const payment = await payments.getPaymentByPublicId(created.paymentId);
    return {
      obligationId,
      paymentId: payment.id,
      invoice: await provider.getInvoice(payment.providerReference!),
    };
  }

  /** True when the evidence was applied to its known payment (whatever the locked decision was). */
  const complete = async (
    invoice: PaymentInvoice,
    trigger: "SCHEDULED" | "CALLBACK" | "ADMIN" = "SCHEDULED",
  ) => {
    const applied = await settlement.apply({
      invoice: { ...invoice, status: "completed", receivedAmount: "0.001" },
      trigger,
    });
    return applied.paymentId.length > 0;
  };

  const callbackFor = (invoice: PaymentInvoice) =>
    settlement.deliver({ ...invoice, status: "completed", receivedAmount: "0.001" });

  async function obligationByKey(userId: string, kind: string, key: string) {
    return row<{ id: string; subscription_id: string; state: string }>(
      "SELECT id, subscription_id, state FROM billing_obligations WHERE idempotency_key=$1",
      [`${userId}:${kind}:${key}`],
    );
  }

  /** PURCHASE of `weeks` -> invoice -> completed: an OPEN lifecycle with the evaluation account. */
  async function newAccount(weeks = 1, affiliateCode?: string): Promise<Account> {
    const userId = await seedUser(db, new Date());
    const key = randomUUID();
    const issued = await rolling.issue({
      userId,
      kind: "PURCHASE",
      productId,
      weeks,
      idempotencyKey: key,
      ...(affiliateCode === undefined ? {} : { affiliateCode }),
    });
    expect(issued.outcome).toBe("ISSUED");
    const obligation = await obligationByKey(userId, "PURCHASE", key);
    const due = await invoiceFor(userId, obligation.id);
    expect(await complete(due.invoice)).toBe(true);
    const lifecycle = await row<{ id: string }>(
      `SELECT l.id FROM account_lifecycles l
         JOIN weekly_subscriptions s ON s.evaluation_challenge_id = l.challenge_id
        WHERE s.id=$1`,
      [obligation.subscription_id],
    );
    return {
      userId,
      subscriptionId: obligation.subscription_id,
      lifecycleId: lifecycle.id,
      obligationId: obligation.id,
    };
  }

  /** An ISSUED renewal obligation with its provider invoice (the buyer has not paid yet). */
  async function dueRenewal(
    account: Account,
    weeks: number,
    extra: { affiliateCode?: string; key?: string } = {},
  ): Promise<DueRenewal> {
    const key = extra.key ?? randomUUID();
    const result = await rolling.issue({
      userId: account.userId,
      kind: "RENEWAL",
      subscriptionId: account.subscriptionId,
      weeks,
      idempotencyKey: key,
      ...(extra.affiliateCode === undefined ? {} : { affiliateCode: extra.affiliateCode }),
    });
    if (result.outcome !== "ISSUED") throw new Error(`ISSUE_REFUSED:${refusal(result)}`);
    const obligation = await obligationByKey(account.userId, "RENEWAL", key);
    return invoiceFor(account.userId, obligation.id);
  }

  /** Moves coverage back by `hours` (subscription and periods together; disposable database only). */
  async function rewind(
    subscriptionId: string,
    hours: number,
    ageLifecycle = false,
  ): Promise<void> {
    await q("ALTER TABLE weekly_subscriptions DISABLE TRIGGER USER");
    await q("ALTER TABLE billing_periods DISABLE TRIGGER USER");
    await q("ALTER TABLE account_lifecycles DISABLE TRIGGER USER");
    try {
      await q(
        `UPDATE weekly_subscriptions
            SET paid_through = paid_through - make_interval(hours => $2),
                activated_at = activated_at - make_interval(hours => $2)
          WHERE id=$1`,
        [subscriptionId, hours],
      );
      if (ageLifecycle)
        await q(
          `UPDATE account_lifecycles
              SET activated_at = activated_at - make_interval(hours => $2),
                  last_qualifying_activity_at = last_qualifying_activity_at - make_interval(hours => $2),
                  inactivity_deadline_at = inactivity_deadline_at - make_interval(hours => $2)
            WHERE challenge_id = (SELECT evaluation_challenge_id FROM weekly_subscriptions WHERE id=$1)`,
          [subscriptionId, hours],
        );
      await q(
        `UPDATE billing_periods
            SET period_start = period_start - make_interval(hours => $2),
                period_end = period_end - make_interval(hours => $2),
                activated_at = activated_at - make_interval(hours => $2),
                previous_paid_through = previous_paid_through - make_interval(hours => $2)
          WHERE subscription_id=$1`,
        [subscriptionId, hours],
      );
    } finally {
      await q("ALTER TABLE account_lifecycles ENABLE TRIGGER USER");
      await q("ALTER TABLE billing_periods ENABLE TRIGGER USER");
      await q("ALTER TABLE weekly_subscriptions ENABLE TRIGGER USER");
    }
  }

  const paidThrough = async (subscriptionId: string) =>
    (
      await row<{ at: string }>(
        "SELECT paid_through::text AS at FROM weekly_subscriptions WHERE id=$1",
        [subscriptionId],
      )
    ).at;
  const hoursAfter = async (instant: string, hours: number) =>
    (
      await row<{ at: string }>(
        "SELECT ($1::timestamptz + make_interval(hours => $2))::text AS at",
        [instant, hours],
      )
    ).at;
  const periods = (subscriptionId: string) =>
    q<{
      id: string;
      kind: string;
      purchased_weeks: number;
      obligation_id: string;
      period_start: string;
      period_end: string;
      activated_at: string;
    }>(
      `SELECT id, kind, purchased_weeks, obligation_id, period_start::text, period_end::text, activated_at::text
         FROM billing_periods WHERE subscription_id=$1 ORDER BY period_start`,
      [subscriptionId],
    ).then((result) => result.rows);
  const receiptsOf = (paymentId: string) =>
    q<{ key: string; type: string; entries: string }>(
      `SELECT t.idempotency_key AS key, t.transaction_type AS type,
              string_agg(e.direction || ':' || e.ledger_scope || ':' || e.amount::text, ',' ORDER BY e.direction) AS entries
         FROM ledger_transactions t JOIN ledger_entries e ON e.ledger_transaction_id = t.id
        WHERE t.source_id = $1 GROUP BY t.id ORDER BY t.idempotency_key`,
      [paymentId],
    ).then((result) => result.rows);
  const obligationRow = (obligationId: string) =>
    row<{
      state: string;
      review_reason: string | null;
      amount: string;
      discount_amount: string;
      commission_basis: string;
      override_state: string;
      override_version_id: string | null;
      override_rate: string | null;
      discount_source: string;
      affiliate_discount_version_id: string | null;
      invoice_issued_at: string | null;
      invoice_valid_until: string | null;
    }>(
      `SELECT state, review_reason, amount::text, discount_amount::text, commission_basis::text,
              override_state, override_version_id, override_rate::text, discount_source,
              affiliate_discount_version_id, invoice_issued_at::text, invoice_valid_until::text
         FROM billing_obligations WHERE id=$1`,
      [obligationId],
    );
  const paymentRow = (paymentId: string) =>
    row<{ status: string; manual_review_reason: string | null }>(
      "SELECT status, manual_review_reason FROM payments WHERE id=$1",
      [paymentId],
    );
  const outboxFor = (obligationId: string, type?: string) =>
    q<{ event_type: string; aggregate_type: string }>(
      `SELECT event_type, aggregate_type FROM outbox_messages
        WHERE payload->>'obligationId' = $1 AND ($2::text IS NULL OR event_type = $2)`,
      [obligationId, type ?? null],
    ).then((result) => result.rows);
  const holdsOf = (lifecycleId: string) =>
    q<{
      id: string;
      reason: string;
      status: string;
      release_actor_type: string | null;
      release_operation_id: string | null;
      created_at: string;
      version: string;
    }>(
      `SELECT id, reason, status, release_actor_type, release_operation_id, created_at::text, version::text
         FROM account_lifecycle_holds WHERE lifecycle_id=$1 ORDER BY created_at`,
      [lifecycleId],
    ).then((result) => result.rows);
  const intentsOf = (lifecycleId: string) =>
    q<{ cause: string; state: string }>(
      "SELECT cause, state FROM account_liquidation_intents WHERE lifecycle_id=$1",
      [lifecycleId],
    ).then((result) => result.rows);
  const lifecycleState = async (lifecycleId: string) =>
    (
      await row<{ state: string }>("SELECT state FROM account_lifecycles WHERE id=$1", [
        lifecycleId,
      ])
    ).state;
  const progressOf = (affiliateId: string) =>
    row<{ lifetime_renewals: string; recognized: string; reserved: string }>(
      `SELECT lifetime_renewals::text, commission_recognized::text AS recognized,
              withdrawal_reserved::text AS reserved
         FROM affiliate_renewal_progress WHERE affiliate_id=$1`,
      [affiliateId],
    );
  const commissionEvents = (paymentId: string) =>
    q<{
      count_before: string;
      count_after: string;
      tier_before: number;
      effective_rate: string;
      basis: string;
      commission_amount: string;
      expected_amount: string;
    }>(
      `SELECT count_before::text, count_after::text, tier_before, effective_rate::text, basis::text,
              commission_amount::text, round(basis * effective_rate / 100, 8)::text AS expected_amount
         FROM affiliate_commission_events WHERE payment_id=$1 ORDER BY count_before`,
      [paymentId],
    ).then((result) => result.rows);

  async function newAffiliate(): Promise<SeededAffiliate> {
    serial += 1;
    return seedAffiliate(db, new Date(), `RACE${serial}X${Date.now() % 100000}`);
  }
  const attribute = (buyerUserId: string, affiliate: SeededAffiliate) =>
    tx((t) =>
      attribution.recordCode(t, { buyerUserId, code: affiliate.code, source: "CODE_ENTRY" }),
    );

  /** Affiliate whose progress row holds `unitPrice` x 1 week of FIRST_PURCHASE commission (40%). */
  async function affiliateWithCommission(
    unitPrice: string,
    weeks = 1,
    category: "FIRST_PURCHASE" | "ORDINARY_RENEWAL" = "FIRST_PURCHASE",
  ): Promise<SeededAffiliate> {
    const affiliate = await newAffiliate();
    const buyer = await seedUser(db, new Date());
    const period = (await attribute(buyer, affiliate)).period;
    const seeded = await seedRollingObligation(db, {
      userId: buyer,
      at: new Date(),
      weeks,
      unitPrice,
      category,
      attribution: { periodId: period.id, codeId: affiliate.codeId },
    });
    await tx((t) =>
      commission.recognizeInTransaction(t, {
        payment: { id: seeded.paymentId },
        obligation: { id: seeded.obligationId },
        now: new Date(),
        ledgerReceiptId: null,
      }),
    );
    return affiliate;
  }

  // =============================================================================================
  // RACE-1 (V03): two distinct renewals with a 48 h remainder
  // =============================================================================================

  it("RACE-1 two distinct renewals serialize on the subscription: paid_through = old + w1 + w2, two grants, two receipts", async () => {
    const account = await newAccount(1);
    await rewind(account.subscriptionId, 120); // 168 h - 120 h = 48 h remaining
    const before = await paidThrough(account.subscriptionId);
    const first = await dueRenewal(account, 1);
    const second = await dueRenewal(account, 2);

    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [
      () => complete(first.invoice),
      () => complete(second.invoice),
    ]);
    results.forEach((result) => expect(fulfilled(result)).toBe(true));

    expect(await paidThrough(account.subscriptionId)).toBe(
      await hoursAfter(before, 3 * WEEK_HOURS),
    );
    const rows = await periods(account.subscriptionId);
    expect(rows).toHaveLength(3); // INITIAL + two ADVANCE
    const advances = rows.filter((period) => period.kind === "ADVANCE");
    expect(advances).toHaveLength(2);
    expect(new Set(advances.map((period) => period.obligation_id)).size).toBe(2);
    expect(advances.map((period) => period.purchased_weeks).sort()).toEqual([1, 2]);
    // The grants are contiguous: the later one starts where the earlier one ended, from the old end.
    expect(advances[0]!.period_start).toBe(before);
    expect(advances[1]!.period_start).toBe(advances[0]!.period_end);
    for (const due of [first, second]) {
      const obligation = await obligationRow(due.obligationId);
      expect(obligation.state).toBe("SETTLED");
      const receipts = (await receiptsOf(due.paymentId)).filter(
        (entry) => entry.type === "WEEKLY_BILLING_RECEIPT",
      );
      expect(receipts).toHaveLength(1);
      expect(receipts[0]!.entries).toBe(
        `CREDIT:SUBSCRIPTION_REVENUE:${obligation.amount},DEBIT:PROVIDER_CLEARING:${obligation.amount}`,
      );
    }
  });

  it("RACE-14 settlement takes the parent and lifecycle locks before the subscription and the obligation", async () => {
    // Replaces the retired calendar lock-order cases: while another transaction holds the lifecycle,
    // a settling renewal waits on it and holds neither the subscription nor its obligation.
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    const blocker = await lockLifecycle(account.lifecycleId);
    const results = await race(blocker, [() => complete(due.invoice)], {
      whileHeld: async () => {
        const probe = await db.client.pool.connect();
        try {
          await probe.query("BEGIN");
          await probe.query("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE NOWAIT", [
            account.subscriptionId,
          ]);
          await probe.query("SELECT id FROM billing_obligations WHERE id=$1 FOR UPDATE NOWAIT", [
            due.obligationId,
          ]);
        } finally {
          await probe.query("ROLLBACK").catch(() => undefined);
          probe.release();
        }
      },
    });
    results.forEach((result) => expect(fulfilled(result)).toBe(true));
    expect((await obligationRow(due.obligationId)).state).toBe("SETTLED");
  });

  // =============================================================================================
  // RACE-2 (V05): callback + poll + retry + lost-commit replay; same key, changed weeks
  // =============================================================================================

  it("RACE-2 callback, poll and retry plus a lost-commit replay settle once: one period, receipt, commission, outbox row", async () => {
    const affiliate = await newAffiliate();
    const account = await newAccount(1);
    await attribute(account.userId, affiliate);
    const due = await dueRenewal(account, 1);
    const periodsBefore = (await periods(account.subscriptionId)).length;

    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [
      () => callbackFor(due.invoice),
      () => complete(due.invoice, "SCHEDULED"),
      () => complete(due.invoice, "ADMIN"),
    ]);
    results.forEach((result) => fulfilled(result));
    // The lost-commit replay: the same completed invoice arrives again after everything committed.
    await complete(due.invoice, "SCHEDULED");
    await callbackFor(due.invoice);

    const rows = await periods(account.subscriptionId);
    expect(rows).toHaveLength(periodsBefore + 1);
    expect(rows.filter((period) => period.obligation_id === due.obligationId)).toHaveLength(1);
    expect((await obligationRow(due.obligationId)).state).toBe("SETTLED");
    expect(
      (await receiptsOf(due.paymentId)).filter((entry) => entry.type === "WEEKLY_BILLING_RECEIPT"),
    ).toHaveLength(1);
    const events = await commissionEvents(due.paymentId);
    expect(events).toHaveLength(1);
    expect(events[0]!.commission_amount).toBe(events[0]!.expected_amount);
    expect((await progressOf(affiliate.affiliateId)).lifetime_renewals).toBe("1");
    expect(await outboxFor(due.obligationId, "SubscriptionExtended")).toHaveLength(1);
  });

  it("RACE-2b the same idempotency key with changed weeks is refused IDEMPOTENCY_CONFLICT; concurrent identical issues create one obligation", async () => {
    const account = await newAccount(1);
    const key = randomUUID();
    const request = (weeks: number) => ({
      userId: account.userId,
      kind: "RENEWAL" as const,
      subscriptionId: account.subscriptionId,
      weeks,
      idempotencyKey: key,
    });
    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [
      () => rolling.issue(request(1)),
      () => rolling.issue(request(1)),
    ]);
    const [a, b] = results.map((result) => fulfilled(result) as { outcome: string });
    expect([a!.outcome, b!.outcome]).toEqual(["ISSUED", "ISSUED"]);
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text AS n FROM billing_obligations WHERE idempotency_key=$1",
          [`${account.userId}:RENEWAL:${key}`],
        )
      ).n,
    ).toBe("1");
    await expect(rolling.issue(request(2))).rejects.toThrow("IDEMPOTENCY_CONFLICT");
    const obligation = await obligationByKey(account.userId, "RENEWAL", key);
    expect(
      (
        await row<{ weeks: number }>(
          "SELECT purchased_weeks AS weeks FROM billing_obligations WHERE id=$1",
          [obligation.id],
        )
      ).weeks,
    ).toBe(1);
  });

  // =============================================================================================
  // RACE-3 (V09): payment after expiry; the expiry hold and intent exist and survive the renewal
  // =============================================================================================

  /** An account whose paid coverage ended 72 h ago while one renewal obligation was already issued. */
  async function expiredWithDueRenewal(): Promise<{ account: Account; due: DueRenewal }> {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    await rewind(account.subscriptionId, WEEK_HOURS + 72);
    return { account, due };
  }

  it("RACE-3 renewal settlement races the sweep after expiry: hold and intent exist once, before the LATE grant, and survive it", async () => {
    const { account, due } = await expiredWithDueRenewal();
    const blocker = await lockLifecycle(account.lifecycleId);
    const results = await race(blocker, [
      () => complete(due.invoice),
      () => processDueLifecycle(db.client.pool, account.lifecycleId),
    ]);
    expect(fulfilled(results[0]!)).toBe(true);
    expect(["EXPIRY_MATERIALIZED", "EXTENDED_OR_RENEWED"]).toContain(
      (fulfilled(results[1]!) as { result: string }).result,
    );

    const holds = (await holdsOf(account.lifecycleId)).filter(
      (entry) => entry.reason === "SUBSCRIPTION_EXPIRY",
    );
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({ status: "ACTIVE", release_actor_type: null });
    expect(
      (await intentsOf(account.lifecycleId)).filter(
        (entry) => entry.cause === "SUBSCRIPTION_EXPIRY",
      ),
    ).toHaveLength(1);
    const late = (await periods(account.subscriptionId)).filter(
      (period) => period.obligation_id === due.obligationId,
    );
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ kind: "LATE", purchased_weeks: 1 });
    expect(late[0]!.period_start).toBe(late[0]!.activated_at);
    expect(late[0]!.period_end).toBe(await hoursAfter(late[0]!.period_start, WEEK_HOURS));
    // "Hold before the LATE grant", proved per interleaving. created_at is not comparable across
    // the two rows: the period carries the settlement's decision instant, read before the hold
    // insert stamps its own clock, so the hold looks later even when it was written first.
    // Sweep won: the hold was committed by an earlier transaction, before the settlement's clock.
    // Settlement won: one transaction wrote both, and the hold's command id (cmin) is lower. cmin
    // is stable here: period rows are never updated and the hold is not updated in that transaction.
    const order = await row<{
      same_tx: boolean;
      earlier: boolean;
      hold_first: boolean;
      same_generation: boolean;
    }>(
      `SELECT h.xmin = p.xmin AS same_tx,
              h.created_at < p.created_at AS earlier,
              h.cmin::text::bigint < p.cmin::text::bigint AS hold_first,
              h.source_operation_key::timestamptz = p.previous_paid_through AS same_generation
         FROM account_lifecycle_holds h, billing_periods p
        WHERE h.lifecycle_id=$1 AND h.reason='SUBSCRIPTION_EXPIRY' AND p.id=$2`,
      [account.lifecycleId, late[0]!.id],
    );
    expect(order.same_generation).toBe(true);
    if ((fulfilled(results[1]!) as { result: string }).result === "EXPIRY_MATERIALIZED")
      expect(order).toMatchObject({ same_tx: false, earlier: true });
    else expect(order).toMatchObject({ same_tx: true, hold_first: true });
    expect(await lifecycleState(account.lifecycleId)).toBe("OPEN");
    expect((await obligationRow(due.obligationId)).state).toBe("SETTLED");
  });

  // =============================================================================================
  // RACE-4 (V16): terminal deadline already due at the locked decision
  // =============================================================================================

  it("RACE-4 terminal deadline due at the locked decision: marker committed, payment held, receipt journal, no entitlement, REFUSED returned and replayed", async () => {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    const reissueKey = randomUUID();
    await rewind(account.subscriptionId, WEEK_HOURS + 241, true); // paid_through + 240 h <= now
    const unchanged = await paidThrough(account.subscriptionId);
    const periodsBefore = await periods(account.subscriptionId);

    const blocker = await lockLifecycle(account.lifecycleId);
    const results = await race(blocker, [
      () => complete(due.invoice),
      () =>
        rolling.issue({
          userId: account.userId,
          kind: "RENEWAL",
          subscriptionId: account.subscriptionId,
          weeks: 1,
          idempotencyKey: reissueKey,
        }),
    ]);
    expect(fulfilled(results[0]!)).toBe(true);
    const issued = fulfilled(results[1]!) as { outcome: string };
    expect(issued.outcome).toBe("REFUSED");
    expect(refusal(issued)).toContain("ACCOUNT_TERMINAL");

    expect(await lifecycleState(account.lifecycleId)).toBe("PERMANENTLY_CLOSED");
    expect(await paymentRow(due.paymentId)).toMatchObject({ status: "MANUAL_REVIEW" });
    expect(await obligationRow(due.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "TARGET_TERMINAL",
    });
    const receipts = await receiptsOf(due.paymentId);
    const amount = (await obligationRow(due.obligationId)).amount;
    expect(receipts.map((entry) => [entry.key, entry.type])).toEqual([
      [`weekly-receipt-held:${due.paymentId}`, "WEEKLY_BILLING_RECEIPT_HELD"],
    ]);
    expect(receipts[0]!.entries).toBe(
      `CREDIT:SUBSCRIPTION_RECEIVED_UNALLOCATED:${amount},DEBIT:PROVIDER_CLEARING:${amount}`,
    );
    expect(await paidThrough(account.subscriptionId)).toBe(unchanged);
    expect(await periods(account.subscriptionId)).toEqual(periodsBefore);
    expect(await outboxFor(due.obligationId, "WeeklyBillingReviewRequired")).toHaveLength(1);
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text AS n FROM billing_obligations WHERE idempotency_key=$1",
          [`${account.userId}:RENEWAL:${reissueKey}`],
        )
      ).n,
    ).toBe("0");

    // Replay: the same command returns the same refusal; a held receipt on a terminal target stays held.
    const replay = await rolling.issue({
      userId: account.userId,
      kind: "RENEWAL",
      subscriptionId: account.subscriptionId,
      weeks: 1,
      idempotencyKey: reissueKey,
    });
    expect(replay.outcome).toBe("REFUSED");
    expect(refusal(replay)).toContain("ACCOUNT_TERMINAL");
    await rolling.releaseHeldReceipt(admin.adminId, due.obligationId, {
      reason: "terminal target must stay held",
      auditEventId: await admin.audit("billing.release-held-receipt"),
    });
    expect((await obligationRow(due.obligationId)).state).toBe("REVIEW");
    expect(await periods(account.subscriptionId)).toEqual(periodsBefore);
    expect(await paidThrough(account.subscriptionId)).toBe(unchanged);
  });

  // =============================================================================================
  // RACE-5 (V06): payment moved by another transaction after the pre-lock decision
  // =============================================================================================

  it("RACE-5a a payment moved to review after the pre-lock decision is not confirmed: the locked decision wins, no grant", async () => {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    const before = await paidThrough(account.subscriptionId);
    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [() => complete(due.invoice)], {
      whileHeld: (held) =>
        held.query(
          "UPDATE payments SET status='MANUAL_REVIEW', manual_review_reason='RACE5_ADMIN_REVIEW' WHERE id=$1",
          [due.paymentId],
        ),
    });
    fulfilled(results[0]!);
    expect(await paymentRow(due.paymentId)).toMatchObject({
      status: "MANUAL_REVIEW",
      manual_review_reason: "RACE5_ADMIN_REVIEW",
    });
    expect((await obligationRow(due.obligationId)).state).toBe("DUE");
    expect(await paidThrough(account.subscriptionId)).toBe(before);
    expect(
      (await periods(account.subscriptionId)).filter(
        (period) => period.obligation_id === due.obligationId,
      ),
    ).toHaveLength(0);
    expect(await commissionEvents(due.paymentId)).toHaveLength(0);
  });

  it("RACE-5b a payment expired by the sweeper between the pre-lock read and the lock: a completed invoice is money received and grants exactly once", async () => {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [() => complete(due.invoice)], {
      whileHeld: (held) =>
        held.query("UPDATE payments SET status='EXPIRED' WHERE id=$1", [due.paymentId]),
    });
    fulfilled(results[0]!);
    expect(await paymentRow(due.paymentId)).toMatchObject({ status: "CONFIRMED" });
    expect((await obligationRow(due.obligationId)).state).toBe("SETTLED");
    expect(
      (await periods(account.subscriptionId)).filter(
        (period) => period.obligation_id === due.obligationId,
      ),
    ).toHaveLength(1);
    expect(
      (await receiptsOf(due.paymentId)).filter((entry) => entry.type === "WEEKLY_BILLING_RECEIPT"),
    ).toHaveLength(1);
  });

  // =============================================================================================
  // RACE-6 (V06): invoice validity is independent of coverage validity; ambiguous create recovery
  // =============================================================================================

  it("RACE-6a a transfer verified after invoice_valid_until takes the held path once, however many observers race", async () => {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    const before = await paidThrough(account.subscriptionId);
    const bound = await obligationRow(due.obligationId);
    expect(bound.invoice_valid_until).not.toBeNull();
    clock.offsetMs = 70 * 60_000; // the checkout deadline (invoice validity) is 60 minutes

    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [
      () => callbackFor(due.invoice),
      () => complete(due.invoice, "SCHEDULED"),
    ]);
    results.forEach((result) => fulfilled(result));

    expect(await obligationRow(due.obligationId)).toMatchObject({
      state: "REVIEW",
      review_reason: "INVOICE_VALIDITY_UNPROVEN",
    });
    expect(await paymentRow(due.paymentId)).toMatchObject({ status: "MANUAL_REVIEW" });
    expect(await paidThrough(account.subscriptionId)).toBe(before);
    expect((await receiptsOf(due.paymentId)).map((entry) => [entry.key, entry.type])).toEqual([
      [`weekly-receipt-held:${due.paymentId}`, "WEEKLY_BILLING_RECEIPT_HELD"],
    ]);
    expect(await commissionEvents(due.paymentId)).toHaveLength(0);
    expect(await outboxFor(due.obligationId, "WeeklyBillingReviewRequired")).toHaveLength(1);
  });

  it("RACE-6a' coverage already expired but the invoice still valid: the late payment grants (LATE, no arrears, normal price)", async () => {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    await rewind(account.subscriptionId, WEEK_HOURS + 72);
    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [
      () => callbackFor(due.invoice),
      () => complete(due.invoice, "SCHEDULED"),
    ]);
    results.forEach((result) => fulfilled(result));
    const late = (await periods(account.subscriptionId)).filter(
      (period) => period.obligation_id === due.obligationId,
    );
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ kind: "LATE", purchased_weeks: 1 });
    expect(late[0]!.period_end).toBe(await hoursAfter(late[0]!.period_start, WEEK_HOURS));
    expect(await paidThrough(account.subscriptionId)).toBe(late[0]!.period_end);
    const obligation = await obligationRow(due.obligationId);
    expect(obligation.state).toBe("SETTLED");
    expect(obligation.amount).toBe(obligation.commission_basis);
  });

  it("RACE-6b an ambiguous create stays CREATE_UNKNOWN: concurrent retries never recreate, adopt or bind an invoice", async () => {
    const account = await newAccount(1);
    const key = randomUUID();
    const issued = await rolling.issue({
      userId: account.userId,
      kind: "RENEWAL",
      subscriptionId: account.subscriptionId,
      weeks: 1,
      idempotencyKey: key,
    });
    expect(issued.outcome).toBe("ISSUED");
    const obligation = await obligationByKey(account.userId, "RENEWAL", key);
    const request = { userId: account.userId, obligationId: obligation.id, idempotencyKey: key };
    const inputsBefore = provider.createInputs.length;

    provider.failNextCreate(
      new PaymentProviderError("PAYMENT_PROVIDER_TIMEOUT", "response lost", true, true),
    );
    // The outcome is unknown: the caller sees the held state, never a thrown error or a new invoice.
    const first = await initiation.execute(request);
    expect(first).toMatchObject({ status: "CREATE_UNKNOWN", checkoutLink: null });
    const created = await row<{
      id: string;
      public_payment_id: string;
      provider_reference: string | null;
      status: string;
    }>(
      "SELECT id, public_payment_id, provider_reference, status FROM payments WHERE billing_obligation_id=$1",
      [obligation.id],
    );
    expect(created).toMatchObject({ provider_reference: null, status: "CREATE_UNKNOWN" });

    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [
      () => initiation.execute(request),
      () => initiation.execute(request),
    ]);
    results.forEach((result) =>
      expect(fulfilled(result)).toMatchObject({ status: "CREATE_UNKNOWN", checkoutLink: null }),
    );

    const payment = await q<{ id: string; provider_reference: string | null }>(
      "SELECT id, provider_reference FROM payments WHERE billing_obligation_id=$1",
      [obligation.id],
    );
    expect(payment.rows).toEqual([{ id: created.id, provider_reference: null }]);
    // No second provider call, and the invoice validity was never bound.
    expect(provider.createInputs).toHaveLength(inputsBefore);
    const bound = await obligationRow(obligation.id);
    expect(bound.invoice_issued_at).toBeNull();
    expect(bound.invoice_valid_until).toBeNull();
  });

  // =============================================================================================
  // RACE-7 (V39/V46): settlements crossing the lifetime-tier threshold serialize on the progress row
  // =============================================================================================

  it("RACE-7 two settlements crossing the 50-renewal threshold serialize on the progress row: 49 at 5% then 50 at 10%", async () => {
    const affiliate = await affiliateWithCommission("98.00000000", 49, "ORDINARY_RENEWAL");
    expect((await progressOf(affiliate.affiliateId)).lifetime_renewals).toBe("49");
    const accountA = await newAccount(1);
    const accountB = await newAccount(1);
    await attribute(accountA.userId, affiliate);
    await attribute(accountB.userId, affiliate);
    const dueA = await dueRenewal(accountA, 1);
    const dueB = await dueRenewal(accountB, 1);

    const blocker = await lockProgress(affiliate.affiliateId);
    const results = await race(blocker, [
      () => complete(dueA.invoice),
      () => complete(dueB.invoice),
    ]);
    results.forEach((result) => fulfilled(result));

    const events = [
      ...(await commissionEvents(dueA.paymentId)),
      ...(await commissionEvents(dueB.paymentId)),
    ].sort((left, right) => Number(left.count_before) - Number(right.count_before));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      count_before: "49",
      count_after: "50",
      tier_before: 0,
      effective_rate: "5.00000000",
    });
    expect(events[1]).toMatchObject({
      count_before: "50",
      count_after: "51",
      tier_before: 1,
      effective_rate: "10.00000000",
    });
    for (const event of events) expect(event.commission_amount).toBe(event.expected_amount);
    expect((await progressOf(affiliate.affiliateId)).lifetime_renewals).toBe("51");
  });

  // =============================================================================================
  // RACE-8 / RACE-9 (V46): configuration edits versus issuance
  // =============================================================================================

  it("RACE-8 an override edit racing an issuance leaves one coherent override version set on the obligation", async () => {
    const affiliate = await newAffiliate();
    const account = await newAccount(1);
    await attribute(account.userId, affiliate);
    const key = randomUUID();

    const blocker = await lockCode(affiliate.codeId);
    const results = await race(blocker, [
      async () =>
        overrides.set(await audited("override.set"), {
          affiliateCodeId: affiliate.codeId,
          ratePct: "25",
          reason: "race 8 edit",
          expectedVersion: 0,
        }),
      () =>
        rolling.issue({
          userId: account.userId,
          kind: "RENEWAL",
          subscriptionId: account.subscriptionId,
          weeks: 1,
          idempotencyKey: key,
        }),
    ]);
    fulfilled(results[0]!);
    expect((fulfilled(results[1]!) as { outcome: string }).outcome).toBe("ISSUED");

    const version = await row<{ id: string; rate: string }>(
      "SELECT id, rate_pct::text AS rate FROM affiliate_commission_overrides WHERE affiliate_code_id=$1 AND active",
      [affiliate.codeId],
    );
    const obligation = await obligationByKey(account.userId, "RENEWAL", key);
    const issued = await obligationRow(obligation.id);
    if (issued.override_state === "APPLIED") {
      expect(issued.override_version_id).toBe(version.id);
      expect(issued.override_rate).toBe("25.00000000");
    } else {
      expect(issued).toMatchObject({
        override_state: "NONE",
        override_version_id: null,
        override_rate: null,
      });
    }
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text AS n FROM affiliate_commission_overrides WHERE affiliate_code_id=$1",
          [affiliate.codeId],
        )
      ).n,
    ).toBe("1");
  });

  it("RACE-9 a discount activation racing an issuance leaves one coherent discount version, amount and redemption", async () => {
    const affiliate = await newAffiliate();
    const account = await newAccount(1);
    await attribute(account.userId, affiliate);
    const draft = await discounts.createDraft(
      { adminId: admin.adminId },
      {
        scope: "CODE",
        affiliateCodeId: affiliate.codeId,
        fields: {
          discountType: "PERCENTAGE",
          value: "10",
          capKind: "NONE",
          validFrom: new Date(Date.now() - 86_400_000),
          eligiblePlans: ["ONE_STEP"],
          eligibleSizes: ["10000"],
          eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
        },
        reason: "race 9 activation",
        expectedLatestVersion: 0,
      },
    );
    const key = randomUUID();

    const blocker = await lockCode(affiliate.codeId);
    const results = await race(blocker, [
      async () =>
        discounts.activate(await audited("discount.activate"), draft.id, {
          expectedActiveVersion: null,
        }),
      () =>
        rolling.issue({
          userId: account.userId,
          kind: "RENEWAL",
          subscriptionId: account.subscriptionId,
          weeks: 1,
          idempotencyKey: key,
        }),
    ]);
    fulfilled(results[0]!);
    expect((fulfilled(results[1]!) as { outcome: string }).outcome).toBe("ISSUED");

    const obligation = await obligationByKey(account.userId, "RENEWAL", key);
    const issued = await obligationRow(obligation.id);
    const redemptions = await q<{ discount_version_id: string; amount: string; state: string }>(
      "SELECT discount_version_id, amount::text, state FROM affiliate_discount_redemptions WHERE obligation_id=$1",
      [obligation.id],
    );
    const totals = await row<{ gross: string; ten: string }>(
      `SELECT (unit_price * purchased_weeks)::numeric(24,8)::text AS gross,
              round(unit_price * purchased_weeks * 0.10, 8)::text AS ten
         FROM billing_obligations WHERE id=$1`,
      [obligation.id],
    );
    if (issued.discount_source === "AFFILIATE_CODE") {
      expect(issued.affiliate_discount_version_id).toBe(draft.id);
      expect(issued.discount_amount).toBe(totals.ten);
      expect(redemptions.rows).toEqual([
        { discount_version_id: draft.id, amount: totals.ten, state: "RESERVED" },
      ]);
    } else {
      expect(issued).toMatchObject({
        discount_source: "NONE",
        affiliate_discount_version_id: null,
        discount_amount: "0.00000000",
      });
      expect(redemptions.rows).toHaveLength(0);
    }
    expect(issued.commission_basis).toBe(issued.amount);
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text AS n FROM affiliate_discount_versions WHERE affiliate_code_id=$1 AND status='ACTIVE'",
          [affiliate.codeId],
        )
      ).n,
    ).toBe("1");
  });

  // =============================================================================================
  // RACE-10 / RACE-11 (V50): withdrawals
  // =============================================================================================

  it("RACE-10 two withdrawal requests over the available amount: lock wait proven, exactly one is reserved", async () => {
    const affiliate = await affiliateWithCommission("300.00000000"); // 40% = 120.00000000 available
    const request = (idempotencyKey: string) =>
      withdrawals.request(affiliate.userId, {
        amount: "100.00000000",
        destination,
        idempotencyKey,
      });
    const blocker = await lockProgress(affiliate.affiliateId);
    const results = await race(blocker, [
      () => request("race10-key-000001"),
      () => request("race10-key-000002"),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(rejectionCode(results.find((result) => result.status === "rejected")!)).toMatch(
      /WITHDRAWAL_/,
    );
    expect(await progressOf(affiliate.affiliateId)).toMatchObject({
      recognized: "120.00000000",
      reserved: "100.00000000",
    });
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text AS n FROM affiliate_withdrawal_requests WHERE affiliate_id=$1",
          [affiliate.affiliateId],
        )
      ).n,
    ).toBe("1");
  });

  it("RACE-11 a withdrawal racing a real settlement completes without deadlock: recognition and reservation both land", async () => {
    const affiliate = await affiliateWithCommission("300.00000000"); // 120.00000000
    const account = await newAccount(1);
    await attribute(account.userId, affiliate);
    const due = await dueRenewal(account, 1);
    const blocker = await lockProgress(affiliate.affiliateId);
    const results = await race(blocker, [
      () => complete(due.invoice),
      () =>
        withdrawals.request(affiliate.userId, {
          amount: "100.00000000",
          destination,
          idempotencyKey: "race11-key-000001",
        }),
    ]);
    results.forEach((result) => fulfilled(result));
    const events = await commissionEvents(due.paymentId);
    expect(events).toHaveLength(1);
    const expected = (
      await row<{ total: string }>(
        "SELECT ($1::numeric + $2::numeric)::numeric(24,8)::text AS total",
        ["120.00000000", events[0]!.commission_amount],
      )
    ).total;
    expect(await progressOf(affiliate.affiliateId)).toMatchObject({
      recognized: expected,
      reserved: "100.00000000",
    });
    expect((await obligationRow(due.obligationId)).state).toBe("SETTLED");
  });

  // =============================================================================================
  // RACE-12 (V09): renewal, reconciliation, then the sweep releases the hold exactly once
  // =============================================================================================

  /** The guarded path of the Engine: lease (CANCELLING), then RECONCILED with the flat-account proof. */
  async function reconcile(lifecycleId: string): Promise<void> {
    await q(
      `UPDATE account_liquidation_intents SET state='CANCELLING', version=version+1, lease_owner='race-worker',
         lease_token=$2::uuid, lease_until=now() + interval '1 hour'
       WHERE lifecycle_id=$1 AND cause='SUBSCRIPTION_EXPIRY'`,
      [lifecycleId, randomUUID()],
    );
    await q(
      `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL,
         lease_token=NULL, lease_until=NULL, completion_proof=p.p,
         completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
         FROM (SELECT '{"flat":true}'::jsonb AS p) p
        WHERE i.lifecycle_id=$1::uuid AND i.cause='SUBSCRIPTION_EXPIRY'`,
      [lifecycleId],
    );
  }

  it("RACE-12 hold survives the renewal, is never released before reconciliation, then two sweeps release it exactly once as SYSTEM", async () => {
    const { account, due } = await expiredWithDueRenewal();
    expect((await processDueLifecycle(db.client.pool, account.lifecycleId)).result).toBe(
      "EXPIRY_MATERIALIZED",
    );
    expect(await complete(due.invoice)).toBe(true);
    const grant = (await periods(account.subscriptionId)).find(
      (period) => period.obligation_id === due.obligationId,
    )!;
    // Renewal committed, Engine not reconciled yet: hold and intent are exactly as they were.
    expect((await holdsOf(account.lifecycleId))[0]).toMatchObject({ status: "ACTIVE" });
    expect((await processDueLifecycle(db.client.pool, account.lifecycleId)).result).toBe(
      "EXTENDED_OR_RENEWED",
    );
    expect((await holdsOf(account.lifecycleId))[0]).toMatchObject({ status: "ACTIVE" });

    await reconcile(account.lifecycleId);
    const blocker = await lockLifecycle(account.lifecycleId);
    const results = await race(blocker, [
      () => processDueLifecycle(db.client.pool, account.lifecycleId),
      () => processDueLifecycle(db.client.pool, account.lifecycleId),
    ]);
    const outcomes = results.map((result) => (fulfilled(result) as { result: string }).result);
    expect(outcomes.filter((outcome) => outcome === "HOLD_RELEASED")).toHaveLength(1);

    const holds = await holdsOf(account.lifecycleId);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      reason: "SUBSCRIPTION_EXPIRY",
      status: "RELEASED",
      release_actor_type: "SYSTEM",
      version: "1",
    });
    expect(holds[0]!.release_operation_id).not.toBeNull();
    // The sweep supplies its own operation id (only the settlement caller passes the grant id).
    expect(holds[0]!.release_operation_id).not.toBe(grant.id);
    expect(await lifecycleState(account.lifecycleId)).toBe("OPEN");
  });

  it("RACE-12b a second renewal settling while the sweep releases the reconciled hold releases it exactly once", async () => {
    const { account, due } = await expiredWithDueRenewal();
    const second = await dueRenewal(account, 1);
    await processDueLifecycle(db.client.pool, account.lifecycleId);
    expect(await complete(due.invoice)).toBe(true);
    await reconcile(account.lifecycleId);
    const blocker = await lockLifecycle(account.lifecycleId);
    const results = await race(blocker, [
      () => complete(second.invoice),
      () => processDueLifecycle(db.client.pool, account.lifecycleId),
    ]);
    results.forEach((result) => fulfilled(result));
    const holds = await holdsOf(account.lifecycleId);
    expect(holds).toHaveLength(1);
    expect(holds[0]).toMatchObject({
      status: "RELEASED",
      release_actor_type: "SYSTEM",
      version: "1",
    });
    expect(
      (await periods(account.subscriptionId)).filter((p) => p.kind !== "INITIAL"),
    ).toHaveLength(2);
    expect((await obligationRow(second.obligationId)).state).toBe("SETTLED");
  });

  // =============================================================================================
  // RACE-13 (V46): duplicate Admin commands record one usage / event
  // =============================================================================================

  it("RACE-13a a duplicated Admin override command records exactly one version", async () => {
    const affiliate = await newAffiliate();
    const command = async () =>
      overrides.set(await audited("override.set"), {
        affiliateCodeId: affiliate.codeId,
        ratePct: "30",
        reason: "race 13 duplicate",
        expectedVersion: 0,
      });
    const blocker = await lockCode(affiliate.codeId);
    const results = await race(blocker, [command, command]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(rejectionCode(results.find((result) => result.status === "rejected")!)).toMatch(
      /VERSION_CONFLICT|OVERRIDE/,
    );
    const versions = await q<{ rate: string; version: string }>(
      "SELECT rate_pct::text AS rate, version_number::text AS version FROM affiliate_commission_overrides WHERE affiliate_code_id=$1",
      [affiliate.codeId],
    );
    expect(versions.rows).toEqual([{ rate: "30.00000000", version: "1" }]);
  });

  it("RACE-13b a duplicated held-receipt release grants once and posts one reclassification", async () => {
    const account = await newAccount(1);
    const due = await dueRenewal(account, 1);
    clock.offsetMs = 70 * 60_000;
    await complete(due.invoice);
    clock.offsetMs = 0;
    expect((await obligationRow(due.obligationId)).state).toBe("REVIEW");
    const before = await paidThrough(account.subscriptionId);

    const release = async () =>
      rolling.releaseHeldReceipt(admin.adminId, due.obligationId, {
        reason: "reviewed transfer evidence",
        auditEventId: await admin.audit("billing.release-held-receipt"),
      });
    const blocker = await lockSubscription(account.subscriptionId);
    const results = await race(blocker, [release, release]);
    expect(results.filter((result) => result.status === "fulfilled").length).toBeGreaterThanOrEqual(
      1,
    );

    const grants = (await periods(account.subscriptionId)).filter(
      (period) => period.obligation_id === due.obligationId,
    );
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ kind: "ADVANCE", purchased_weeks: 1 });
    expect(grants[0]!.period_start).toBe(before);
    expect((await obligationRow(due.obligationId)).state).toBe("SETTLED");
    const keys = (await receiptsOf(due.paymentId)).map((entry) => entry.key);
    expect(keys).toEqual([
      `weekly-receipt-held:${due.paymentId}`,
      `weekly-receipt-release:${due.paymentId}`,
    ]);
    expect(await outboxFor(due.obligationId, "SubscriptionExtended")).toHaveLength(1);
  });
  it("S6 FD-1 two preissued purchases using different codes of one affiliate serialize: one grants, the other holds", async () => {
    const userId = await seedUser(db, new Date());
    const affiliate = await seedAffiliate(db, new Date(), `S6R${randomUUID().slice(0, 8)}`);
    const otherCode = `S6ALT${randomUUID().slice(0, 8)}`.toUpperCase();
    await q(
      "INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at) VALUES($1,$2,$3,$3,'CUSTOM','ACTIVE',now(),now())",
      [randomUUID(), affiliate.affiliateId, otherCode],
    );
    const issue = async (affiliateCode: string) => {
      const result = await rolling.issue({
        userId,
        kind: "PURCHASE",
        productId,
        weeks: 1,
        idempotencyKey: randomUUID(),
        affiliateCode,
      });
      if (result.outcome !== "ISSUED") throw new Error("S6_ISSUE_REFUSED");
      return {
        obligation: result.obligation,
        due: await invoiceFor(userId, result.obligation.obligationId),
      };
    };
    const a = await issue(affiliate.code);
    const b = await issue(otherCode);
    const blocker = await hold("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const results = await race(blocker, [
      () => complete(a.due.invoice),
      () => complete(b.due.invoice),
    ]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const states = (
      await q<{ state: string }>(
        "SELECT state FROM billing_obligations WHERE id=ANY($1::uuid[]) ORDER BY state",
        [[a.obligation.obligationId, b.obligation.obligationId]],
      )
    ).rows.map((r) => r.state);
    expect(states).toEqual(["REVIEW", "SETTLED"]);
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text n FROM billing_periods WHERE subscription_id=ANY($1::uuid[])",
          [[a.obligation.subscriptionId, b.obligation.subscriptionId]],
        )
      ).n,
    ).toBe("1");
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text n FROM affiliate_commission_events WHERE affiliate_id=$1",
          [affiliate.affiliateId],
        )
      ).n,
    ).toBe("1");
    expect(
      (
        await row<{ n: string }>(
          "SELECT count(*)::text n FROM ledger_transactions WHERE source_id=ANY($1::uuid[]) AND transaction_type='WEEKLY_BILLING_RECEIPT_HELD'",
          [[a.due.paymentId, b.due.paymentId]],
        )
      ).n,
    ).toBe("1");
    const held = await row<{ id: string }>(
      "SELECT id FROM billing_obligations WHERE id=ANY($1::uuid[]) AND state='REVIEW'",
      [[a.obligation.obligationId, b.obligation.obligationId]],
    );
    expect(
      await rolling.releaseHeldReceipt(admin.adminId, held.id, {
        reason: "No replacement policy",
        auditEventId: (await audited("billing.release")).auditEventId,
      }),
    ).toEqual({ outcome: "STILL_HELD", reason: "FIRST_PURCHASE_RELATIONSHIP_CONSUMED" });
  });
});
