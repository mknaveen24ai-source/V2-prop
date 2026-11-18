import { z } from "zod";
import {
  ACCOUNT_LIFECYCLE_ERROR_CODES,
  ACCOUNT_LIFECYCLE_SCOPES,
  ACCOUNT_LIFECYCLE_STATES,
  ACCOUNT_SUBSCRIPTION_COVERAGES,
  PAYOUT_PROCEED_PAYOUT_STATUSES,
  PAYOUT_SETTLEMENT_MODES,
  accountLifecycleHoldReasonSchema,
} from "../account-lifecycle/index.js";
import {
  adminReasonSchema,
  decimalStringSchema,
  isoInstantSchema,
  percentAmountSchema,
  postgresUuidSchema,
  rollingPlanSchema,
  usdAmountSchema,
  versionStringSchema,
  weeksSchema,
} from "../common/index.js";

/**
 * Rolling billing, payout eligibility and affiliate own-read contracts (PV-ROLLING-MODEL-002
 * Phase 8, design 4.1). Every schema is `.strict()` unless it deliberately mirrors a legacy shape.
 * The ROLLING branches carry NO calendar window, next-Monday, unlock-fee or neutral cycle keys; the
 * legacy calendar fields exist only inside the explicitly historical records.
 */

// ---------------------------------------------------------------------------------- vocabularies

/** `RollingObligationPurpose` of `billing-port.ts`. */
export const ROLLING_OBLIGATION_PURPOSES = [
  "SUBSCRIPTION_PURCHASE",
  "SUBSCRIPTION_RENEWAL",
  "FUNDED_ACTIVATION",
] as const;
export type RollingObligationPurpose = (typeof ROLLING_OBLIGATION_PURPOSES)[number];

/** `billing_obligations_state_check` (0037 + 0042). */
export const BILLING_OBLIGATION_STATES = [
  "DUE",
  "SETTLED",
  "WAIVED",
  "REVIEW",
  "PROMOTED",
] as const;
/** `payments_status_check` (0030). */
export const BILLING_PAYMENT_STATUSES = [
  "CREATED",
  "CREATE_UNKNOWN",
  "AWAITING_PAYMENT",
  "DETECTED",
  "CONFIRMING",
  "CONFIRMED",
  "MISMATCH_REVIEW",
  "MANUAL_REVIEW",
  "EXPIRED",
  "FAILED",
  "REFUNDED",
] as const;
/** `billing_obligations.discount_source` of an issued rolling invoice. */
export const ROLLING_DISCOUNT_SOURCES = [
  "NONE",
  "COUPON",
  "AFFILIATE_GLOBAL",
  "AFFILIATE_CODE",
] as const;
/** Affiliate discount resolution sources (no coupon: coupons and affiliate discounts never stack). */
export const AFFILIATE_DISCOUNT_SOURCES = ["NONE", "AFFILIATE_GLOBAL", "AFFILIATE_CODE"] as const;
export const ROLLING_COMMISSION_CATEGORIES = [
  "FIRST_PURCHASE",
  "FIRST_PURCHASE_MULTIWEEK",
  "ORDINARY_RENEWAL",
  "REACTIVATION",
] as const;
/** `billing_periods.kind` of a committed coverage grant. */
export const ROLLING_GRANT_KINDS = ["INITIAL", "ADVANCE", "LATE"] as const;
export const ROLLING_QUOTE_PURPOSES = ["PURCHASE", "RENEWAL", "REACTIVATION"] as const;
export const ROLLING_BILLING_ERROR_CODES = [
  "WEEKS_NOT_OFFERED",
  "IDEMPOTENCY_CONFLICT",
  "IDEMPOTENCY_KEY_REQUIRED",
  "WEEKLY_PRODUCT_NOT_SALEABLE",
  "SUBSCRIPTION_NOT_FOUND",
  "SUBSCRIPTION_NOT_ROLLING",
  "SUBSCRIPTION_NOT_ACTIVATED",
  "BILLING_OBLIGATION_NOT_FOUND",
  "BILLING_OBLIGATION_NOT_PAYABLE",
  "BILLING_OBLIGATION_STATE_INVALID",
  "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE",
  "COUPON_ZERO_CONSIDERATION_NOT_PAYABLE",
  "COUPON_RESERVATION_RELEASED",
  "FREE_FUNDED_FORBIDDEN",
  "ACCOUNT_TERMINAL",
  "ACCOUNT_COMPLETED",
  "FUNDED_KYC_NOT_APPROVED",
  "FUNDED_CAPACITY_EXCEEDED",
  "FUNDED_ACTIVATION_NOT_PENDING",
  "ROLLING_BILLING_NOT_ENABLED",
  "BILLING_INVOICE_BINDING_PENDING",
  "BILLING_INVOICE_VALIDITY_CONFLICT",
  "BILLING_INVOICE_VALIDITY_UNAVAILABLE",
  "BILLING_PROVISIONING_INCOMPLETE",
  "BILLING_RELEASE_NOT_HELD",
  "BILLING_RELEASE_PAYMENT_REFUNDED",
  "BILLING_RELEASE_INPUT_INVALID",
  "BILLING_OBLIGATION_SETTLEMENT_INVALID",
  "BILLING_STALE_PREVIEW",
] as const;
export type RollingBillingErrorCode = (typeof ROLLING_BILLING_ERROR_CODES)[number];
export const rollingBillingErrorCodeSchema = z.enum(ROLLING_BILLING_ERROR_CODES);

