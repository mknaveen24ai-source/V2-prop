/**
 * PV-ROLLING-MODEL-002 Phase 5 (design 4.4/4.5): rolling incoming billing for evaluation (and, by
 * data, Funded) subscriptions. The live wiring is `BillingRouter(LegacyBillingRetirement,
 * RollingBillingService)`, and a rolling obligation can only be created here.
 *
 * Nothing in this file calls an external service inside a transaction (the payment provider is
 * called by `InitiateBillingPayment` outside any lock), and nothing sends funds.
 */
import { randomUUID } from "node:crypto";
import {
  enforceLifecycleDeadlines,
  lockRollingBillingAuthority,
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type DbInstant,
  type QueryResultRow,
} from "@propfirm/database";
import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import type { PaymentInvoice } from "@propfirm/providers";
import { ROLLING_ACCOUNT_SIZES, approvedUnitPrice } from "@propfirm/shared/challenge-products";
import {
  grossAmount,
  moneyFromString,
  moneyToString,
  quoteFingerprint,
} from "@propfirm/shared/pricing";
import type { Clock } from "@propfirm/shared/time";
import type { PreparedChallengeCreationContext } from "../challenges/application/index.js";
import { challengeCreationTransactionForDatabaseTransaction } from "../challenges/infrastructure/index.js";
import type { CreateChallengeOrderUseCase } from "../commerce/application/create-challenge-order.js";
import type { FulfillPaidChallengeOrderUseCase } from "../commerce/application/fulfill-paid-challenge-order.js";
import type { PaymentSettlementTransaction } from "../commerce/application/payment-settlement-transaction.js";
import { databaseTransactionForPaymentSettlement } from "../commerce/infrastructure/payment-settlement-transaction.js";
import {
  readFirstPurchaseEligibility,
  rollingCommercialPolicyBlock,
} from "../affiliates/affiliate-first-purchase-authority.js";
import { AffiliateAttributionService } from "../affiliates/affiliate-attribution-service.js";
import { AffiliateCommissionService } from "../affiliates/affiliate-commission-service.js";
import { AffiliateDiscountService } from "../affiliates/affiliate-discount-service.js";
import type { AffiliateDiscountResolution } from "../affiliates/affiliate-discount-policy.js";
import {
  AffiliatePolicyError,
  classifyCommissionCategory,
  type CommissionCategory,
  type FirstFundedActivationCategory,
} from "../affiliates/affiliate-policy.js";
import { checkFundedActivationEligibility } from "../funded/infrastructure/funded-activation-eligibility.js";
import { CouponService } from "../coupons/coupon-service.js";
import { publishedPrice } from "./subscription-price-service.js";
import {
  ALLOW_ALL_ELIGIBILITY,
  RollingBillingError,
  type BillingPort,
  type FulfillmentOutcome,
  type FundedActivationPort,
  type IssueResult,
  type ReservePaymentInput,
  type ReservedBillingPayment,
  type RollingEligibilityPort,
  type RollingObligationView,
} from "./billing-port.js";
import {
  decideRollingFulfillment,
  fulfillRollingCore,
  grantAfterRelease,
  type RollingFulfillmentDeps,
} from "./rolling-fulfillment.js";

/** Weeks initially offered (spec 9, 4.1). The database accepts any positive integer (no cap approved). */
export const OFFERED_WEEKS: readonly number[] = Object.freeze([1, 2, 3, 4]);

export interface IssueInput {
  readonly userId: string;
  readonly kind: "PURCHASE" | "RENEWAL" | "FUNDED_ACTIVATION";
  /** PURCHASE: the weekly catalog product. */
  readonly productId?: string;
  /** RENEWAL: the subscription. */
  readonly subscriptionId?: string;
  /** FUNDED_ACTIVATION (T11): the Funded shell being bought; priced by its origin plan and size (D5). */
  readonly fundedAccountId?: string;
  readonly weeks: number;
  readonly idempotencyKey: string;
  readonly affiliateCode?: string;
  readonly couponCode?: string;
  readonly couponVersion?: string;
  /** The net amount the client last confirmed; a different server net returns `STALE_PREVIEW`. */
  readonly expectedNetAmount?: string;
}

export type ReleaseHeldReceiptResult =
  | (Extract<FulfillmentOutcome, { outcome: "GRANTED" }> & { readonly released: true })
  | { readonly outcome: "STILL_HELD"; readonly reason: string }
  | { readonly outcome: "REPLAYED" };

export interface RollingBillingOptions {
  readonly database: DatabaseClient;
  readonly clock: Clock;
  /** Creates the checkout of a purchase (same transaction) and provisions a free grant. */
  readonly orders: CreateChallengeOrderUseCase;
  /** Provisions a held receipt released by an Admin (the payment pipeline passes its own per call). */
  readonly fulfillment: FulfillPaidChallengeOrderUseCase;
  /** Phase 6 D17 hook; defaults to allow (evaluation path). */
  readonly eligibility?: RollingEligibilityPort;
  /** Phase 6: activates the Funded shell when a FUNDED_ACTIVATION obligation is granted. */
  readonly fundedActivation?: FundedActivationPort;
  /** OI-7: seconds an unpaid rolling coupon reservation is kept (default 3600). */
  readonly unpaidHoldSeconds?: number;
  /** Stateless collaborators; defaults are constructed from `database`. */
  readonly attribution?: AffiliateAttributionService;
  readonly commission?: AffiliateCommissionService;
  readonly discounts?: AffiliateDiscountService;
  readonly coupons?: CouponService;
}

