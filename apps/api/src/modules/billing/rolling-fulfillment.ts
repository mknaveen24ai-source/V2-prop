/**
 * PV-ROLLING-MODEL-002 Phase 5 (design 4.5): the rolling settlement core, pure of HTTP.
 *
 * One transaction (the caller's); if any step throws, nothing local survives and the same
 * provider/payment identity retries. No external call is made here. Lock order is the caller's
 * (`lockPaymentAuthority` for a payment, the issuance locks for a free grant): parents -> lifecycle
 * -> subscription -> obligation -> payment -> {affiliate progress, ledger, coupons, outbox}.
 *
 * Money and entitlement only ever follow this sequence: independent invoice validity, the
 * eligibility port (Phase 6 D17 hook), the lifecycle deadlines, then either the held path (money
 * kept, no entitlement) or the grant (receipt journal, coverage, discount commit, commission,
 * settlement, hold release, outbox). No savepoint is used anywhere on this path (OI-12): the
 * database guards prove the grant by the creating top-level transaction id.
 */
import { randomUUID } from "node:crypto";
import {
  ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
  ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
} from "@propfirm/contracts/account-lifecycle";
import {
  createAccountLifecycleForActivation,
  createFundedLifecycleForActivation,
  enforceLifecycleDeadlines,
  grantSubscriptionCoverage,
  lockAccountLifecycle,
  lockRollingBillingAuthority,
  openAccountLifecycle,
  readDatabaseRiskNow,
  releaseSatisfiedLifecycleHolds,
  type DatabaseTransaction,
  type DbInstant,
  type LockedAccountLifecycle,
  type QueryResultRow,
  type SubscriptionAuthority,
  type SubscriptionCoverage,
} from "@propfirm/database";
import type { PaymentInvoice } from "@propfirm/providers";
import { moneyFromString } from "@propfirm/shared/pricing";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import { challengeCreationTransactionForDatabaseTransaction } from "../challenges/infrastructure/index.js";
import type { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import { paymentSettlementTransactionForDatabaseTransaction } from "../commerce/infrastructure/payment-settlement-transaction.js";
import { rollingCommercialPolicyBlock } from "../affiliates/affiliate-first-purchase-authority.js";
import type { AffiliateCommissionService } from "../affiliates/affiliate-commission-service.js";
import type { AffiliateDiscountService } from "../affiliates/affiliate-discount-service.js";
import type { CouponService } from "../coupons/coupon-service.js";
import {
  NO_FUNDED_ACTIVATION,
  RollingBillingError,
  type FulfillmentOutcome,
  type FundedActivationPort,
  type RollingEligibilityPort,
  type RollingObligationPurpose,
} from "./billing-port.js";

export interface RollingFulfillmentDeps {
  readonly orders: CreateChallengeOrderUseCase;
  readonly coupons: CouponService;
  readonly discounts: AffiliateDiscountService;
  readonly commissions: AffiliateCommissionService;
  readonly eligibility: RollingEligibilityPort;
  /** Phase 6: activates the Funded shell of a `FUNDED_ACTIVATION` grant; absent means it throws. */
  readonly fundedActivation?: FundedActivationPort;
}

export type RollingFulfillmentContext =
  | {
      readonly mode: "PAYMENT";
      readonly paymentId: string;
      readonly invoice: PaymentInvoice;
      /** The authenticated event's `received_at`, else the observation time. */
      readonly verifiedAt: Date;
      readonly fulfillment: FulfillPaidChallengeOrderUseCase;
      readonly prepared: PreparedChallengeCreationContext;
    }
  | {
      /** Admin release of a held receipt: validity was proven by the Admin decision (audit evidence). */
      readonly mode: "RELEASE";
      readonly paymentId: string;
      readonly fulfillment: FulfillPaidChallengeOrderUseCase;
      readonly prepared: PreparedChallengeCreationContext;
    }
  | {
      /** Net-zero evaluation invoice by an approved free-grant coupon: no payment exists. */
      readonly mode: "GRANT";
      readonly obligationId: string;
      readonly reservation: { readonly id: string; readonly snapshot: Record<string, unknown> };
    };

interface ObligationRow extends QueryResultRow {
  id: string;
  subscription_id: string;
  purpose: RollingObligationPurpose;
  idempotency_key: string;
  amount: string;
  commission_basis: string;
  state: string;
  purchased_weeks: number;
  discount_source: "NONE" | "COUPON" | "AFFILIATE_GLOBAL" | "AFFILIATE_CODE";
  attribution_period_id: string | null;
  invoice_issued_at: Date | null;
  invoice_valid_until: Date | null;
  review_reason: string | null;
}

type Authority = {
  subscription: SubscriptionAuthority;
  lifecycle: LockedAccountLifecycle | null;
  coverage: SubscriptionCoverage;
};

type Decision =
  | { readonly kind: "REPLAYED" }
  | {
      readonly kind: "HELD";
      readonly reason: string;
      readonly obligation: ObligationRow;
      /** Null only for an obligation that was already in REVIEW (nothing is written then). */
      readonly authority: Authority | null;
      readonly now: DbInstant | null;
    }
  | {
      readonly kind: "PROCEED";
      readonly obligation: ObligationRow;
      readonly authority: Authority;
      readonly now: DbInstant;
    };

const OBLIGATION_COLUMNS = `o.id, o.subscription_id, o.purpose, o.idempotency_key, o.amount::text AS amount,
  o.commission_basis::text AS commission_basis, o.state, o.purchased_weeks, o.discount_source,
  o.attribution_period_id, o.invoice_issued_at, o.invoice_valid_until, o.review_reason`;

async function loadObligation(
  tx: DatabaseTransaction,
  context: RollingFulfillmentContext,
): Promise<ObligationRow> {
  const row =
    context.mode === "GRANT"
      ? (
          await tx.query<ObligationRow>(
            `SELECT ${OBLIGATION_COLUMNS} FROM billing_obligations o WHERE o.id = $1`,
            [context.obligationId],
          )
        ).rows[0]
      : (
          await tx.query<ObligationRow>(
            `SELECT ${OBLIGATION_COLUMNS} FROM billing_obligations o
               JOIN payments p ON p.billing_obligation_id = o.id WHERE p.id = $1`,
            [context.paymentId],
          )
        ).rows[0];
  if (row === undefined) throw new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND");
  if (row.purchased_weeks === null)
    throw new RollingBillingError("BILLING_OBLIGATION_STATE_INVALID", "not a rolling obligation");
  return row;
}

/**
 * Steps 1-5: replay, the post-lock clock, independent invoice validity, the eligibility port and
 * the lifecycle deadlines. Writes only what the lifecycle enforcement itself commits (a terminal
 * marker or the materialized expiry), which must survive a refusal.
 */
export async function decideRollingFulfillment(
  tx: DatabaseTransaction,
  deps: RollingFulfillmentDeps,
  context: RollingFulfillmentContext,
): Promise<Decision> {
  const obligation = await loadObligation(tx, context);
  if (obligation.state === "SETTLED" || obligation.state === "PROMOTED")
    return { kind: "REPLAYED" };
  if (obligation.state === "REVIEW" && context.mode !== "RELEASE")
    return {
      kind: "HELD",
      reason: obligation.review_reason ?? "REVIEW",
      obligation,
      authority: null,
      now: null,
    };
  // A payment or free grant settles a DUE obligation; only an Admin release starts from REVIEW.
  if (obligation.state !== (context.mode === "RELEASE" ? "REVIEW" : "DUE"))
    throw new RollingBillingError("BILLING_OBLIGATION_STATE_INVALID", obligation.state);

  const authority = await lockRollingBillingAuthority(tx, obligation.subscription_id);
  const subscription = authority.subscription;
  if (subscription.scope === null || subscription.scope === undefined)
    throw new RollingBillingError("SUBSCRIPTION_NOT_ROLLING");
  const now = await readDatabaseRiskNow(tx);
  const held = (reason: string): Decision => ({
    kind: "HELD",
    reason,
    obligation,
    authority,
    now,
  });

  if (context.mode === "PAYMENT") {
    // 3. Independent invoice validity; coverage validity is never consulted here.
    if (obligation.invoice_issued_at === null || obligation.invoice_valid_until === null)
      throw new RollingBillingError("BILLING_INVOICE_BINDING_PENDING");
    if (context.verifiedAt.getTime() > obligation.invoice_valid_until.getTime())
      return held("INVOICE_VALIDITY_UNPROVEN");
  }

  // Founder correction gates also apply to existing provisional invoices and Admin RELEASE.
  // Return HELD before grant so verified money retains its durable receipt instead of rolling back.
  const policyBlock = await rollingCommercialPolicyBlock(tx, obligation.id, now.text);
  if (policyBlock !== null) return held(policyBlock);

  // 4. Phase 6 hook (D17 KYC/capacity for Funded); the evaluation path allows.
  const eligible = await deps.eligibility.assertConfirmable(tx, {
    obligationId: obligation.id,
    subscriptionId: subscription.id,
    userId: subscription.user_id,
    scope: subscription.scope,
    purpose: obligation.purpose,
    plan: subscription.plan ?? "",
    mode: context.mode,
    nowText: now.text,
  });
  if (!eligible.ok) return held(eligible.reason);

  // 5. A mapped lifecycle applies its due deadlines first (never rolled back by the caller).
  if (authority.lifecycle !== null) {
    const outcome = await enforceLifecycleDeadlines(tx, authority.lifecycle, {
      coverage: authority.coverage,
    });
    if (
      outcome.kind === "TERMINAL_COMMITTED" ||
      outcome.kind === "ALREADY_TERMINAL" ||
      outcome.kind === "COMPLETED"
    )
      return held("TARGET_TERMINAL");
    if (outcome.kind === "NOT_ACTIVATED") return held("TARGET_NOT_ACTIVATED");
    // EXPIRED: the expiry hold and intent are materialized (idempotent) before the late grant.
  }
  return { kind: "PROCEED", obligation, authority, now };
}

export async function insertJournal(
  tx: DatabaseTransaction,
  input: {
    transactionType: string;
    entryType: string;
    paymentId: string;
    key: string;
    userId: string;
    amount: string;
    debit: string;
    credit: string;
    nowText: string;
    metadata?: Record<string, unknown>;
  },
): Promise<{ id: string; created: boolean }> {
  const header = randomUUID();
  const inserted = await tx.query<{ id: string } & QueryResultRow>(
    `INSERT INTO ledger_transactions
       (id, transaction_type, source_type, source_id, idempotency_key, status, occurred_at, posted_at, metadata, created_at)
     VALUES ($1, $2, 'Payment', $3, $4, 'POSTED', $5::timestamptz, $5::timestamptz, $6::jsonb, $5::timestamptz)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [
      header,
      input.transactionType,
      input.paymentId,
      input.key,
      input.nowText,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
  if (inserted.rows[0] === undefined) {
    const prior = (
      await tx.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM ledger_transactions WHERE idempotency_key = $1",
        [input.key],
      )
    ).rows[0];
    if (prior === undefined) throw new RollingBillingError("BILLING_OBLIGATION_SETTLEMENT_INVALID");
    return { id: prior.id, created: false };
  }
  for (const [scope, direction] of [
    [input.debit, "DEBIT"],
    [input.credit, "CREDIT"],
  ] as const)
    await tx.query(
      `INSERT INTO ledger_entries
         (id, ledger_transaction_id, ledger_scope, user_id, entry_type, direction, amount, currency, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, 'USD', $8::timestamptz)`,
      [
        randomUUID(),
        header,
        scope,
        input.userId,
        input.entryType,
        direction,
        input.amount,
        input.nowText,
      ],
    );
  return { id: header, created: true };
}

/**
 * Step 6, the held path: the money is kept, nothing is granted (no `billing_periods`, no
 * `paid_through`, no commission, no lifecycle open, so no D17 time starts). The discount or coupon
 * reservation stays HELD (the price stays reserved) until an Admin resolves the review.
 */
async function holdReceipt(
  tx: DatabaseTransaction,
  context: Extract<RollingFulfillmentContext, { paymentId: string }>,
  held: Extract<Decision, { kind: "HELD" }>,
): Promise<void> {
  const obligation = held.obligation;
  // An obligation already in REVIEW (a repeated observation) and an Admin release write nothing.
  if (
    context.mode === "RELEASE" ||
    obligation.state !== "DUE" ||
    held.authority === null ||
    held.now === null
  )
    return;
  const userId = held.authority.subscription.user_id;
  const subscriptionId = held.authority.subscription.id;
  const now = held.now;
  await insertJournal(tx, {
    transactionType: "WEEKLY_BILLING_RECEIPT_HELD",
    entryType: "WEEKLY_BILLING_RECEIPT_HELD",
    paymentId: context.paymentId,
    key: `weekly-receipt-held:${context.paymentId}`,
    userId,
    amount: obligation.amount,
    debit: "PROVIDER_CLEARING",
    credit: "SUBSCRIPTION_RECEIVED_UNALLOCATED",
    nowText: now.text,
    metadata: { obligationId: obligation.id, reason: held.reason },
  });
  await tx.query(
    `UPDATE billing_obligations
        SET state = 'REVIEW', review_reason = $2, updated_at = $3::timestamptz, version = version + 1
      WHERE id = $1 AND state = 'DUE'`,
    [obligation.id, held.reason, now.text],
  );
  await tx.query(
    "UPDATE payments SET status = 'MANUAL_REVIEW', manual_review_reason = $2 WHERE id = $1",
    [context.paymentId, held.reason],
  );
  await tx.query(
    `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at)
     VALUES ($1, 'WeeklyBillingReviewRequired', 'Subscription', $2, $3::jsonb, $4::timestamptz, $4::timestamptz)`,
    [
      randomUUID(),
      subscriptionId,
      JSON.stringify({
        paymentId: context.paymentId,
        obligationId: obligation.id,
        reason: held.reason,
      }),
      now.text,
    ],
  );
}

const EVENT_BY_KIND = {
  INITIAL: "SubscriptionActivated",
  ADVANCE: "SubscriptionExtended",
  LATE: "SubscriptionRenewed",
} as const;

/** Steps 7-12: provisioning (purchase), receipt, coverage, discount commit, commission, settlement, hold release, outbox. */
async function grant(
  tx: DatabaseTransaction,
  deps: RollingFulfillmentDeps,
  context: RollingFulfillmentContext,
  proceeding: Extract<Decision, { kind: "PROCEED" }>,
): Promise<Extract<FulfillmentOutcome, { outcome: "GRANTED" }>> {
  const { obligation, now } = proceeding;
  let authority = proceeding.authority;
  const subscription = authority.subscription;
  const paymentId = context.mode === "GRANT" ? null : context.paymentId;

  let couponGrantId: string | null = null;
  if (context.mode === "GRANT") {
    couponGrantId = randomUUID();
    await tx.query(
      `INSERT INTO coupon_grants
         (id, reservation_id, obligation_id, subscription_id, user_id, idempotency_key, consideration, coupon_snapshot, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 0, $7::jsonb, $8::timestamptz)`,
      [
        couponGrantId,
        context.reservation.id,
        obligation.id,
        subscription.id,
        subscription.user_id,
        obligation.idempotency_key,
        JSON.stringify(context.reservation.snapshot),
        now.text,
      ],
    );
  }

  // 7a. PURCHASE only: provisioning creates the challenge and trading account, then the lifecycle.
  if (obligation.purpose === "SUBSCRIPTION_PURCHASE") {
    const challenge =
      context.mode === "GRANT"
        ? await deps.orders.fulfillPromotion(
            challengeCreationTransactionForDatabaseTransaction(tx),
            couponGrantId!,
          )
        : (
            await context.fulfillment.executeInTransaction(
              paymentSettlementTransactionForDatabaseTransaction(tx),
              subscription.initial_checkout_id,
              context.paymentId,
              context.prepared,
            )
          ).challenge;
    if (!challenge) throw new RollingBillingError("BILLING_PROVISIONING_INCOMPLETE");
    const linked = await tx.query(
      `UPDATE weekly_subscriptions SET evaluation_challenge_id = $2
        WHERE id = $1 AND (evaluation_challenge_id IS NULL OR evaluation_challenge_id = $2)`,
      [subscription.id, challenge.challengeId],
    );
    if (linked.rowCount !== 1) throw new RollingBillingError("BILLING_PROVISIONING_INCOMPLETE");
    const lifecycle = await createAccountLifecycleForActivation(tx, {
      scope: "EVALUATION",
      challengeId: challenge.challengeId,
      tradingAccountId: challenge.tradingAccountId,
    });
    await openAccountLifecycle(tx, lifecycle, { activatedAtText: now.text });
    // The subscription now maps to a trading account: take the whole chain again (idempotent).
    authority = await lockRollingBillingAuthority(tx, subscription.id);
  }

  // 7a'. FUNDED_ACTIVATION only (T11): the Funded account starts with its paid subscription. The
  // shell is activated, its FUNDED lifecycle created (ordinal 1) and opened at the SAME instant as
  // the grant below, so the 240 hour inactivity deadline starts with the paid time. One confirmed
  // payment is one obligation settlement, hence one grant and one Funded instance (a duplicate
  // callback replays before it reaches here; the unique mapping and instance rows are the backstop).
  if (obligation.purpose === "FUNDED_ACTIVATION") {
    const fundedAccountId = subscription.funded_account_id;
    if (fundedAccountId === null) throw new RollingBillingError("BILLING_PROVISIONING_INCOMPLETE");
    const activated = await (deps.fundedActivation ?? NO_FUNDED_ACTIVATION).activate(tx, {
      fundedAccountId,
      subscriptionId: subscription.id,
      now: now.date,
    });
    const lifecycle = await createFundedLifecycleForActivation(tx, {
      scope: "FUNDED",
      fundedAccountId,
      tradingAccountId: activated.tradingAccountId,
    });
    await openAccountLifecycle(tx, lifecycle, { activatedAtText: now.text });
    // The subscription now maps to a trading account: take the whole chain again (idempotent).
    authority = await lockRollingBillingAuthority(tx, subscription.id);
  }

  // 7b. Receipt journal (a payment only; a free grant moves no money).
  let ledgerTransactionId: string | null = null;
  if (context.mode !== "GRANT") {
    const release = context.mode === "RELEASE";
    const receipt = await insertJournal(tx, {
      transactionType: release ? "WEEKLY_BILLING_RECEIPT_RELEASE" : "WEEKLY_BILLING_RECEIPT",
      entryType: release ? "WEEKLY_BILLING_RECEIPT_RELEASE" : "WEEKLY_BILLING_RECEIPT",
      paymentId: context.paymentId,
      key: release
        ? `weekly-receipt-release:${context.paymentId}`
        : `weekly-receipt:${context.paymentId}`,
      userId: subscription.user_id,
      amount: obligation.amount,
      debit: release ? "SUBSCRIPTION_RECEIVED_UNALLOCATED" : "PROVIDER_CLEARING",
      credit: "SUBSCRIPTION_REVENUE",
      nowText: now.text,
      metadata: { obligationId: obligation.id },
    });
    ledgerTransactionId = receipt.id;
  }

  // 7c. Coverage: ADVANCE adds to the unexpired remainder, LATE starts at now with no arrears,
  // INITIAL starts at now. The writer re-verifies the lock, the lifecycle and the unpaid deadline.
  const granted = await grantSubscriptionCoverage(tx, {
    subscriptionId: subscription.id,
    obligationId: obligation.id,
    paymentId,
    couponGrantId,
    purchasedWeeks: obligation.purchased_weeks,
    now,
    ledgerTransactionId,
    locked: authority.subscription,
  });

  // 8. Discount commit.
  if (obligation.discount_source === "COUPON")
    await deps.coupons.commit(
      tx,
      obligation.id,
      now.date,
      paymentId !== null ? { paymentId } : { grantId: couponGrantId! },
    );
  else if (obligation.discount_source !== "NONE") {
    if (paymentId === null) throw new RollingBillingError("BILLING_OBLIGATION_SETTLEMENT_INVALID");
    await deps.discounts.commitRedemption(tx, { obligationId: obligation.id, paymentId, now });
  }

  // 9. Commission (the lifetime-tier count moves only here; the progress row is locked last).
  if (
    paymentId !== null &&
    obligation.attribution_period_id !== null &&
    moneyFromString(obligation.commission_basis).gt(0)
  )
    await deps.commissions.recognizeInTransaction(tx, {
      payment: { id: paymentId },
      obligation: { id: obligation.id },
      now,
      ledgerReceiptId: ledgerTransactionId,
    });

  // 10. Settlement of the obligation (the receipt journal of the legacy customer link is not written).
  if (context.mode === "GRANT") {
    const promoted = await tx.query(
      `UPDATE billing_obligations SET state = 'PROMOTED', updated_at = $2::timestamptz, version = version + 1
        WHERE id = $1 AND state = 'DUE'`,
      [obligation.id, now.text],
    );
    if (promoted.rowCount !== 1)
      throw new RollingBillingError("BILLING_OBLIGATION_SETTLEMENT_INVALID");
  } else {
    // The identifier carries the provider that took the money, read from the payment itself (old
    // `PLISIO:` rows stay valid and unique; new rows are `NOWPAYMENTS:<invoice id>` or `MOCK:<id>`).
    const payment = (
      await tx.query<{ provider: string; provider_reference: string | null } & QueryResultRow>(
        "SELECT provider, provider_reference FROM payments WHERE id = $1",
        [context.paymentId],
      )
    ).rows[0];
    const providerReference =
      context.mode === "PAYMENT" ? context.invoice.id : payment?.provider_reference;
    if (!providerReference || payment === undefined)
      throw new RollingBillingError(
        "BILLING_OBLIGATION_SETTLEMENT_INVALID",
        "no provider reference",
      );
    const settled = await tx.query(
      `UPDATE billing_obligations
          SET state = 'SETTLED', settlement_identifier = $2, settled_at = $3::timestamptz,
              updated_at = $3::timestamptz, version = version + 1
        WHERE id = $1 AND state = 'DUE'`,
      [obligation.id, `${payment.provider}:${providerReference}`, now.text],
    );
    if (settled.rowCount !== 1)
      throw new RollingBillingError("BILLING_OBLIGATION_SETTLEMENT_INVALID");
  }

  // 11. Mapped lifecycle: the single releaser (design section 5) after the coverage is active.
  let lifecycle: LockedAccountLifecycle | null = null;
  if (authority.subscription.trading_account_id !== null) {
    lifecycle = await lockAccountLifecycle(tx, authority.subscription.trading_account_id);
    if (lifecycle !== null && granted.kind !== "INITIAL")
      await releaseSatisfiedLifecycleHolds(tx, lifecycle, { operationId: granted.periodId });
  }

  // 12. Outbox in the same transaction, contracts envelope.
  const version = (
    await tx.query<{ version: string } & QueryResultRow>(
      "SELECT version::text AS version FROM weekly_subscriptions WHERE id = $1",
      [subscription.id],
    )
  ).rows[0]!.version;
  const aggregateId = lifecycle?.id ?? subscription.id;
  const payload = {
    eventType: EVENT_BY_KIND[granted.kind],
    schemaVersion: ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
    operationId: granted.periodId,
    aggregateId,
    aggregateVersion: lifecycle?.version.toString() ?? version,
    correlationId: paymentId !== null ? `payment:${paymentId}` : `grant:${couponGrantId}`,
    occurredAt: now.text,
    subscriptionId: subscription.id,
    obligationId: obligation.id,
    paymentId,
    kind: granted.kind,
    purchasedWeeks: obligation.purchased_weeks,
    periodStart: granted.startText,
    periodEnd: granted.endText,
    activatedAt: now.text,
  };
  await tx.query(
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at, attempt_count)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $6::timestamptz, 0)`,
    [
      randomUUID(),
      EVENT_BY_KIND[granted.kind],
      lifecycle === null ? "Subscription" : ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
      aggregateId,
      JSON.stringify(payload),
      now.text,
    ],
  );
  return {
    outcome: "GRANTED",
    kind: granted.kind,
    periodId: granted.periodId,
    startText: granted.startText,
    endText: granted.endText,
  };
}