export const rollingObligationPurposeSchema = z.enum(ROLLING_OBLIGATION_PURPOSES);
export const billingObligationStateSchema = z.enum(BILLING_OBLIGATION_STATES);
export const billingPaymentStatusSchema = z.enum(BILLING_PAYMENT_STATUSES);

const couponCode = z.string().trim().min(3).max(64);
const couponVersion = z.string().regex(/^\d+$/);
const affiliateCode = z.string().trim().min(1).max(100);

// ------------------------------------------------------------------------------ requests (trader)

/** POST /billing/subscriptions (`rollingPurchaseSchema`). Header `Idempotency-Key` required. */
export const rollingPurchaseRequestSchema = z
  .object({
    productId: postgresUuidSchema,
    weeks: weeksSchema,
    affiliateCode: affiliateCode.optional(),
    couponCode: couponCode.optional(),
    couponVersion: couponVersion.optional(),
    /** The net the client last confirmed; a different server net answers BILLING_STALE_PREVIEW. */
    expectedNetAmount: usdAmountSchema.optional(),
    /** D-49: the single policy checkbox, exactly true. */
    acceptCheckoutPolicies: z.boolean().optional(),
  })
  .strict();
export type RollingPurchaseRequest = z.infer<typeof rollingPurchaseRequestSchema>;

/** POST /billing/subscriptions/:id/renewals (`rollingRenewalSchema`). Header `Idempotency-Key`. */
export const rollingRenewalRequestSchema = z
  .object({
    weeks: weeksSchema,
    couponCode: couponCode.optional(),
    couponVersion: couponVersion.optional(),
    expectedNetAmount: usdAmountSchema.optional(),
  })
  .strict();
export type RollingRenewalRequest = z.infer<typeof rollingRenewalRequestSchema>;

/**
 * Paid Funded activation (T11): `POST /billing/funded-activations`
 * (`RollingBillingService.issue({kind:'FUNDED_ACTIVATION'})`). No price, plan or size is client
 * supplied (D5 origin price) and there is no coupon field (a Funded activation is never discounted
 * or free, D5/D9). The server refuses another user's Funded shell.
 */
export const rollingFundedActivationRequestSchema = z
  .object({
    fundedAccountId: postgresUuidSchema,
    weeks: weeksSchema,
    affiliateCode: affiliateCode.optional(),
    expectedNetAmount: usdAmountSchema.optional(),
    /** D-49: the single policy checkbox, exactly true. */
    acceptCheckoutPolicies: z.boolean().optional(),
  })
  .strict();
export type RollingFundedActivationRequest = z.infer<typeof rollingFundedActivationRequestSchema>;

/** POST /billing/quotes (`rollingQuoteSchema`): exactly one of productId or subscriptionId. */
export const rollingQuoteRequestSchema = z
  .object({
    productId: postgresUuidSchema.optional(),
    subscriptionId: postgresUuidSchema.optional(),
    weeks: weeksSchema,
    affiliateCode: affiliateCode.optional(),
  })
  .strict()
  .refine((value) => (value.productId === undefined) !== (value.subscriptionId === undefined), {
    message: "Provide exactly one of productId or subscriptionId",
  });
export type RollingQuoteRequest = z.infer<typeof rollingQuoteRequestSchema>;

/** POST /billing/attribution (`attributionEntrySchema`). */
export const rollingAttributionEntryRequestSchema = z.object({ code: affiliateCode }).strict();
export type RollingAttributionEntryRequest = z.infer<typeof rollingAttributionEntryRequestSchema>;

export const rollingAttributionEntryResponseSchema = z
  .object({
    recorded: z.boolean(),
    recordedAt: isoInstantSchema,
    expiresAt: isoInstantSchema,
  })
  .strict();
export type RollingAttributionEntryResponse = z.infer<typeof rollingAttributionEntryResponseSchema>;

// ------------------------------------------------------------------------------ responses (trader)

/** `AffiliateDiscountResolution` of the pricing preview. */
export const rollingQuoteDiscountSchema = z
  .object({
    source: z.enum(AFFILIATE_DISCOUNT_SOURCES),
    versionId: postgresUuidSchema.nullable(),
    discount: usdAmountSchema,
    net: usdAmountSchema,
  })
  .strict();

/**
 * `PricingPreview`: POST /billing/quotes and GET /admin/affiliate-pricing/preview. `size` is the
 * `NUMERIC(24,8)` text of the account size (e.g. `10000.00000000`).
 */
export const rollingQuoteResponseSchema = z
  .object({
    plan: rollingPlanSchema,
    size: usdAmountSchema,
    weeks: weeksSchema,
    priceVersionId: postgresUuidSchema,
    priceVersion: z.number().int().min(1),
    unitPrice: usdAmountSchema,
    gross: usdAmountSchema,
    discount: rollingQuoteDiscountSchema,
    net: usdAmountSchema,
    /** D11: commission basis = net USD collected after the bound discount. */
    commissionBasis: usdAmountSchema,
    policyBlockedReason: z.literal("UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED").nullable(),
  })
  .strict();
export type RollingQuoteResponse = z.infer<typeof rollingQuoteResponseSchema>;

/**
 * `RollingObligationView`: the immutable quote of an issued rolling invoice (response of
 * POST /billing/subscriptions, /subscriptions/:id/renewals and /funded-activations).
 */