/** Carries the server net out of a rolled-back issuance (the quote may be stale). */
class StalePreviewSignal extends Error {
  constructor(readonly net: string) {
    super("STALE_PREVIEW");
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The review reason the payment persistence stores when a provider correction arrives. */
const CORRECTION_REVIEW_REASON = "BILLING_PROVIDER_CORRECTION_REVIEW_REQUIRED";
/** Provider statuses that mean the money was returned or taken back; a held receipt never releases. */
const RELEASE_BLOCKING_PROVIDER_STATUSES: ReadonlySet<string> = new Set([
  "refunded",
  "partially_refunded",
  "reversed",
  "chargeback",
]);
const SIZES: ReadonlySet<string> = new Set(ROLLING_ACCOUNT_SIZES);

interface IssueTarget {
  readonly plan: "ONE_STEP" | "TWO_STEP";
  readonly size: string;
}

/** The fingerprint target of a request: the product, the subscription or the Funded shell. */
function targetOf(input: IssueInput): string | null {
  return (
    (input.kind === "RENEWAL"
      ? input.subscriptionId
      : input.kind === "FUNDED_ACTIVATION"
        ? input.fundedAccountId
        : input.productId) ?? null
  );
}

function normalizeCode(code: string | undefined): string | null {
  return code === undefined ? null : code.trim().toUpperCase();
}

export class RollingBillingService implements BillingPort {
  private readonly database: DatabaseClient;
  private readonly clock: Clock;
  private readonly orders: CreateChallengeOrderUseCase;
  private readonly fulfillment: FulfillPaidChallengeOrderUseCase;
  private readonly attribution: AffiliateAttributionService;
  private readonly deps: RollingFulfillmentDeps;

  constructor(options: RollingBillingOptions) {
    this.database = options.database;
    this.clock = options.clock;
    this.orders = options.orders;
    this.fulfillment = options.fulfillment;
    this.attribution = options.attribution ?? new AffiliateAttributionService();
    this.deps = {
      orders: options.orders,
      coupons:
        options.coupons ??
        new CouponService(
          options.database,
          options.unpaidHoldSeconds === undefined
            ? {}
            : { unpaidHoldSeconds: options.unpaidHoldSeconds },
        ),
      discounts: options.discounts ?? new AffiliateDiscountService(options.database),
      commissions: options.commission ?? new AffiliateCommissionService(),
      eligibility: options.eligibility ?? ALLOW_ALL_ELIGIBILITY,
      ...(options.fundedActivation === undefined
        ? {}
        : { fundedActivation: options.fundedActivation }),
    };
  }

  private transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return withTransaction(this.database.pool, operation, { maximumAttempts: 3 });
  }

  now(): Date {
    return this.clock.now();
  }

  /** A rolling invoice has no payment window; its validity is the provider's. */
  assertInvoiceCreatable(): void {}

  // ------------------------------------------------------------------------------------------
  // Issuance (T01 purchase, T02/T03 renewal obligations)
  // ------------------------------------------------------------------------------------------

  async issue(input: IssueInput): Promise<IssueResult> {
    const key = input.idempotencyKey.trim();
    if (key.length === 0 || key.length > 200)
      throw new RollingBillingError("IDEMPOTENCY_KEY_REQUIRED");
    if (input.kind === "FUNDED_ACTIVATION") {
      if (input.fundedAccountId === undefined || !UUID.test(input.fundedAccountId))
        throw new RollingBillingError("SUBSCRIPTION_NOT_FOUND");
      // D5/D9: the Funded activation is never discounted by a coupon, and a free one is forbidden.
      if (input.couponCode !== undefined)
        throw new RollingBillingError("FREE_FUNDED_FORBIDDEN", "coupon");
    } else if (
      input.kind === "PURCHASE" ? input.productId === undefined : input.subscriptionId === undefined
    )
      throw new RollingBillingError(
        input.kind === "PURCHASE" ? "WEEKLY_PRODUCT_NOT_SALEABLE" : "SUBSCRIPTION_NOT_FOUND",
      );
    // Fails fast on a non-integer or non-positive week count (the policy window comes later).
    quoteFingerprint({
      userId: input.userId,
      kind: input.kind,
      targetId: null,
      plan: "ONE_STEP",
      size: "10000",
      weeks: input.weeks,
      couponCode: null,
      affiliateCode: null,
    });
    if (input.couponCode !== undefined && input.affiliateCode !== undefined)
      throw new RollingBillingError("COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE");
    try {
      return await this.transaction((tx) =>
        this.issueInTransaction(tx, { ...input, idempotencyKey: key }),
      );
    } catch (error: unknown) {
      if (error instanceof StalePreviewSignal)
        return { outcome: "REFUSED", reason: "STALE_PREVIEW", net: error.net };
      throw error;
    }
  }

  private async issueInTransaction(
    tx: DatabaseTransaction,
    input: IssueInput,
  ): Promise<IssueResult> {
    const key = `${input.userId}:${input.kind}:${input.idempotencyKey}`;
    const renewal = input.kind === "RENEWAL";
    const funded = input.kind === "FUNDED_ACTIVATION";
    // 1. Locks.
    let authority: Awaited<ReturnType<typeof lockRollingBillingAuthority>> | null = null;
    let shellSubscriptionId: string | null = null;
    if (funded) {
      // Unlocked discovery of the owner, then the existing chain order (Funded shell, users,
      // subscription authority): `lockBillingSubscription` and the Funded service take the Funded
      // row before users, so a user-first order here would invert against them.
      const owner = (
        await tx.query<{ user_id: string } & QueryResultRow>(
          "SELECT user_id FROM funded_accounts WHERE id=$1",
          [input.fundedAccountId],
        )
      ).rows[0];
      if (owner?.user_id !== input.userId) throw new RollingBillingError("SUBSCRIPTION_NOT_FOUND");
      await tx.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
        input.fundedAccountId,
      ]);
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [input.userId]);
      shellSubscriptionId =
        (
          await tx.query<{ id: string } & QueryResultRow>(
            "SELECT id FROM weekly_subscriptions WHERE funded_account_id=$1",
            [input.fundedAccountId],
          )
        ).rows[0]?.id ?? null;
      if (shellSubscriptionId !== null)
        authority = await lockRollingBillingAuthority(tx, shellSubscriptionId);
    } else if (!renewal) {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [input.userId]);
    } else {
      const owner = (
        await tx.query<{ user_id: string } & QueryResultRow>(
          "SELECT user_id FROM weekly_subscriptions WHERE id=$1",
          [input.subscriptionId],
        )
      ).rows[0];
      if (owner?.user_id !== input.userId) throw new RollingBillingError("SUBSCRIPTION_NOT_FOUND");
      authority = await lockRollingBillingAuthority(tx, input.subscriptionId!);
      if (authority.subscription.user_id !== input.userId)
        throw new RollingBillingError("SUBSCRIPTION_NOT_FOUND");
    }

    // 2. Replay: the same key and request returns the original obligation untouched.
    const prior = (
      await tx.query<
        {
          id: string;
          request_fingerprint: string | null;
          plan: string | null;
          size: string;
        } & QueryResultRow
      >(
        `SELECT o.id, o.request_fingerprint, s.plan, s.account_size::text AS size
           FROM billing_obligations o JOIN weekly_subscriptions s ON s.id = o.subscription_id
          WHERE o.idempotency_key = $1`,
        [key],
      )
    ).rows[0];
    if (prior !== undefined) {
      const fingerprint =
        prior.plan === null
          ? null
          : quoteFingerprint({
              userId: input.userId,
              kind: input.kind,
              targetId: targetOf(input),
              plan: prior.plan,
              size: prior.size,
              weeks: input.weeks,
              couponCode: normalizeCode(input.couponCode),
              affiliateCode: normalizeCode(input.affiliateCode),
            });
      if (fingerprint === null || prior.request_fingerprint !== fingerprint)
        throw new RollingBillingError("IDEMPOTENCY_CONFLICT");
      return { outcome: "ISSUED", obligation: await this.loadView(tx, prior.id) };
    }

    // 3. The database clock, post-lock; the offered week window.
    let now = await readDatabaseRiskNow(tx);
    if (!OFFERED_WEEKS.includes(input.weeks)) throw new RollingBillingError("WEEKS_NOT_OFFERED");

    // 4. A mapped renewal applies its due lifecycle deadlines first.
    if (renewal) {
      const subscription = authority!.subscription;
      if (subscription.scope === null || subscription.scope === undefined || !subscription.plan)
        throw new RollingBillingError("SUBSCRIPTION_NOT_ROLLING");
      if (subscription.paid_through === null)
        throw new RollingBillingError("SUBSCRIPTION_NOT_ACTIVATED");
      if (authority!.lifecycle !== null) {
        const outcome = await enforceLifecycleDeadlines(tx, authority!.lifecycle, {
          coverage: authority!.coverage,
        });
        // A COMPLETED evaluation journey ended by qualification: no paid time is burned on it.
        if (outcome.kind === "COMPLETED") throw new RollingBillingError("ACCOUNT_COMPLETED");
        if (outcome.kind === "TERMINAL_COMMITTED" || outcome.kind === "ALREADY_TERMINAL")
          return { outcome: "REFUSED", reason: "ACCOUNT_TERMINAL" };
        if (outcome.kind === "NOT_ACTIVATED")
          throw new RollingBillingError("SUBSCRIPTION_NOT_ACTIVATED");
        // EXPIRED: the expiry is already materialized and a late renewal is allowed (T03).
      }
    }

    // 5. Plan, size and the one PUBLISHED unit price (D14: the version published now).
    const fundedTarget = funded ? await this.fundedTarget(tx, input, authority) : null;
    const product = renewal || funded ? null : await this.purchaseProduct(tx, input.productId!);
    const target: IssueTarget = fundedTarget
      ? { plan: fundedTarget.plan, size: fundedTarget.size }
      : renewal
        ? {
            plan: authority!.subscription.plan as "ONE_STEP" | "TWO_STEP",
            size: authority!.subscription.account_size,
          }
        : { plan: product!.plan, size: product!.size };
    const price = await publishedPrice(tx, target.plan, target.size, { forShare: true });
    const unit = price.unitPrice;
    const gross = grossAmount(unit, input.weeks);
    const fingerprint = quoteFingerprint({
      userId: input.userId,
      kind: input.kind,
      targetId: targetOf(input),
      plan: target.plan,
      size: price.accountSize,
      weeks: input.weeks,
      couponCode: normalizeCode(input.couponCode),
      affiliateCode: normalizeCode(input.affiliateCode),
    });

    // 6. Attribution: a presented code is recorded by the server; the current period is then read.
    if (input.affiliateCode !== undefined)
      await this.attribution.recordCode(tx, {
        buyerUserId: input.userId,
        code: input.affiliateCode,
        source: renewal ? "CODE_ENTRY" : "CHECKOUT",
      });
    // The server stamps `recorded_at` at the insert, so the instant is sampled again after it.
    if (input.affiliateCode !== undefined) now = await readDatabaseRiskNow(tx);
    const period = await this.attribution.currentPeriod(tx, input.userId, now);

    // 8. Classification (FD-1/FD-2 live in `classifyCommissionCategory`), then the captured
    // override and category-policy versions (gates G2/G3 refuse here when attributed).
    const scope = funded
      ? ("FUNDED" as const)
      : renewal
        ? authority!.subscription.scope!
        : ("EVALUATION" as const);
    const coverageExpired = renewal
      ? (
          await tx.query<{ expired: boolean } & QueryResultRow>(
            "SELECT paid_through <= $2::timestamptz AS expired FROM weekly_subscriptions WHERE id = $1",
            [input.subscriptionId, now.text],
          )
        ).rows[0]?.expired === true
      : false;
    if (!renewal && period === null && input.weeks > 1)
      throw new AffiliatePolicyError(
        "CATEGORY_POLICY_REQUIRED",
        "unattributed multiweek purchase (FD-3)",
      );
    const firstPurchaseEligibility =
      !renewal && period !== null
        ? (
            await readFirstPurchaseEligibility(tx, {
              buyerUserId: input.userId,
              affiliateId: period.affiliateId,
            })
          ).status
        : "ELIGIBLE";
    if (firstPurchaseEligibility !== "ELIGIBLE")
      throw new AffiliatePolicyError(
        "CATEGORY_POLICY_REQUIRED",
        `first purchase relationship ${firstPurchaseEligibility}`,
      );

    // G4 (D18): an attributed first Funded activation takes the ACTIVE policy's category and is
    // refused while it is unset; an unattributed single-week purchase needs no category policy (FD-3 blocks multiweek).
    let firstFundedCategory: FirstFundedActivationCategory | null = null;
    if (funded && period !== null)
      firstFundedCategory = await this.deps.commissions.firstFundedActivationCategory(tx);
    const category: CommissionCategory =
      funded && period === null
        ? input.weeks === 1
          ? "FIRST_PURCHASE"
          : "FIRST_PURCHASE_MULTIWEEK"
        : classifyCommissionCategory({
            kind: renewal ? "RENEWAL" : "PURCHASE",
            scope,
            coverageExpired,
            firstPurchaseEligibility,
            weeks: input.weeks,
            ...(funded ? { firstFundedActivationCategory: firstFundedCategory } : {}),
          });
    const captured = await this.deps.commissions.captureAtIssuance(tx, {
      attribution:
        period === null
          ? null
          : {
              id: period.id,
              affiliateId: period.affiliateId,
              affiliateCodeId: period.affiliateCodeId,
            },
      scope,
      category,
      weeks: input.weeks,
      now,
      ...(funded ? { firstFundedActivation: true } : {}),
    });

    // 7. Discount (D9): a coupon and an affiliate discount never combine. A coupon with only a
    // stored attribution applies alone (attribution and commission continue); otherwise the
    // affiliate resolver runs, and only for an attributed buyer (DEV-1).
    let discount: AffiliateDiscountResolution = {
      source: "NONE",
      versionId: null,
      discount: moneyToString(moneyFromString("0")),
      net: gross,
    };
    // Funded activation: the discount vocabulary (plans, sizes, PURCHASE/RENEWAL/REACTIVATION) has no
    // Funded scope, so no version can include it explicitly: none applies, nothing is refused (DEV-2).
    if (input.couponCode === undefined && period !== null && !funded) {
      discount = await this.deps.discounts.resolveForIssuance(tx, {
        affiliateCodeId: period.affiliateCodeId,
        plan: target.plan,
        size: price.accountSize,
        purpose:
          category === "REACTIVATION"
            ? "REACTIVATION"
            : category === "ORDINARY_RENEWAL"
              ? "RENEWAL"
              : "PURCHASE",
        gross,
        now,
      });
    }
    if (input.couponCode === undefined) this.assertFresh(input.expectedNetAmount, discount.net);

    // 9. PURCHASE only: the checkout through the same transaction (the existing coupon pattern).
    const subscriptionId = renewal ? input.subscriptionId! : (shellSubscriptionId ?? randomUUID());
    let checkoutId: string | null = null;
    if (!renewal && !funded) {
      const created = await this.orders.execute(
        {
          userId: input.userId as UserId,
          challengeProductId: input.productId as ChallengeProductId,
          quantity: 1,
          idempotencyKey: input.idempotencyKey,
        },
        challengeCreationTransactionForDatabaseTransaction(tx),
      );
      checkoutId = created.checkoutId;
      // A normal checkout may already exist for this key; it cannot be repurposed.
      const fresh = await tx.query(
        "SELECT id FROM challenge_checkouts WHERE id=$1 AND xmin::text::bigint=(txid_current() % 4294967296)",
        [checkoutId],
      );
      if (fresh.rowCount !== 1) throw new RollingBillingError("IDEMPOTENCY_CONFLICT");
      const existing = await tx.query(
        "SELECT id FROM weekly_subscriptions WHERE initial_checkout_id=$1",
        [checkoutId],
      );
      if (existing.rowCount) throw new RollingBillingError("IDEMPOTENCY_CONFLICT");
    }

    // 10. Subscription (purchase) and the immutable obligation with every rolling column.
    if (funded && shellSubscriptionId === null)
      await tx.query(
        `INSERT INTO weekly_subscriptions
           (id, user_id, initial_checkout_id, evaluation_challenge_id, funded_account_id, account_size,
            weekly_fee, unlock_fee, renewal_anchor, billing_state, created_at, updated_at, scope, plan,
            price_version_id)
         VALUES ($1, $2, NULL, NULL, $3, $4::numeric, $5::numeric, NULL, NULL, 'PENDING',
                 $6::timestamptz, $6::timestamptz, 'FUNDED', $7, $8)`,
        [
          subscriptionId,
          input.userId,
          input.fundedAccountId,
          price.accountSize,
          unit,
          now.text,
          target.plan,
          price.id,
        ],
      );
    if (!renewal && !funded)
      await tx.query(
        `INSERT INTO weekly_subscriptions
           (id, user_id, initial_checkout_id, account_size, weekly_fee, unlock_fee, renewal_anchor, billing_state,
            created_at, updated_at, scope, plan, price_version_id)
         VALUES ($1, $2, $3, $4::numeric, $5::numeric, NULL, NULL, 'PENDING', $6::timestamptz, $6::timestamptz,
                 'EVALUATION', $7, $8)`,
        [
          subscriptionId,
          input.userId,
          checkoutId,
          price.accountSize,
          unit,
          now.text,
          target.plan,
          price.id,
        ],
      );
    const obligationId = randomUUID();
    const affiliateDiscounted = discount.source !== "NONE";
    const amount = affiliateDiscounted ? discount.net : gross;
    await tx.query(
      `INSERT INTO billing_obligations
         (id, subscription_id, purpose, period_start, period_end, deadline, amount, base_amount, discount_amount,
          commission_basis, affiliate_code_id, state, idempotency_key, waived_from, created_at, updated_at,
          purchased_weeks, duration_seconds, unit_price, price_version_id, discount_source,
          affiliate_discount_version_id, attribution_period_id, commission_category, override_state,
          override_version_id, override_rate, category_policy_version_id, request_fingerprint)
       VALUES ($1, $2, $3, NULL, NULL, NULL, $4::numeric, $5::numeric, $6::numeric, $4::numeric, $7, 'DUE', $8, NULL,
               $9::timestamptz, $9::timestamptz, $10::integer, ($10::integer)::bigint * 604800, $11::numeric, $12,
               $13, $14, $15, $16, $17, $18, $19::numeric, $20, $21)`,
      [
        obligationId,
        subscriptionId,
        funded ? "FUNDED_ACTIVATION" : renewal ? "SUBSCRIPTION_RENEWAL" : "SUBSCRIPTION_PURCHASE",
        amount,
        affiliateDiscounted ? gross : null,
        affiliateDiscounted ? discount.discount : "0.00000000",
        period?.affiliateCodeId ?? null,
        key,
        now.text,
        input.weeks,
        unit,
        price.id,
        affiliateDiscounted ? discount.source : "NONE",
        affiliateDiscounted ? discount.versionId : null,
        period?.id ?? null,
        category,
        captured.overrideState,
        captured.overrideVersionId,
        captured.overrideRate,
        captured.categoryPolicyVersionId,
        fingerprint,
      ],
    );

    // 11. Discount evidence: the affiliate redemption in the same transaction (deferred evidence
    // trigger), or the coupon reservation (its price UPDATE window).
    let finalNet = amount;
    let finalDiscount = affiliateDiscounted ? discount.discount : "0.00000000";
    let applicationType: "NONE" | "COUPON" | "AFFILIATE" = affiliateDiscounted
      ? "AFFILIATE"
      : "NONE";
    let promotion: Awaited<ReturnType<CouponService["reserve"]>> | null = null;
    if (affiliateDiscounted)
      await this.deps.discounts.reserveRedemption(tx, {
        obligationId,
        discountVersionId: discount.versionId!,
        amount: discount.discount,
        now,
      });
    if (input.couponCode !== undefined) {
      promotion = await this.deps.coupons.reserve(tx, {
        userId: input.userId,
        productId: renewal ? await this.renewalProductId(tx, subscriptionId) : input.productId!,
        purpose: renewal ? "SUBSCRIPTION_RENEWAL" : "SUBSCRIPTION_PURCHASE",
        couponCode: input.couponCode,
        baseAmount: gross,
        at: now.date,
        subscriptionId,
        obligationId,
        ...(input.couponVersion === undefined ? {} : { expectedVersion: input.couponVersion }),
      });
      finalNet = promotion.pricing.finalAmount;
      finalDiscount = promotion.pricing.discountAmount;
      applicationType = "COUPON";
      this.assertFresh(input.expectedNetAmount, finalNet);
    }
    if (checkoutId !== null) {
      await tx.query(
        `UPDATE challenge_checkouts
            SET unit_base_amount=$2::numeric, unit_discount_amount=$3::numeric, unit_final_amount=$4::numeric,
                total_base_amount=$2::numeric, total_discount_amount=$3::numeric, total_final_amount=$4::numeric,
                code_application_type=$5
          WHERE id=$1`,
        [checkoutId, gross, finalDiscount, finalNet, applicationType],
      );
      await tx.query(
        `UPDATE challenge_orders
            SET base_amount=$2::numeric, discount_amount=$3::numeric, final_amount=$4::numeric, code_application_type=$5
          WHERE checkout_id=$1`,
        [checkoutId, gross, finalDiscount, finalNet, applicationType],
      );
    }

    // 12. Net zero (an approved free-grant coupon): evaluation only, immediately granted.
    if (promotion !== null && moneyFromString(finalNet).eq(0)) {
      if (scope !== "EVALUATION") throw new RollingBillingError("FREE_FUNDED_FORBIDDEN");
      await fulfillRollingCore(tx, this.deps, {
        mode: "GRANT",
        obligationId,
        reservation: { id: promotion.reservationId, snapshot: promotion.snapshot },
      });
    }
    return { outcome: "ISSUED", obligation: await this.loadView(tx, obligationId) };
  }

  private assertFresh(expected: string | undefined, net: string): void {
    if (expected === undefined) return;
    if (!moneyFromString(expected).eq(moneyFromString(net)))
      throw new StalePreviewSignal(moneyToString(moneyFromString(net)));
  }

  /**
   * T11 sale target (D5, D17): the shell must be unpaid, lifecycle-mapped, KYC-approved and within
   * capacity (checked under the user lock; confirmation re-checks). An existing subscription of the
   * shell is reused only while it has never been paid. The plan is the origin challenge type and
   * the size the original Funded size; both must be one of the approved ten (else not saleable).
   */
  private async fundedTarget(
    tx: DatabaseTransaction,
    input: IssueInput,
    authority: Awaited<ReturnType<typeof lockRollingBillingAuthority>> | null,
  ): Promise<IssueTarget> {
    const checked = await checkFundedActivationEligibility(tx, input.fundedAccountId!);
    if (!checked.ok) throw new RollingBillingError(checked.reason);
    if (authority !== null && authority.subscription.paid_through !== null)
      throw new RollingBillingError("FUNDED_ACTIVATION_NOT_PENDING");
    const size = moneyToString(moneyFromString(checked.size));
    if (!SIZES.has(size)) throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    try {
      approvedUnitPrice(checked.plan, size);
    } catch {
      throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    }
    return { plan: checked.plan, size };
  }

  private async purchaseProduct(
    tx: DatabaseTransaction,
    productId: string,
  ): Promise<{ plan: "ONE_STEP" | "TWO_STEP"; size: string }> {
    const row = (
      await tx.query<
        { account_size: string; challenge_type: string; model_code: string } & QueryResultRow
      >(
        `SELECT p.account_size::text AS account_size, p.challenge_type, m.model_code
           FROM challenge_products p JOIN challenge_models m ON m.id = p.model_id
          WHERE p.id = $1 AND p.status = 'ACTIVE' AND p.billing_kind = 'WEEKLY' AND m.status = 'ACTIVE'
            FOR SHARE OF p, m`,
        [productId],
      )
    ).rows[0];
    if (row === undefined) throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    // OI-14: saleability is catalog status (the query above); Two-Step stays INACTIVE until Phase 9.
    if (row.challenge_type !== "ONE_STEP" && row.challenge_type !== "TWO_STEP")
      throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    const size = moneyToString(moneyFromString(row.account_size));
    if (!SIZES.has(size)) throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    return { plan: row.challenge_type, size };
  }

  /** The catalog product of a subscription's first checkout; a Funded row has none (coupons fail closed). */
  private async renewalProductId(
    tx: DatabaseTransaction,
    subscriptionId: string,
  ): Promise<string | null> {
    return (
      (
        await tx.query<{ challenge_product_id: string } & QueryResultRow>(
          `SELECT c.challenge_product_id FROM weekly_subscriptions s
             JOIN challenge_checkouts c ON c.id = s.initial_checkout_id WHERE s.id = $1`,
          [subscriptionId],
        )
      ).rows[0]?.challenge_product_id ?? null
    );
  }

  private async loadView(
    tx: DatabaseTransaction,
    obligationId: string,
  ): Promise<RollingObligationView> {
    const row = (
      await tx.query<
        {
          id: string;
          subscription_id: string;
          purpose: RollingObligationView["purpose"];
          purchased_weeks: number;
          duration_seconds: string;
          unit_price: string;
          base_amount: string;
          discount_amount: string;
          amount: string;
          discount_source: RollingObligationView["discountSource"];
          commission_category: RollingObligationView["commissionCategory"];
          price_version_id: string;
          state: string;
          evaluation_challenge_id: string | null;
        } & QueryResultRow
      >(
        `SELECT o.id, o.subscription_id, o.purpose, o.purchased_weeks, o.duration_seconds::text AS duration_seconds,
                o.unit_price::text AS unit_price, COALESCE(o.base_amount, o.amount)::text AS base_amount,
                o.discount_amount::text AS discount_amount, o.amount::text AS amount, o.discount_source,
                o.commission_category, o.price_version_id, o.state, s.evaluation_challenge_id
           FROM billing_obligations o JOIN weekly_subscriptions s ON s.id = o.subscription_id
          WHERE o.id = $1`,
        [obligationId],
      )
    ).rows[0];
    if (row === undefined) throw new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND");
    return Object.freeze({
      subscriptionId: row.subscription_id,
      obligationId: row.id,
      purpose: row.purpose,
      purchasedWeeks: row.purchased_weeks,
      durationSeconds: row.duration_seconds,
      unitPrice: row.unit_price,
      baseAmount: row.base_amount,
      discountAmount: row.discount_amount,
      amount: row.amount,
      currency: "USD" as const,
      discountSource: row.discount_source,
      commissionCategory: row.commission_category,
      priceVersionId: row.price_version_id,
      evaluationChallengeId: row.evaluation_challenge_id,
      state: row.state,
      policyBlockedReason: await rollingCommercialPolicyBlock(
        tx,
        row.id,
        (await readDatabaseRiskNow(tx)).text,
      ),
    });
  }

  /** Records an affiliate code the buyer entered (D13); the server stamps the period instants. */
  async recordAttribution(userId: string, code: string) {
    return this.transaction(async (tx) => {
      await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
      return this.attribution.recordCode(tx, { buyerUserId: userId, code, source: "CODE_ENTRY" });
    });
  }

  // ------------------------------------------------------------------------------------------
  // Payment initiation, locks and invoice binding
  // ------------------------------------------------------------------------------------------

  async reservePayment(input: ReservePaymentInput): Promise<ReservedBillingPayment> {
    const result = await this.transaction(
      async (tx): Promise<ReservedBillingPayment | "ACCOUNT_TERMINAL" | "ACCOUNT_COMPLETED"> => {
        const discovered = (
          await tx.query<
            { subscription_id: string; purchased_weeks: number | null } & QueryResultRow
          >("SELECT subscription_id, purchased_weeks FROM billing_obligations WHERE id=$1", [
            input.obligationId,
          ])
        ).rows[0];
        if (discovered === undefined || discovered.purchased_weeks === null)
          throw new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND");
        const authority = await lockRollingBillingAuthority(tx, discovered.subscription_id);
        const subscription = authority.subscription;
        if (subscription.user_id !== input.userId)
          throw new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND");
        const o = (
          await tx.query<
            {
              id: string;
              amount: string;
              state: string;
              purpose: string;
            } & QueryResultRow
          >(
            "SELECT id, amount::text AS amount, state, purpose FROM billing_obligations WHERE id=$1 FOR UPDATE",
            [input.obligationId],
          )
        ).rows[0];
        if (o === undefined) throw new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND");
        if (moneyFromString(o.amount).lte(0))
          throw new RollingBillingError("COUPON_ZERO_CONSIDERATION_NOT_PAYABLE");
        const reservation = (
          await tx.query<{ coupon_id: string } & QueryResultRow>(
            "SELECT coupon_id FROM coupon_reservations WHERE obligation_id=$1",
            [o.id],
          )
        ).rows[0];
        if (reservation !== undefined) {
          await tx.query("SELECT id FROM coupons WHERE id=$1 FOR UPDATE", [reservation.coupon_id]);
          const current = (
            await tx.query<{ state: string } & QueryResultRow>(
              "SELECT state FROM coupon_reservations WHERE obligation_id=$1",
              [o.id],
            )
          ).rows[0]!;
          if (current.state !== "HELD" && o.state !== "SETTLED")
            throw new RollingBillingError("COUPON_RESERVATION_RELEASED");
        }
        if (o.state !== "SETTLED" && o.state !== "PROMOTED") {
          const now = await readDatabaseRiskNow(tx);
          const blocked = await rollingCommercialPolicyBlock(tx, o.id, now.text);
          if (blocked !== null) throw new AffiliatePolicyError("CATEGORY_POLICY_REQUIRED", blocked);
        }
        const existing = (
          await tx.query<{ id: string; public_payment_id: string } & QueryResultRow>(
            "SELECT id, public_payment_id FROM payments WHERE billing_obligation_id=$1",
            [o.id],
          )
        ).rows[0];
        if (existing !== undefined) return { ...existing, created: false, rolling: true };
        if (o.state !== "DUE") throw new RollingBillingError("BILLING_OBLIGATION_NOT_PAYABLE");
        if (authority.lifecycle !== null) {
          // No money moves for a terminal target; the terminal marker itself is committed.
          const outcome = await enforceLifecycleDeadlines(tx, authority.lifecycle, {
            coverage: authority.coverage,
          });
          if (outcome.kind === "COMPLETED") return "ACCOUNT_COMPLETED";
          if (outcome.kind === "TERMINAL_COMMITTED" || outcome.kind === "ALREADY_TERMINAL")
            return "ACCOUNT_TERMINAL";
        }
        const id = randomUUID();
        const publicId = randomUUID();
        const at = this.clock.now();
        await tx.query(
          `INSERT INTO payments
             (id, public_payment_id, idempotency_key, user_id, purpose, challenge_checkout_id, billing_obligation_id,
              asset, network, status, provider, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'CRYPTO', $9, 'CREATED', $10, $8, $8)`,
          [
            id,
            publicId,
            `${input.userId}:billing:${input.idempotencyKey}`,
            subscription.user_id,
            o.purpose,
            o.purpose === "SUBSCRIPTION_PURCHASE" ? subscription.initial_checkout_id : null,
            o.id,
            at,
            input.network ?? "NOWPAYMENTS_HOSTED",
            input.provider ?? "NOWPAYMENTS",
          ],
        );
        return { id, public_payment_id: publicId, created: true, rolling: true };
      },
    );
    if (result === "ACCOUNT_TERMINAL") throw new RollingBillingError("ACCOUNT_TERMINAL");
    if (result === "ACCOUNT_COMPLETED") throw new RollingBillingError("ACCOUNT_COMPLETED");
    return result;
  }

  async lockPaymentAuthority(tx: DatabaseTransaction, paymentId: string): Promise<void> {
    const row = (
      await tx.query<{ subscription_id: string } & QueryResultRow>(
        "SELECT o.subscription_id FROM payments p JOIN billing_obligations o ON o.id=p.billing_obligation_id WHERE p.id=$1",
        [paymentId],
      )
    ).rows[0];
    if (row === undefined) return;
    // parents -> lifecycle -> subscription, then the obligation; the persistence locks the payment.
    await lockRollingBillingAuthority(tx, row.subscription_id);
    await tx.query(
      "SELECT o.id FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1 FOR UPDATE OF o",
      [paymentId],
    );
  }

  async bindInvoice(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<void> {
    const row = (
      await tx.query<{ id: string; invoice_valid_until: Date | null } & QueryResultRow>(
        "SELECT o.id, o.invoice_valid_until FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE p.id=$1 FOR UPDATE OF o",
        [paymentId],
      )
    ).rows[0];
    if (row === undefined) return;
    if (row.invoice_valid_until !== null) {
      if (
        invoice.expiresAt !== null &&
        row.invoice_valid_until.getTime() !== invoice.expiresAt.getTime()
      )
        throw new RollingBillingError("BILLING_INVOICE_VALIDITY_CONFLICT");
      return;
    }
    // Original creation/expiry is immutable; never extend validity during polling or currency
    // switching. There is no Monday deadline: validity is only issued < expires.
    const issued = invoice.createdAt ?? at;
    if (!invoice.expiresAt || issued > at || invoice.expiresAt <= issued)
      throw new RollingBillingError("BILLING_INVOICE_VALIDITY_UNAVAILABLE");
    await tx.query(
      "UPDATE billing_obligations SET invoice_issued_at=$2, invoice_valid_until=$3, updated_at=$4, version=version+1 WHERE id=$1",
      [row.id, issued, invoice.expiresAt, at],
    );
  }

  // ------------------------------------------------------------------------------------------
  // Settlement
  // ------------------------------------------------------------------------------------------

  async fulfillInTransaction(
    capability: PaymentSettlementTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
    fulfillment: FulfillPaidChallengeOrderUseCase,
    prepared: PreparedChallengeCreationContext,
    verifiedAt: Date = at,
  ): Promise<boolean> {
    await fulfillRollingCore(databaseTransactionForPaymentSettlement(capability), this.deps, {
      mode: "PAYMENT",
      paymentId,
      invoice,
      verifiedAt,
      fulfillment,
      prepared,
    });
    return true;
  }

  /**
   * A provider refund, reversal or chargeback never shortens entitlement and never reverses a
   * commission: it marks the payment for review (the caller does), appends a correction journal for
   * settled revenue and raises a review event for Finance (append-only).
   */
  async observeCorrection(
    tx: DatabaseTransaction,
    paymentId: string,
    invoice: PaymentInvoice,
    at: Date,
  ): Promise<boolean> {
    if (!["refunded", "reversed", "chargeback"].includes(invoice.status.trim().toLowerCase()))
      return false;
    const o = (
      await tx.query<
        {
          id: string;
          subscription_id: string;
          state: string;
          amount: string;
          settlement_identifier: string | null;
          user_id: string;
        } & QueryResultRow
      >(
        `SELECT o.id, o.subscription_id, o.state, o.amount::text AS amount, o.settlement_identifier, s.user_id
           FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id
           JOIN weekly_subscriptions s ON s.id=o.subscription_id
          WHERE p.id=$1`,
        [paymentId],
      )
    ).rows[0];
    if (o === undefined) return false;
    if (o.state === "SETTLED") {
      const ledger = randomUUID();
      const inserted = await tx.query(
        `INSERT INTO ledger_transactions
           (id, transaction_type, source_type, source_id, idempotency_key, status, occurred_at, posted_at, metadata, created_at)
         VALUES ($1, 'WEEKLY_BILLING_CORRECTION', 'Payment', $2, $3, 'POSTED', $4, $4, $5::jsonb, $4)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          ledger,
          paymentId,
          `weekly-correction:${paymentId}`,
          at,
          JSON.stringify({
            providerStatus: invoice.status,
            originalSettlement: o.settlement_identifier,
            requiresReview: true,
          }),
        ],
      );
      if (inserted.rowCount)
        for (const [scope, direction] of [
          ["PROVIDER_CLEARING", "CREDIT"],
          ["SUBSCRIPTION_REVENUE", "DEBIT"],
        ])
          await tx.query(
            `INSERT INTO ledger_entries
               (id, ledger_transaction_id, ledger_scope, user_id, entry_type, direction, amount, currency, created_at)
             VALUES ($1, $2, $3, $4, 'WEEKLY_BILLING_CORRECTION', $5, $6::numeric, 'USD', $7)`,
            [randomUUID(), ledger, scope, o.user_id, direction, o.amount, at],
          );
      if (inserted.rowCount)
        await this.reviewEvent(tx, o.subscription_id, paymentId, invoice.status, at);
    } else if (o.state === "REVIEW") {
      // Held money was never allocated; Finance reviews it (no journal is invented for it).
      await this.reviewEvent(tx, o.subscription_id, paymentId, invoice.status, at);
    }
    return true;
  }

  private async reviewEvent(
    tx: DatabaseTransaction,
    subscriptionId: string,
    paymentId: string,
    providerStatus: string,
    at: Date,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at)
       VALUES ($1, 'WeeklyBillingCorrectionReviewRequired', 'Subscription', $2, $3::jsonb, $4, $4)`,
      [
        randomUUID(),
        subscriptionId,
        JSON.stringify({ paymentId, providerStatus, affiliateCommissionReviewRequired: true }),
        at,
      ],
    );
  }

  /**
   * Admin release of a held receipt (V02). The grant starts at the RELEASE database instant, not
   * at the transfer time. A target that is still ineligible (or terminal) stays held and nothing
   * but the lifecycle's own terminal marker is written.
   */
  async releaseHeldReceipt(
    adminId: string,
    obligationId: string,
    options: { reason: string; auditEventId: string },
  ): Promise<ReleaseHeldReceiptResult> {
    if (!UUID.test(adminId) || !UUID.test(options.auditEventId))
      throw new RollingBillingError("BILLING_RELEASE_INPUT_INVALID", "identity");
    const reason = options.reason.trim();
    if (reason.length < 3 || reason.length > 1000)
      throw new RollingBillingError("BILLING_RELEASE_INPUT_INVALID", "reason");
    const prepared = await this.fulfillment.prepareTransactionBoundExecution();
    return this.transaction(async (tx): Promise<ReleaseHeldReceiptResult> => {
      const discovered = (
        await tx.query<{ payment_id: string } & QueryResultRow>(
          `SELECT p.id AS payment_id FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id
            WHERE o.id=$1 AND o.purchased_weeks IS NOT NULL`,
          [obligationId],
        )
      ).rows[0];
      if (discovered === undefined) throw new RollingBillingError("BILLING_OBLIGATION_NOT_FOUND");
      await this.lockPaymentAuthority(tx, discovered.payment_id);
      const state = (
        await tx.query<{ state: string; release_audit: string | null } & QueryResultRow>(
          "SELECT state, review_release_audit_event_id AS release_audit FROM billing_obligations WHERE id=$1",
          [obligationId],
        )
      ).rows[0]!;
      if (state.state === "SETTLED" && state.release_audit === options.auditEventId)
        return { outcome: "REPLAYED" };
      if (state.state !== "REVIEW") throw new RollingBillingError("BILLING_RELEASE_NOT_HELD");
      // M1: re-read the payment under its row lock. Money the provider has since refunded, reversed
      // or charged back is never released into entitlement (the correction observer overwrote the
      // review reason and stored the provider status); Finance resolves it, not this path.
      const payment = (
        await tx.query<
          { provider_status: string | null; manual_review_reason: string | null } & QueryResultRow
        >("SELECT provider_status, manual_review_reason FROM payments WHERE id=$1 FOR UPDATE", [
          discovered.payment_id,
        ])
      ).rows[0]!;
      if (
        payment.manual_review_reason === CORRECTION_REVIEW_REASON ||
        RELEASE_BLOCKING_PROVIDER_STATUSES.has(
          (payment.provider_status ?? "")
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, "_"),
        )
      )
        throw new RollingBillingError("BILLING_RELEASE_PAYMENT_REFUNDED");
      const context = {
        mode: "RELEASE" as const,
        paymentId: discovered.payment_id,
        fulfillment: this.fulfillment,
        prepared,
      };
      const decision = await decideRollingFulfillment(tx, this.deps, context);
      if (decision.kind === "REPLAYED") return { outcome: "REPLAYED" };
      if (decision.kind === "HELD") return { outcome: "STILL_HELD", reason: decision.reason };
      await tx.query(
        `UPDATE billing_obligations
            SET state='DUE', review_release_audit_event_id=$2, updated_at=$3::timestamptz, version=version+1
          WHERE id=$1 AND state='REVIEW'`,
        [obligationId, options.auditEventId, decision.now.text],
      );
      const confirmed = await tx.query(
        `UPDATE payments
            SET status='CONFIRMED', confirmed_at=COALESCE(confirmed_at, $2::timestamptz), manual_review_reason=NULL,
                updated_at=$2::timestamptz, version=version+1
          WHERE id=$1 AND status='MANUAL_REVIEW'`,
        [discovered.payment_id, decision.now.text],
      );
      if (confirmed.rowCount !== 1)
        throw new RollingBillingError("BILLING_RELEASE_NOT_HELD", "payment is not in review");
      const result = await grantAfterRelease(tx, this.deps, context, decision);
      if (result.outcome !== "GRANTED") return { outcome: "STILL_HELD", reason: "NOT_GRANTED" };
      return { ...result, released: true };
    });
  }
}

export type { DbInstant };