/**
 * Settles a rolling obligation (PAYMENT or free GRANT): decide, then either the held path or the
 * grant. A replayed call (obligation already SETTLED/PROMOTED) writes nothing.
 */
export async function fulfillRollingCore(
  tx: DatabaseTransaction,
  deps: RollingFulfillmentDeps,
  context: Exclude<RollingFulfillmentContext, { mode: "RELEASE" }>,
): Promise<FulfillmentOutcome> {
  const decision = await decideRollingFulfillment(tx, deps, context);
  if (decision.kind === "REPLAYED") return { outcome: "REPLAYED" };
  if (decision.kind === "HELD") {
    if (context.mode === "GRANT")
      throw new RollingBillingError("BILLING_OBLIGATION_NOT_PAYABLE", decision.reason);
    await holdReceipt(tx, context, decision);
    return { outcome: "HELD", reason: decision.reason };
  }
  return grant(tx, deps, context, decision);
}

/** Step 2-12 again for an Admin release: the caller has flipped the obligation and payment first. */
export async function grantAfterRelease(
  tx: DatabaseTransaction,
  deps: RollingFulfillmentDeps,
  context: Extract<RollingFulfillmentContext, { mode: "RELEASE" }>,
  proceeding: Extract<Decision, { kind: "PROCEED" }>,
): Promise<FulfillmentOutcome> {
  return grant(tx, deps, context, proceeding);
}