export const rollingObligationViewSchema = z
  .object({
    policyBlockedReason: z.string().min(1).max(100).nullable().optional(),
    subscriptionId: postgresUuidSchema,
    obligationId: postgresUuidSchema,
    purpose: rollingObligationPurposeSchema,
    purchasedWeeks: weeksSchema,
    /** `purchasedWeeks * 604800` as a decimal string (bigint). */
    durationSeconds: z.string().regex(/^[1-9]\d{0,17}$/),
    unitPrice: usdAmountSchema,
    baseAmount: usdAmountSchema,
    discountAmount: usdAmountSchema,
    /** Net payable and commission basis. */
    amount: usdAmountSchema,
    currency: z.literal("USD"),
    discountSource: z.enum(ROLLING_DISCOUNT_SOURCES),
    commissionCategory: z.enum(ROLLING_COMMISSION_CATEGORIES),
    priceVersionId: postgresUuidSchema,
    evaluationChallengeId: postgresUuidSchema.nullable(),
    state: billingObligationStateSchema,
  })
  .strict();
export type RollingObligationView = z.infer<typeof rollingObligationViewSchema>;

/** 409 `BILLING_STALE_PREVIEW` details: the server net the client must reconfirm. */
export const rollingStalePreviewDetailsSchema = z
  .object({ net: usdAmountSchema.nullable() })
  .strict();

/** `IssueResult` after the controller maps a refusal to a 409 (the 2xx body is always ISSUED). */
export const rollingIssueResponseSchema = rollingObligationViewSchema;

/** POST /admin/billing/obligations/:id/release-held-receipt body (`releaseHeldReceiptSchema`). */
export const releaseHeldReceiptRequestSchema = z.object({ reason: adminReasonSchema }).strict();
export type ReleaseHeldReceiptRequest = z.infer<typeof releaseHeldReceiptRequestSchema>;

/** `ReleaseHeldReceiptResult`. */
export const releaseHeldReceiptResponseSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("GRANTED"),
      released: z.literal(true),
      kind: z.enum(ROLLING_GRANT_KINDS),
      periodId: postgresUuidSchema,
      startText: isoInstantSchema,
      endText: isoInstantSchema,
    })
    .strict(),
  z.object({ outcome: z.literal("STILL_HELD"), reason: z.string().min(1).max(200) }).strict(),
  z.object({ outcome: z.literal("REPLAYED") }).strict(),
]);
export type ReleaseHeldReceiptResponse = z.infer<typeof releaseHeldReceiptResponseSchema>;

// ------------------------------------------------------------------- rolling subscription read DTO

/** Committed coverage grant (`billing_periods`, kind INITIAL | ADVANCE | LATE). Immutable. */
export const rollingCoverageGrantSchema = z
  .object({
    kind: z.enum(ROLLING_GRANT_KINDS),
    periodId: postgresUuidSchema,
    purchasedWeeks: weeksSchema,
    durationSeconds: z.string().regex(/^[1-9]\d{0,17}$/),
    /** Committed coverage start (the instant the grant starts). */
    startsAt: isoInstantSchema,
    /** Committed coverage end: the new `paidThrough` once the grant is committed. */
    endsAt: isoInstantSchema,
    previousPaidThrough: isoInstantSchema.nullable(),
    activatedAt: isoInstantSchema.nullable(),
  })
  .strict();
export type RollingCoverageGrant = z.infer<typeof rollingCoverageGrantSchema>;

/** Payment identity and status of an obligation. */
export const rollingPaymentRefSchema = z
  .object({
    /** `payments.public_payment_id`. */
    paymentId: z.string().min(1).max(64),
    status: billingPaymentStatusSchema,
    checkoutLink: z.string().url().max(2048).nullable(),
    expiresAt: isoInstantSchema.nullable(),
  })
  .strict();

/** One rolling invoice record: immutable quote, provider validity, payment and the grant it earned. */
export const rollingObligationRecordSchema = z
  .object({
    obligationId: postgresUuidSchema,
    subscriptionId: postgresUuidSchema,
    purpose: rollingObligationPurposeSchema,
    state: billingObligationStateSchema,
    purchasedWeeks: weeksSchema,
    durationSeconds: z.string().regex(/^[1-9]\d{0,17}$/),
    unitPrice: usdAmountSchema,
    priceVersionId: postgresUuidSchema,
    baseAmount: usdAmountSchema,
    discountAmount: usdAmountSchema,
    amount: usdAmountSchema,
    currency: z.literal("USD"),
    discountSource: z.enum(ROLLING_DISCOUNT_SOURCES),
    commissionCategory: z.enum(ROLLING_COMMISSION_CATEGORIES),
    /** Immutable invoice validity (the provider's), never a calendar deadline. */
    invoiceIssuedAt: isoInstantSchema.nullable(),
    invoiceValidUntil: isoInstantSchema.nullable(),
    settledAt: isoInstantSchema.nullable(),
    payment: rollingPaymentRefSchema.nullable(),
    /** Present only once a grant is committed. */
    coverageGrant: rollingCoverageGrantSchema.nullable(),
    /**
     * Estimated end if the invoice were granted now (`now + durationSeconds`, or `paidThrough +
     * durationSeconds` when advance): an estimate, always distinct from `coverageGrant.endsAt`.
     * `null` once committed or when no estimate is possible.
     */
    estimatedEndAt: isoInstantSchema.nullable(),
    createdAt: isoInstantSchema,
  })
  .strict();
export type RollingObligationRecord = z.infer<typeof rollingObligationRecordSchema>;

/**
 * The rolling subscription read DTO (design 4.1). No `renewalAnchor`, payment-window,
 * `nextRenewalDeadline`, `unlockFee`/`fundedUnlockEligible` or neutral cycle key exists here.
 */
export const rollingSubscriptionSchema = z
  .object({
    model: z.literal("ROLLING"),
    subscriptionId: postgresUuidSchema,
    scope: z.enum(ACCOUNT_LIFECYCLE_SCOPES),
    plan: rollingPlanSchema,
    /** `NUMERIC(24,8)` text, e.g. `10000.00000000`. */
    accountSize: usdAmountSchema,
    target: z
      .object({
        lifecycleId: postgresUuidSchema.nullable(),
        evaluationChallengeId: postgresUuidSchema.nullable(),
        fundedAccountId: postgresUuidSchema.nullable(),
        tradingAccountId: postgresUuidSchema.nullable(),
        publicAccountId: z.string().min(1).max(64).nullable(),
      })
      .strict(),
    priceVersionId: postgresUuidSchema.nullable(),
    priceVersion: versionStringSchema.nullable(),
    unitPrice: usdAmountSchema.nullable(),
    activatedAt: isoInstantSchema.nullable(),
    paidThrough: isoInstantSchema.nullable(),
    unpaidTerminationAt: isoInstantSchema.nullable(),
    coverage: z.enum(ACCOUNT_SUBSCRIPTION_COVERAGES),
    lifecycleState: z.enum(ACCOUNT_LIFECYCLE_STATES).nullable(),
    blockers: z.array(z.enum(ACCOUNT_LIFECYCLE_ERROR_CODES)).max(16),
    /** Server decisions; a client never derives offered weeks or renewal rights. */
    canRenew: z.boolean(),
    purchasableWeeks: z.array(weeksSchema).max(8),
    currentObligation: rollingObligationRecordSchema.nullable(),
  })
  .strict();
export type RollingSubscription = z.infer<typeof rollingSubscriptionSchema>;

/**
 * Legacy calendar subscription, explicitly historical read evidence of a settled contract (Phase 10).
 * It carries no unlock fee, renewal deadline or payment window: nothing here can be acted on. Never
 * produced for a rolling row. `renewalAnchor`, `paidThrough` and `billingState` are the paid-contract record.
 */
export const legacyHistoricalSubscriptionSchema = z
  .object({
    historical: z.literal(true),
    subscriptionId: postgresUuidSchema,
    productId: postgresUuidSchema.optional(),
    accountSize: decimalStringSchema,
    weeklyFee: decimalStringSchema,
    billingState: z.string().min(1).max(40),
    paidThrough: isoInstantSchema.nullable(),
    renewalAnchor: isoInstantSchema.nullable(),
    evaluationChallengeId: postgresUuidSchema.nullable(),
    fundedAccountId: postgresUuidSchema.nullable(),
  })
  .strict();
export type LegacyHistoricalSubscription = z.infer<typeof legacyHistoricalSubscriptionSchema>;

/** Legacy calendar obligation row, as the current dashboard returns it (snake_case, historical). */
export const legacyHistoricalPaymentSchema = z
  .object({
    historical: z.literal(true),
    obligation_id: postgresUuidSchema,
    subscription_id: postgresUuidSchema,
    purpose: z.string().min(1).max(60),
    amount: decimalStringSchema,
    period_start: isoInstantSchema.nullable(),
    period_end: isoInstantSchema.nullable(),
    deadline: isoInstantSchema.nullable(),
    obligation_state: z.string().min(1).max(40),
    invoice_issued_at: isoInstantSchema.nullable(),
    invoice_valid_until: isoInstantSchema.nullable(),
    settled_at: isoInstantSchema.nullable(),
    payment_id: z.string().min(1).max(64).nullable(),
    payment_status: z.string().min(1).max(40).nullable(),
    checkout_link: z.string().max(2048).nullable(),
  })
  .strict();
export type LegacyHistoricalPayment = z.infer<typeof legacyHistoricalPaymentSchema>;

/**
 * GET /billing/dashboard, rolling-aware. A user may own both kinds, so the two branches are
 * separate arrays dispatched per subscription's actual rolling marker.
 */
export const rollingBillingDashboardSchema = z
  .object({
    asOf: isoInstantSchema,
    rolling: z
      .object({
        subscriptions: z.array(rollingSubscriptionSchema).max(100),
        obligations: z.array(rollingObligationRecordSchema).max(200),
      })
      .strict(),
    historical: z
      .object({
        legacySubscriptions: z.array(legacyHistoricalSubscriptionSchema).max(100),
        legacyPayments: z.array(legacyHistoricalPaymentSchema).max(200),
      })
      .strict(),
    page: z.number().int().min(0),
    nextPage: z.number().int().min(1).nullable(),
  })
  .strict();
export type RollingBillingDashboard = z.infer<typeof rollingBillingDashboardSchema>;

/** GET /billing/payments/:id (unchanged invoice link read). */
export const billingInvoiceSchema = z
  .object({
    paymentId: z.string().min(1).max(64),
    status: billingPaymentStatusSchema,
    amount: usdAmountSchema,
    checkoutLink: z.string().max(2048).nullable(),
    expiresAt: isoInstantSchema.nullable(),
  })
  .strict();
export type BillingInvoice = z.infer<typeof billingInvoiceSchema>;

/** GET /admin/billing read branches follow the same model discriminator. */
export const adminRollingBillingReadSchema = z
  .object({
    asOf: isoInstantSchema,
    rolling: z
      .object({
        subscriptions: z
          .array(rollingSubscriptionSchema.extend({ userId: postgresUuidSchema }).strict())
          .max(200),
        obligations: z
          .array(
            rollingObligationRecordSchema
              .extend({
                reviewReason: z.string().max(1000).nullable(),
                affiliateCodeId: postgresUuidSchema.nullable(),
              })
              .strict(),
          )
          .max(200),
      })
      .strict(),
    historical: z
      .object({
        legacySubscriptions: z.array(z.looseObject({ historical: z.literal(true) })).max(200),
        legacyObligations: z.array(z.looseObject({ historical: z.literal(true) })).max(200),
      })
      .strict(),
    page: z.number().int().min(0),
    nextPage: z.number().int().min(1).nullable(),
  })
  .strict();
export type AdminRollingBillingRead = z.infer<typeof adminRollingBillingReadSchema>;

// -------------------------------------------------------------------------- payout eligibility view

export const ROLLING_PAYOUT_BLOCKERS = [
  "PAYOUT_ACCOUNT_NOT_ACTIVE",
  "PAYOUT_SUBSCRIPTION_NOT_ACTIVE",
  "PAYOUT_BALANCE_BELOW_ELIGIBILITY",
  "PAYOUT_KYC_REQUIRED",
  "PAYOUT_ACTIVE_EXISTS",
  "PAYOUT_OPEN_POSITIONS",
] as const;
export type RollingPayoutBlocker = (typeof ROLLING_PAYOUT_BLOCKERS)[number];

/** Proceed-held state: PAID, REJECTED and CANCELLED payouts each stay held until explicit Proceed. */
export const payoutProceedHoldViewSchema = z
  .object({
    held: z.boolean(),
    payoutId: postgresUuidSchema.nullable(),
    payoutStatus: z.enum(PAYOUT_PROCEED_PAYOUT_STATUSES).nullable(),
    since: isoInstantSchema.nullable(),
  })
  .strict()
  .refine((hold) => hold.held === (hold.payoutId !== null), {
    message: "held requires a payoutId and no hold carries none",
  });
export type PayoutProceedHoldView = z.infer<typeof payoutProceedHoldViewSchema>;

/**
 * GET /payouts/eligibility, ROLLING branch (`DrizzleUniversalPayoutService.eligibility`). The neutral
 * `paymentWindowOpen`, `cycleOpen`, `billingAllowed`, `cycleStartedAt` and `eligibleAt` keys the
 * service currently emits are NOT part of this contract (Phase 7 OI-7; API-B removes them from the
 * rolling branch).
 */
export const rollingPayoutEligibilitySchema = z
  .object({
    model: z.literal("ROLLING"),
    fundedAccountId: postgresUuidSchema,
    fundedAccountStatus: z.string().min(1).max(40),
    tradingAccountStatus: z.string().min(1).max(40),
    kycApproved: z.boolean(),
    hasActivePayout: z.boolean(),
    openPositionCount: z.number().int().min(0),
    pendingOrderCount: z.number().int().min(0),
    /** Current paid payout count (server authority; drives the five-payout full-amount rule). */
    paidPayoutCount: z.number().int().min(0),
    nextPayoutNumber: z.number().int().min(1),
    minimumMet: z.boolean(),
    lifecycleState: z.enum(ACCOUNT_LIFECYCLE_STATES),
    entitled: z.boolean(),
    activeHoldReasons: z.array(accountLifecycleHoldReasonSchema).max(8),
    blockers: z.array(z.enum(ROLLING_PAYOUT_BLOCKERS)).max(8),
    /** Trader split percent per payout number, 60/70/80/90/100. */
    payoutProgression: z.array(percentAmountSchema).max(10),
    balanceThreshold: usdAmountSchema,
    /** Minimum partial gross (two percent of principal); relevant when `requiresFullAmount` is false. */
    minimumGrossAmount: usdAmountSchema,
    /** The exact amount a full request must carry; prefill the form with this exact string. */
    eligibleGrossAmount: usdAmountSchema,
    balanceEligible: z.boolean(),
    /** True for the first five payouts: the request must equal `eligibleGrossAmount` exactly. */
    requiresFullAmount: z.boolean(),
    settlementMode: z.enum(PAYOUT_SETTLEMENT_MODES),
    nextTraderSplitPct: percentAmountSchema,
    proceedHold: payoutProceedHoldViewSchema,
  })
  .strict()
  .refine((view) => view.requiresFullAmount === (view.settlementMode === "FULL"), {
    message: "settlementMode FULL is exactly requiresFullAmount",
  });
export type RollingPayoutEligibility = z.infer<typeof rollingPayoutEligibilitySchema>;

/**
 * GET /payouts/eligibility. The legacy calendar arm is retired (Phase 10): an account without a
 * lifecycle mapping is refused (`PAYOUT_LIFECYCLE_UNMAPPED`) instead of answered, so only the
 * ROLLING branch exists.
 */
export const payoutEligibilitySchema = rollingPayoutEligibilitySchema;
export type PayoutEligibility = z.infer<typeof payoutEligibilitySchema>;

/** POST /admin/payouts/:payoutId/proceed body (`payoutProceedSchema`). */
export const payoutProceedRequestSchema = z
  .object({
    expectedPayoutVersion: versionStringSchema,
    expectedLifecycleVersion: versionStringSchema,
    reason: adminReasonSchema,
  })
  .strict();
export type PayoutProceedRequest = z.infer<typeof payoutProceedRequestSchema>;

/** `PayoutProceedResult` of POST /admin/payouts/:payoutId/proceed. */
export const payoutProceedResultSchema = z
  .object({
    authorizationId: postgresUuidSchema,
    payoutId: postgresUuidSchema,
    holdId: postgresUuidSchema,
    lifecycleId: postgresUuidSchema,
    authorizedAt: isoInstantSchema,
    payoutStatus: z.enum(PAYOUT_PROCEED_PAYOUT_STATUSES),
    resultingPermissions: z
      .object({
        tradingAccountStatus: z.literal("ACTIVE"),
        fundedAccountStatus: z.literal("ACTIVE"),
        remainingActiveHolds: z.literal(0),
      })
      .strict(),
    replayed: z.boolean(),
    lifecycleState: z.string().min(1).max(40),
  })
  .strict();
export type PayoutProceedResult = z.infer<typeof payoutProceedResultSchema>;

export const PAYOUT_PROCEED_BLOCKER_CODES = [
  "PAYOUT_PROCEED_NO_HOLD",
  "PAYOUT_PROCEED_LINEAGE",
  "PAYOUT_PROCEED_PAYOUT_NOT_SETTLED",
  "PAYOUT_PROCEED_STALE_VERSION",
  "PAYOUT_PROCEED_RECONCILIATION_PENDING",
  "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
  "PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE",
  "PAYOUT_PROCEED_LIQUIDATION_PENDING",
  "PAYOUT_PROCEED_EXPOSURE",
  "PAYOUT_PROCEED_OTHER_HOLD",
  "PAYOUT_PROCEED_ACCOUNT_STATE",
] as const;
export type PayoutProceedBlockerCode = (typeof PAYOUT_PROCEED_BLOCKER_CODES)[number];

/**
 * GET /admin/payouts/:payoutId/proceed-preview (`PayoutProceedService.preview`). `facts` is null when
 * there is no lifecycle authority (then `blockers` is `["PAYOUT_PROCEED_NO_HOLD"]`). No wallet or
 * provider payload exists here.
 */
export const payoutProceedPreviewSchema = z
  .object({
    blockers: z.array(z.enum(PAYOUT_PROCEED_BLOCKER_CODES)).max(16),
    facts: z
      .object({
        payoutId: postgresUuidSchema,
        payoutFundedAccountId: postgresUuidSchema.nullable(),
        lifecycleFundedAccountId: postgresUuidSchema.nullable(),
        payoutStatus: z.string().min(1).max(40),
        payoutVersion: versionStringSchema,
        lifecycleVersion: versionStringSchema,
        lifecycleState: z.string().min(1).max(40),
        holdId: postgresUuidSchema.nullable(),
        holdVersion: versionStringSchema.nullable(),
        transferOutcomeState: z.string().min(1).max(40).nullable(),
        transferReconciliationStatus: z.string().min(1).max(40).nullable(),
        coverageActive: z.boolean(),
        unreconciledIntentCount: z.number().int().min(0),
        openPositionCount: z.number().int().min(0),
        workingOrderCount: z.number().int().min(0),
        otherActiveHoldCount: z.number().int().min(0),
        fundedStatus: z.string().min(1).max(40),
        instanceStatus: z.string().min(1).max(40),
        tradingStatus: z.string().min(1).max(40),
        lockReason: z.string().min(1).max(60).nullable(),
        terminalDue: z.boolean(),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type PayoutProceedPreview = z.infer<typeof payoutProceedPreviewSchema>;

// -------------------------------------------------------------------------------- affiliate own read

export const AFFILIATE_WITHDRAWAL_STATUSES = [
  "REQUESTED",
  "APPROVED",
  "REJECTED",
  "PAYMENT_UNKNOWN",
  "PAID",
] as const;
export type AffiliateWithdrawalStatus = (typeof AFFILIATE_WITHDRAWAL_STATUSES)[number];
export const AFFILIATE_WITHDRAWAL_ATTEMPT_OUTCOMES = [
  "SENT_UNCONFIRMED",
  "CONFIRMED",
  "NOT_SENT_PROVEN",
] as const;
/** Spec 18.6: any day, at least this amount. A display constant; the server is the authority. */
export const AFFILIATE_WITHDRAWAL_MINIMUM_USD = "100.00000000" as const;

/** `WithdrawalView`: never the wallet (network, asset and the hash tail only). */
export const affiliateWithdrawalViewSchema = z
  .object({
    id: postgresUuidSchema,
    affiliateId: postgresUuidSchema,
    amount: usdAmountSchema,
    status: z.enum(AFFILIATE_WITHDRAWAL_STATUSES),
    destinationNetwork: z.string().min(1).max(64),
    destinationAsset: z.string().min(1).max(16),
    walletHashTail: z.string().min(1).max(64),
    requestedAt: isoInstantSchema,
    decidedAt: isoInstantSchema.nullable(),
    decidedByAdminId: postgresUuidSchema.nullable(),
    decisionReason: z.string().max(1000).nullable(),
    settledAt: isoInstantSchema.nullable(),
    settlementReference: z.string().max(256).nullable(),
    ledgerTransactionId: postgresUuidSchema.nullable(),
    version: z.number().int().min(0),
  })
  .strict();
export type AffiliateWithdrawalView = z.infer<typeof affiliateWithdrawalViewSchema>;

/**
 * SEND_UNKNOWN safe state: the transfer outcome is uncertain (status PAYMENT_UNKNOWN, attempt
 * outcome SENT_UNCONFIRMED). Clients show the safe state and never retry or resubmit a transfer.
 */
export function isAffiliateWithdrawalSendUnknown(
  view: Pick<AffiliateWithdrawalView, "status">,
): boolean {
  return view.status === "PAYMENT_UNKNOWN";
}

/** `AffiliateBalance` (GET /affiliate/balance; `null` data when the user has no profile). */
export const affiliateBalanceSchema = z
  .object({
    affiliateId: postgresUuidSchema,
    lifetimeRenewals: z.string().regex(/^(0|[1-9]\d{0,17})$/),
    achievedTier: z.number().int().min(0).max(7),
    commissionRecognized: usdAmountSchema,
    withdrawalReserved: usdAmountSchema,
    withdrawalPaid: usdAmountSchema,
    /** recognized - reserved - paid. */
    available: usdAmountSchema,
  })
  .strict();
export type AffiliateBalance = z.infer<typeof affiliateBalanceSchema>;

/** One immutable recognition event (`affiliate_commission_events`) with its snapshot rates. */
export const affiliateCommissionEventViewSchema = z
  .object({
    id: postgresUuidSchema,
    paymentId: z.string().min(1).max(64),
    category: z.enum(["FIRST_PURCHASE", "ORDINARY_RENEWAL", "REACTIVATION"]),
    allocatedWeeks: z.number().int().min(1),
    countedWeeks: z.number().int().min(0),
    countBefore: z.string().regex(/^(0|[1-9]\d{0,17})$/),
    countAfter: z.string().regex(/^(0|[1-9]\d{0,17})$/),
    tierBefore: z.number().int().min(0).max(7),
    tierAfter: z.number().int().min(0).max(7),
    /** Rates in force at issuance, snapshotted on the event; never recomputed. */
    defaultRate: percentAmountSchema,
    overrideRate: percentAmountSchema.nullable(),
    effectiveRate: percentAmountSchema,
    /** Net USD collected after the bound discount (D11). */
    netBasis: usdAmountSchema,
    commissionAmount: usdAmountSchema,
    recognizedAt: isoInstantSchema,
  })
  .strict();
export type AffiliateCommissionEventView = z.infer<typeof affiliateCommissionEventViewSchema>;

/**
 * Affiliate own read (design 4.1): profile and codes with permanent tier, lifetime count, rates,
 * and the money split. Replaces `subsequentRate` / `unlockBasis` / flat `firstPurchaseRate` for
 * rolling results. `asOf` and `currency` always present.
 */
export const affiliateOwnReadSchema = z
  .object({
    asOf: isoInstantSchema,
    currency: z.literal("USD"),
    codes: z
      .array(
        z
          .object({
            code: z.string().min(1).max(100),
            status: z.enum(["ACTIVE", "INACTIVE"]),
          })
          .strict(),
      )
      .max(50),
    attribution: z
      .object({
        code: z.string().min(1).max(100).nullable(),
        qualifyingPurchaseCount: z.string().regex(/^(0|[1-9]\d{0,17})$/),
        recordedAt: isoInstantSchema.nullable(),
        expiresAt: isoInstantSchema.nullable(),
      })
      .strict()
      .nullable(),
    /** Permanent tier and the lifetime renewal count; no monthly reset. */
    tier: z
      .object({
        achievedTier: z.number().int().min(0).max(7),
        lifetimeRenewals: z.string().regex(/^(0|[1-9]\d{0,17})$/),
        nextThreshold: z
          .string()
          .regex(/^[1-9]\d{0,17}$/)
          .nullable(),
        /** The ordinary-renewal rate a newly issued invoice would use now (tier default). */
        currentOrdinaryRate: percentAmountSchema,
      })
      .strict(),
    /** Protected snapshot rates (first purchase and reactivation), never overridable. */
    protectedRates: z
      .object({ firstPurchase: percentAmountSchema, reactivation: percentAmountSchema })
      .strict(),
    balance: z
      .object({
        recognized: usdAmountSchema,
        available: usdAmountSchema,
        reserved: usdAmountSchema,
        paid: usdAmountSchema,
      })
      .strict(),
    withdrawalMinimum: usdAmountSchema,
    commissions: z.array(affiliateCommissionEventViewSchema).max(200),
    withdrawals: z.array(affiliateWithdrawalViewSchema).max(200),
    page: z.number().int().min(0),
    nextPage: z.number().int().min(1).nullable(),
  })
  .strict();
export type AffiliateOwnRead = z.infer<typeof affiliateOwnReadSchema>;

type PayoutWalletChain = "BTC" | "TRON" | "ETHEREUM" | "BSC";

/** The payout network names the API accepts (apps/api payout-rail.ts) and the chain of each. */
const PAYOUT_NETWORK_CHAINS: Readonly<Record<string, PayoutWalletChain>> = Object.freeze({
  BTC: "BTC",
  BITCOIN: "BTC",
  BITCOIN_MAINNET: "BTC",
  TRC20: "TRON",
  TRON: "TRON",
  TRON_TRC20: "TRON",
  TRX: "TRON",
  ERC20: "ETHEREUM",
  ETH: "ETHEREUM",
  ETHEREUM: "ETHEREUM",
  ETHEREUM_ERC20: "ETHEREUM",
  BEP20: "BSC",
  BSC: "BSC",
  BNB: "BSC",
  BSC_BEP20: "BSC",
});
const PAYOUT_CHAIN_ASSET: Readonly<Record<PayoutWalletChain, "BTC" | "USDT">> = Object.freeze({
  BTC: "BTC",
  TRON: "USDT",
  ETHEREUM: "USDT",
  BSC: "USDT",
});

const BASE58 = "[1-9A-HJ-NP-Za-km-z]";
const BECH32 = "[02-9ac-hj-np-z]";
const EVM_WALLET = /^0x[0-9a-fA-F]{40}$/;
/**
 * The address shape of each chain (P2PKH/P2SH or mainnet bech32 of 42 or 62 characters; Tron T +
 * 33 Base58; EVM 0x + 40 hex). The checksums (Base58Check, bech32, EIP-55) are verified by the
 * API (apps/api payout-wallet-address.ts), which stays the authority; this schema runs in the
 * browser too, where node:crypto is not available.
 */
const PAYOUT_WALLET_SHAPES: Readonly<Record<PayoutWalletChain, RegExp>> = Object.freeze({
  BTC: new RegExp(`^(?:[13]${BASE58}{25,34}|bc1(?:${BECH32}{39}|${BECH32}{59}))$`),
  TRON: new RegExp(`^T${BASE58}{33}$`),
  ETHEREUM: EVM_WALLET,
  BSC: EVM_WALLET,
});

/**
 * P-09F: addresses no trader can own (USDT token contracts, zero and burn addresses), refused as a
 * payout or withdrawal destination. A copy of apps/api `PAYOUT_NON_DESTINATION_ADDRESSES`; an API
 * test keeps the two equal. The firm's own wallets are configuration and are refused by the API.
 */
const EVM_NON_DESTINATION_WALLETS = Object.freeze([
  "0xdac17f958d2ee523a2206206994597c13d831ec7",
  "0x55d398326f99059ff775485246999027b3197955",
  "0x0000000000000000000000000000000000000000",
  "0x000000000000000000000000000000000000dead",
]);
export const PAYOUT_NON_DESTINATION_WALLETS: Readonly<
  Record<PayoutWalletChain, readonly string[]>
> = Object.freeze({
  BTC: Object.freeze(["1111111111111111111114oLvT2", "1BitcoinEaterAddressDontSendf59kuE"]),
  TRON: Object.freeze([
    "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    "T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb",
    "TLsV52sRDL79HXGGm9yzwKibb6BeruhUzy",
  ]),
  ETHEREUM: EVM_NON_DESTINATION_WALLETS,
  BSC: EVM_NON_DESTINATION_WALLETS,
});

/** EVM and bech32 letter case carries no identity; Base58 case does. */
function comparableWallet(chain: PayoutWalletChain, wallet: string): string {
  if (chain === "ETHEREUM" || chain === "BSC") return wallet.toLowerCase();
  return /^bc1/i.test(wallet) ? wallet.toLowerCase() : wallet;
}

/** P-09F: the network must be a payout rail for the asset and the wallet an address of that chain. */
const payoutWalletDestinationSchema = z
  .object({
    asset: z.enum(["BTC", "USDT"]),
    network: z.string().trim().min(1).max(64),
    wallet: z.string().trim().min(8).max(256),
    confirmWallet: z.string().trim().min(8).max(256),
  })
  .strict()
  .superRefine((destination, ctx) => {
    const chain = PAYOUT_NETWORK_CHAINS[destination.network.toUpperCase().replace(/[\s-]+/g, "_")];
    if (chain === undefined || PAYOUT_CHAIN_ASSET[chain] !== destination.asset) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["network"],
        message: "Unsupported network for this asset",
      });
      return;
    }
    const wallet = destination.wallet;
    // All-upper bech32 is valid; mixed case is not (the API refuses it too).
    const shaped = chain === "BTC" && /^BC1[0-9A-Z]+$/.test(wallet) ? wallet.toLowerCase() : wallet;
    const comparable = comparableWallet(chain, wallet);
    if (
      !PAYOUT_WALLET_SHAPES[chain].test(shaped) ||
      PAYOUT_NON_DESTINATION_WALLETS[chain].some(
        (refused) => comparableWallet(chain, refused) === comparable,
      )
    )
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wallet"],
        message: "Wallet address is not valid for this network",
      });
  });

/** POST /affiliate/withdrawals (`ownWithdrawalSchema`); header `Idempotency-Key`. */
export const affiliateWithdrawalRequestSchema = z
  .object({
    amount: usdAmountSchema,
    password: z.string().min(1).max(256),
    destination: payoutWalletDestinationSchema,
  })
  .strict();
export type AffiliateWithdrawalRequest = z.infer<typeof affiliateWithdrawalRequestSchema>;

/** POST /affiliate/withdrawals response (`AffiliateWithdrawalService.request`). Never sends funds. */
export const affiliateWithdrawalRequestResponseSchema = z
  .object({ withdrawal: affiliateWithdrawalViewSchema, replayed: z.boolean() })
  .strict();
export type AffiliateWithdrawalRequestResponse = z.infer<
  typeof affiliateWithdrawalRequestResponseSchema
>;

/** GET /affiliate/withdrawals (`listForUser`, newest first). */
export const affiliateWithdrawalListSchema = z.array(affiliateWithdrawalViewSchema).max(1000);
export * from "./capabilities.js";
