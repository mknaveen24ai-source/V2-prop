import {
  affiliateOwnReadSchema,
  adminRollingBillingReadSchema,
  rollingBillingDashboardSchema,
  rollingObligationRecordSchema,
  rollingSubscriptionSchema,
  type AffiliateOwnRead,
  type AdminRollingBillingRead,
  type RollingBillingDashboard,
  type RollingObligationRecord,
  type RollingSubscription,
} from "@propfirm/contracts/rolling-billing";
import {
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { PROTECTED, TIERS, defaultRate } from "../affiliates/affiliate-policy.js";
import type { LegacyBillingReadPort } from "./legacy-billing-reads.js";
import { safeCheckoutLink } from "../commerce/application/safe-checkout-link.js";

/**
 * Billing and affiliate read model (PV-ROLLING-MODEL-002 Phase 8, design 4.1).
 *
 * Rows are dispatched per subscription's actual rolling marker (`weekly_subscriptions.scope IS NOT
 * NULL`, and `billing_obligations.purchased_weeks IS NOT NULL` for invoices). Rolling DTOs carry no
 * calendar window, next-Monday or unlock key; legacy rows stay under explicitly `historical` records
 * until Phase 9/10. Nothing here writes for a rolling row and none of it registers a sale route.
 */

/** Exact instant text (microseconds, `Z`). Never a JavaScript `Date` round trip. */
const iso = (expression: string): string =>
  `to_char((${expression}) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const INACTIVITY_OR_UNPAID_HOURS = 240;
const SALE_UNAVAILABLE = "ACCOUNT_LIFECYCLE_UNAVAILABLE" as const;

type Blocker = RollingSubscription["blockers"][number];

interface RollingSubscriptionRow extends QueryResultRow {
  id: string;
  user_id: string;
  scope: "EVALUATION" | "FUNDED";
  plan: "ONE_STEP" | "TWO_STEP";
  account_size: string;
  evaluation_challenge_id: string | null;
  funded_account_id: string | null;
  price_version_id: string | null;
  price_version: string | null;
  unit_price: string | null;
  activated_at: string | null;
  paid_through: string | null;
  unpaid_termination_at: string | null;
  coverage: RollingSubscription["coverage"];
  lifecycle_id: string | null;
  lifecycle_state: RollingSubscription["lifecycleState"];
  trading_account_id: string | null;
  public_account_id: string | null;
  active_holds: number;
  liquidation_open: boolean;
}

interface ObligationRow extends QueryResultRow {
  id: string;
  subscription_id: string;
  purpose: string;
  state: string;
  purchased_weeks: number;
  duration_seconds: string;
  unit_price: string;
  price_version_id: string;
  base_amount: string;
  discount_amount: string;
  amount: string;
  discount_source: string;
  commission_category: string;
  invoice_issued_at: string | null;
  invoice_valid_until: string | null;
  settled_at: string | null;
  created_at: string;
  estimated_end_at: string | null;
  review_reason: string | null;
  affiliate_code_id: string | null;
  public_payment_id: string | null;
  payment_status: string | null;
  checkout_link: string | null;
  payment_provider: string | null;
  payment_expires_at: string | null;
  grant_id: string | null;
  grant_kind: string | null;
  grant_weeks: number | null;
  grant_duration_seconds: string | null;
  grant_starts_at: string | null;
  grant_ends_at: string | null;
  grant_previous_paid_through: string | null;
  grant_activated_at: string | null;
}

const SUBSCRIPTION_SQL = (where: string, tail: string) => `
SELECT s.id, s.user_id, s.scope, s.plan, s.account_size::text AS account_size,
       s.evaluation_challenge_id, s.funded_account_id, s.price_version_id,
       pv.version::text AS price_version, pv.unit_price::text AS unit_price,
       ${iso("s.activated_at")} AS activated_at, ${iso("s.paid_through")} AS paid_through,
       ${iso(`s.paid_through + interval '${INACTIVITY_OR_UNPAID_HOURS} hours'`)} AS unpaid_termination_at,
       CASE WHEN l.state IN ('COMPLETED','PERMANENTLY_CLOSED') THEN 'ENDED'
            WHEN s.paid_through IS NULL THEN 'PENDING'
            WHEN s.paid_through > $1::timestamptz THEN 'ACTIVE' ELSE 'EXPIRED' END AS coverage,
       l.id AS lifecycle_id, l.state AS lifecycle_state,
       mapped.trading_account_id, mapped.public_account_id,
       (SELECT count(*)::int FROM account_lifecycle_holds h WHERE h.lifecycle_id = l.id AND h.status = 'ACTIVE') AS active_holds,
       EXISTS (SELECT 1 FROM account_liquidation_intents i WHERE i.lifecycle_id = l.id AND i.state <> 'RECONCILED') AS liquidation_open
  FROM weekly_subscriptions s
  LEFT JOIN subscription_price_versions pv ON pv.id = s.price_version_id
  LEFT JOIN account_lifecycles l
    ON (s.scope = 'EVALUATION' AND l.challenge_id = s.evaluation_challenge_id)
    OR (s.scope = 'FUNDED' AND l.funded_account_id = s.funded_account_id)
  LEFT JOIN LATERAL (
    SELECT m.trading_account_id, a.public_account_id FROM account_lifecycle_accounts m
      JOIN trading_accounts a ON a.id = m.trading_account_id
     WHERE m.lifecycle_id = l.id ORDER BY m.ordinal DESC LIMIT 1
  ) mapped ON true
 WHERE s.scope IS NOT NULL ${where}
 ${tail}`;

const OBLIGATION_SQL = (where: string, tail: string) => `
SELECT o.id, o.subscription_id, o.purpose, o.state, o.purchased_weeks,
       o.duration_seconds::text AS duration_seconds, o.unit_price::text AS unit_price, o.price_version_id,
       (o.amount + o.discount_amount)::text AS base_amount, o.discount_amount::text AS discount_amount,
       o.amount::text AS amount, COALESCE(o.discount_source,'NONE') AS discount_source,
       o.commission_category,
       ${iso("o.invoice_issued_at")} AS invoice_issued_at, ${iso("o.invoice_valid_until")} AS invoice_valid_until,
       ${iso("o.settled_at")} AS settled_at, ${iso("o.created_at")} AS created_at,
       CASE WHEN g.id IS NULL AND o.state IN ('DUE','REVIEW')
            THEN ${iso("GREATEST(COALESCE(s.paid_through, $1::timestamptz), $1::timestamptz) + o.duration_seconds * interval '1 second'")}
       END AS estimated_end_at,
       o.review_reason, o.affiliate_code_id,
       p.public_payment_id, p.status AS payment_status, p.provider_metadata->>'checkoutLink' AS checkout_link, p.provider AS payment_provider,
       ${iso("p.expires_at")} AS payment_expires_at,
       g.id AS grant_id, g.kind AS grant_kind, g.purchased_weeks AS grant_weeks,
       g.duration_seconds::text AS grant_duration_seconds,
       ${iso("g.period_start")} AS grant_starts_at, ${iso("g.period_end")} AS grant_ends_at,
       ${iso("g.previous_paid_through")} AS grant_previous_paid_through, ${iso("g.activated_at")} AS grant_activated_at
  FROM billing_obligations o
  JOIN weekly_subscriptions s ON s.id = o.subscription_id
  LEFT JOIN LATERAL (
    SELECT p.* FROM payments p WHERE p.billing_obligation_id = o.id ORDER BY p.created_at DESC, p.id DESC LIMIT 1
  ) p ON true
  LEFT JOIN billing_periods g ON g.obligation_id = o.id
 WHERE o.purchased_weeks IS NOT NULL ${where}
 ${tail}`;

function obligationRecord(row: ObligationRow): RollingObligationRecord {
  return rollingObligationRecordSchema.parse({
    obligationId: row.id,
    subscriptionId: row.subscription_id,
    purpose: row.purpose,
    state: row.state,
    purchasedWeeks: row.purchased_weeks,
    durationSeconds: row.duration_seconds,
    unitPrice: row.unit_price,
    priceVersionId: row.price_version_id,
    baseAmount: row.base_amount,
    discountAmount: row.discount_amount,
    amount: row.amount,
    currency: "USD",
    discountSource: row.discount_source,
    commissionCategory: row.commission_category,
    invoiceIssuedAt: row.invoice_issued_at,
    invoiceValidUntil: row.invoice_valid_until,
    settledAt: row.settled_at,
    payment:
      row.public_payment_id === null
        ? null
        : {
            paymentId: row.public_payment_id,
            status: row.payment_status,
            // NP-FIX M2: a stored link is exposed only when https on the provider's own host.
            checkoutLink:
              row.payment_provider === null
                ? null
                : safeCheckoutLink(row.payment_provider, row.checkout_link),
            expiresAt: row.payment_expires_at,
          },
    coverageGrant:
      row.grant_id === null
        ? null
        : {
            kind: row.grant_kind,
            periodId: row.grant_id,
            purchasedWeeks: row.grant_weeks,
            durationSeconds: row.grant_duration_seconds,
            startsAt: row.grant_starts_at,
            endsAt: row.grant_ends_at,
            previousPaidThrough: row.grant_previous_paid_through,
            activatedAt: row.grant_activated_at,
          },
    estimatedEndAt: row.estimated_end_at,
    createdAt: row.created_at,
  });
}

/** Sale and renewal stay unavailable until the Phase 9 cutover; the other blockers explain why. */
function blockersOf(row: RollingSubscriptionRow): Blocker[] {
  const blockers: Blocker[] = [SALE_UNAVAILABLE];
  if (row.lifecycle_state === "PENDING_ACTIVATION") blockers.push("ACCOUNT_PENDING_ACTIVATION");
  if (row.lifecycle_state === "PERMANENTLY_CLOSED") blockers.push("ACCOUNT_PERMANENTLY_CLOSED");
  if (row.lifecycle_state === "COMPLETED") blockers.push("ACCOUNT_LIFECYCLE_COMPLETED");
  if (row.coverage === "EXPIRED") blockers.push("ACCOUNT_SUBSCRIPTION_EXPIRED");
  if (row.active_holds > 0) blockers.push("ACCOUNT_HOLD_ACTIVE");
  if (row.liquidation_open) blockers.push("ACCOUNT_LIQUIDATION_PENDING");
  return blockers;
}

function subscriptionDto(
  row: RollingSubscriptionRow,
  current: RollingObligationRecord | undefined,
) {
  return {
    model: "ROLLING" as const,
    subscriptionId: row.id,
    scope: row.scope,
    plan: row.plan,
    accountSize: row.account_size,
    target: {
      lifecycleId: row.lifecycle_id,
      evaluationChallengeId: row.evaluation_challenge_id,
      fundedAccountId: row.funded_account_id,
      tradingAccountId: row.trading_account_id,
      publicAccountId: row.public_account_id,
    },
    priceVersionId: row.price_version_id,
    priceVersion: row.price_version,
    unitPrice: row.unit_price,
    activatedAt: row.activated_at,
    paidThrough: row.paid_through,
    unpaidTerminationAt: row.unpaid_termination_at,
    coverage: row.coverage,
    lifecycleState: row.lifecycle_state,
    blockers: blockersOf(row),
    canRenew: false,
    purchasableWeeks: [] as number[],
    currentObligation: current ?? null,
  };
}

interface CommissionRow extends QueryResultRow {
  id: string;
  payment_id: string;
  category: string;
  allocated_weeks: number;
  counted_weeks: number;
  count_before: string;
  count_after: string;
  tier_before: number;
  tier_after: number;
  default_rate: string;
  override_rate: string | null;
  effective_rate: string;
  net_basis: string;
  commission_amount: string;
  recognized_at: string;
}

interface WithdrawalRow extends QueryResultRow {
  id: string;
  affiliate_id: string;
  amount: string;
  status: string;
  destination_network: string;
  destination_asset: string;
  wallet_hash_tail: string;
  requested_at: string;
  decided_at: string | null;
  decided_by_admin_id: string | null;
  decision_reason: string | null;
  settled_at: string | null;
  settlement_reference: string | null;
  ledger_transaction_id: string | null;
  version: string;
}

const CURRENT_STATES = new Set(["DUE", "REVIEW"]);

/** First DUE/REVIEW obligation per subscription from a newest-first list. */
function currentBySubscription(records: readonly RollingObligationRecord[]) {
  const current = new Map<string, RollingObligationRecord>();
  for (const record of records)
    if (CURRENT_STATES.has(record.state) && !current.has(record.subscriptionId))
      current.set(record.subscriptionId, record);
  return current;
}

async function readOnlySnapshot<T>(
  database: DatabaseClient,
  work: (tx: DatabaseTransaction, now: string) => Promise<T>,
): Promise<T> {
  return withTransaction(database.pool, async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
    return work(tx, (await readDatabaseRiskNow(tx)).text);
  });
}

function nextThreshold(lifetimeRenewals: string): string | null {
  const count = BigInt(lifetimeRenewals);
  const next = TIERS.find((tier) => tier.minRenewals > count);
  return next === undefined ? null : next.minRenewals.toString();
}

export class BillingReadService {
  constructor(
    private readonly database: DatabaseClient,
    private readonly billing: LegacyBillingReadPort,
  ) {}

  /** Trader dashboard: rolling records first, legacy calendar rows only as `historical`. */
  async dashboard(userId: string, page = 0): Promise<RollingBillingDashboard> {
    const snapshot = await readOnlySnapshot(this.database, async (tx, now) => {
      const subscriptions = (
        await tx.query<RollingSubscriptionRow>(
          SUBSCRIPTION_SQL(
            "AND s.user_id = $2",
            "ORDER BY s.created_at DESC, s.id LIMIT 101 OFFSET $3",
          ),
          [now, userId, page * 100],
        )
      ).rows;
      const legacy = await tx.query<
        {
          id: string;
          user_id: string;
          account_size: string;
          product_id: string | null;
        } & QueryResultRow
      >(
        `SELECT s.id, s.user_id, s.account_size::text AS account_size, c.challenge_product_id AS product_id
           FROM weekly_subscriptions s LEFT JOIN challenge_checkouts c ON c.id = s.initial_checkout_id
          WHERE s.scope IS NULL AND s.user_id = $1 ORDER BY s.created_at DESC, s.id LIMIT 101 OFFSET $2`,
        [userId, page * 100],
      );
      const obligations = (
        await tx.query<ObligationRow>(
          OBLIGATION_SQL(
            "AND s.user_id = $2",
            "ORDER BY o.created_at DESC, o.id LIMIT 201 OFFSET $3",
          ),
          [now, userId, page * 200],
        )
      ).rows;
      const legacyPayments = await tx.query(
        `SELECT o.id AS obligation_id, o.subscription_id, o.purpose, o.amount::text AS amount,
                ${iso("o.period_start")} AS period_start, ${iso("o.period_end")} AS period_end,
                ${iso("o.deadline")} AS deadline, o.state AS obligation_state,
                ${iso("o.invoice_issued_at")} AS invoice_issued_at,
                ${iso("o.invoice_valid_until")} AS invoice_valid_until, ${iso("o.settled_at")} AS settled_at,
                p.public_payment_id AS payment_id, p.status AS payment_status,
                p.provider_metadata->>'checkoutLink' AS checkout_link, p.provider AS payment_provider
           FROM billing_obligations o JOIN weekly_subscriptions s ON s.id = o.subscription_id
           LEFT JOIN LATERAL (SELECT p.* FROM payments p WHERE p.billing_obligation_id = o.id
                               ORDER BY p.created_at DESC, p.id DESC LIMIT 1) p ON true
          WHERE o.purchased_weeks IS NULL AND s.user_id = $1
          ORDER BY o.created_at DESC, o.id LIMIT 201 OFFSET $2`,
        [userId, page * 200],
      );
      return {
        now,
        subscriptions,
        legacy: legacy.rows,
        obligations,
        legacyPayments: legacyPayments.rows,
      };
    });
    const records = snapshot.obligations.slice(0, 200).map(obligationRecord);
    const current = currentBySubscription(records);
    const legacySubscriptions = await this.legacySubscriptions(snapshot.legacy.slice(0, 100));
    return rollingBillingDashboardSchema.parse({
      asOf: snapshot.now,
      rolling: {
        subscriptions: snapshot.subscriptions
          .slice(0, 100)
          .map((row) => rollingSubscriptionSchema.parse(subscriptionDto(row, current.get(row.id)))),
        obligations: records,
      },
      historical: {
        legacySubscriptions,
        legacyPayments: snapshot.legacyPayments
          .slice(0, 200)
          .map(({ payment_provider: provider, ...row }) => ({
            historical: true,
            ...row,
            checkout_link:
              typeof provider === "string" && typeof row["checkout_link"] === "string"
                ? safeCheckoutLink(provider, row["checkout_link"])
                : null,
          })),
      },
      page,
      nextPage:
        snapshot.subscriptions.length > 100 ||
        snapshot.legacy.length > 100 ||
        snapshot.obligations.length > 200 ||
        snapshot.legacyPayments.length > 200
          ? page + 1
          : null,
    });
  }

  /**
   * Legacy calendar subscriptions are read-only history (Phase 10): the stored paid-contract facts,
   * flagged `historical`, with no unlock fee, renewal deadline or payment window to act on.
   */
  private async legacySubscriptions(
    ids: readonly {
      id: string;
      user_id: string;
      account_size: string;
      product_id: string | null;
    }[],
  ) {
    return Promise.all(
      ids.map(async (s) => {
        const eligibility = await this.billing.eligibility(s.user_id, s.id);
        return {
          historical: true as const,
          subscriptionId: s.id,
          ...(s.product_id === null ? {} : { productId: s.product_id }),
          accountSize: s.account_size,
          weeklyFee: eligibility.weeklyFee,
          billingState: eligibility.billingState,
          paidThrough: eligibility.paidThrough,
          renewalAnchor: eligibility.renewalAnchor,
          evaluationChallengeId: eligibility.evaluationChallengeId,
          fundedAccountId: eligibility.fundedAccountId,
        };
      }),
    );
  }

  /**
   * The authenticated trader's affiliate read: permanent tier, lifetime count, protected and
   * snapshot rates, immutable net-basis recognition events and the recognized/available/reserved/paid
   * split. Every amount is `NUMERIC(24,8)` text computed by PostgreSQL. No flat-rate or unlock key.
   * Legacy `weekly_affiliate_commissions` history is not part of this response (Admin read keeps it).
   */
  async affiliate(userId: string, page = 0): Promise<AffiliateOwnRead> {
    return readOnlySnapshot(this.database, async (tx, now) => {
      const profile = (
        await tx.query<{ id: string } & QueryResultRow>(
          "SELECT id FROM affiliate_profiles WHERE user_id = $1",
          [userId],
        )
      ).rows[0];
      const codes = await tx.query<{ code: string; status: string } & QueryResultRow>(
        `SELECT c.code_display AS code, c.status FROM affiliate_codes c
           JOIN affiliate_profiles p ON p.id = c.affiliate_id WHERE p.user_id = $1 ORDER BY c.created_at, c.id`,
        [userId],
      );
      const attribution = (
        await tx.query(
          `SELECT c.code_display AS code, ${iso("a.recorded_at")} AS recorded_at,
                  ${iso("a.expires_at")} AS expires_at,
                  COALESCE((SELECT l.qualifying_purchase_count::text FROM affiliate_customer_links l WHERE l.user_id = $1),'0') AS count
             FROM affiliate_attribution_periods a JOIN affiliate_codes c ON c.id = a.affiliate_code_id
            WHERE a.buyer_user_id = $1 AND a.superseded_at IS NULL`,
          [userId],
        )
      ).rows[0] as
        { code: string; recorded_at: string; expires_at: string; count: string } | undefined;
      const zero = "0.00000000";
      const progress =
        profile === undefined
          ? undefined
          : (
              await tx.query<
                {
                  lifetime: string;
                  tier: number;
                  recognized: string;
                  reserved: string;
                  paid: string;
                  available: string;
                } & QueryResultRow
              >(
                `SELECT lifetime_renewals::text AS lifetime, achieved_tier AS tier,
                        commission_recognized::text AS recognized, withdrawal_reserved::text AS reserved,
                        withdrawal_paid::text AS paid,
                        (commission_recognized - withdrawal_reserved - withdrawal_paid)::text AS available
                   FROM affiliate_renewal_progress WHERE affiliate_id = $1`,
                [profile.id],
              )
            ).rows[0];
      const commissions =
        profile === undefined
          ? []
          : (
              await tx.query<CommissionRow>(
                `SELECT e.id, p.public_payment_id AS payment_id, e.category, e.allocated_weeks, e.counted_weeks,
                        e.count_before::text AS count_before, e.count_after::text AS count_after,
                        e.tier_before, e.tier_after, e.default_rate::text AS default_rate,
                        e.override_rate::text AS override_rate, e.effective_rate::text AS effective_rate,
                        e.basis::text AS net_basis, e.commission_amount::text AS commission_amount,
                        ${iso("e.recognized_at")} AS recognized_at
                   FROM affiliate_commission_events e JOIN payments p ON p.id = e.payment_id
                  WHERE e.affiliate_id = $1 ORDER BY e.recognized_at DESC, e.id LIMIT 201 OFFSET $2`,
                [profile.id, page * 200],
              )
            ).rows;
      const withdrawals =
        profile === undefined
          ? []
          : (
              await tx.query<WithdrawalRow>(
                `SELECT id, affiliate_id, amount::text AS amount, status, destination_network, destination_asset,
                        right(wallet_normalized_hash, 4) AS wallet_hash_tail,
                        ${iso("requested_at")} AS requested_at, ${iso("decided_at")} AS decided_at,
                        decided_by_admin_id, decision_reason, ${iso("settled_at")} AS settled_at,
                        settlement_reference, ledger_transaction_id, version::text AS version
                   FROM affiliate_withdrawal_requests WHERE affiliate_id = $1
                  ORDER BY requested_at DESC, id DESC LIMIT 201 OFFSET $2`,
                [profile.id, page * 200],
              )
            ).rows;
      const lifetime = progress?.lifetime ?? "0";
      const tier = progress?.tier ?? 0;
      return affiliateOwnReadSchema.parse({
        asOf: now,
        currency: "USD",
        codes: codes.rows,
        attribution:
          attribution === undefined
            ? null
            : {
                code: attribution.code,
                qualifyingPurchaseCount: attribution.count,
                recordedAt: attribution.recorded_at,
                expiresAt: attribution.expires_at,
              },
        tier: {
          achievedTier: tier,
          lifetimeRenewals: lifetime,
          nextThreshold: nextThreshold(lifetime),
          currentOrdinaryRate: defaultRate(tier),
        },
        protectedRates: {
          firstPurchase: PROTECTED.FIRST_PURCHASE,
          reactivation: PROTECTED.REACTIVATION,
        },
        balance: {
          recognized: progress?.recognized ?? zero,
          available: progress?.available ?? zero,
          reserved: progress?.reserved ?? zero,
          paid: progress?.paid ?? zero,
        },
        withdrawalMinimum: "100.00000000",
        commissions: commissions.slice(0, 200).map((row) => ({
          id: row.id,
          paymentId: row.payment_id,
          category: row.category,
          allocatedWeeks: row.allocated_weeks,
          countedWeeks: row.counted_weeks,
          countBefore: row.count_before,
          countAfter: row.count_after,
          tierBefore: row.tier_before,
          tierAfter: row.tier_after,
          defaultRate: row.default_rate,
          overrideRate: row.override_rate,
          effectiveRate: row.effective_rate,
          netBasis: row.net_basis,
          commissionAmount: row.commission_amount,
          recognizedAt: row.recognized_at,
        })),
        withdrawals: withdrawals.slice(0, 200).map((row) => ({
          id: row.id,
          affiliateId: row.affiliate_id,
          amount: row.amount,
          status: row.status,
          destinationNetwork: row.destination_network,
          destinationAsset: row.destination_asset,
          walletHashTail: row.wallet_hash_tail,
          requestedAt: row.requested_at,
          decidedAt: row.decided_at,
          decidedByAdminId: row.decided_by_admin_id,
          decisionReason: row.decision_reason,
          settledAt: row.settled_at,
          settlementReference: row.settlement_reference,
          ledgerTransactionId: row.ledger_transaction_id,
          version: Number(row.version),
        })),
        page,
        nextPage: commissions.length > 200 || withdrawals.length > 200 ? page + 1 : null,
      });
    });
  }

  /**
   * Admin operations read. Existing operational sections are unchanged (legacy rows only in
   * `subscriptions`/`obligations`); the same model discriminator as the trader dashboard adds
   * `asOf`, `rolling` and `historical` (contract `adminRollingBillingReadSchema`).
   */
  async admin(page = 0) {
    const [
      products,
      subscriptions,
      obligations,
      financial,
      schedules,
      closures,
      attempts,
      commissions,
      workers,
      attribution,
      ledger,
    ] = await Promise.all([
      this.database.query(
        "SELECT p.id,p.account_size,p.base_price,p.billing_kind,p.status FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.status='ACTIVE' AND p.billing_kind='WEEKLY' AND m.status='ACTIVE' AND m.model_code='PROP_VENTURAS_ONE_STEP' AND p.challenge_type='ONE_STEP' ORDER BY p.account_size",
        [],
      ),
      this.database.query(
        "SELECT id,user_id,account_size,weekly_fee,unlock_fee,billing_state,paid_through,renewal_anchor,evaluation_challenge_id,funded_account_id FROM weekly_subscriptions WHERE scope IS NULL ORDER BY updated_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT o.id,o.subscription_id,o.purpose,o.amount,o.commission_basis,o.period_start,o.period_end,o.deadline,o.state,o.invoice_issued_at,o.invoice_valid_until,o.settled_at,o.settlement_identifier,o.waived_from,o.affiliate_code_id,p.public_payment_id,p.status AS payment_status,p.provider,p.provider_reference FROM billing_obligations o LEFT JOIN payments p ON p.billing_obligation_id=o.id WHERE o.purchased_weeks IS NULL ORDER BY o.created_at DESC,o.id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT COALESCE((SELECT sum(o.amount) FROM billing_obligations o WHERE o.state='SETTLED'),0)::text AS settled_obligations,COALESCE((SELECT sum(c.amount) FROM weekly_affiliate_commissions c),0)::text AS recorded_commission_liability,COALESCE((SELECT sum(CASE WHEN e.direction='CREDIT' THEN e.amount ELSE -e.amount END) FROM ledger_entries e WHERE e.ledger_scope='SUBSCRIPTION_REVENUE'),0)::text AS subscription_revenue",
        [],
      ),
      this.database.query(
        "SELECT id,symbol,document,verified_at,created_at FROM instrument_session_schedules ORDER BY verified_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT * FROM friday_close_intents ORDER BY mandatory_close_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT * FROM friday_close_attempts ORDER BY created_at DESC,id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT c.id,c.affiliate_id,c.affiliate_code_id,c.payment_id,c.rate,c.basis,c.amount,c.created_at FROM weekly_affiliate_commissions c ORDER BY c.created_at DESC,c.id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT name,status,last_seen_at,last_completed_at,details FROM worker_heartbeats ORDER BY name",
        [],
      ),
      this.database.query(
        "SELECT l.user_id,l.affiliate_id,c.code_display AS code,l.qualifying_purchase_count,l.updated_at FROM affiliate_customer_links l LEFT JOIN affiliate_codes c ON c.id=l.affiliate_code_id ORDER BY l.updated_at DESC LIMIT 201 OFFSET $1",
        [page * 200],
      ),
      this.database.query(
        "SELECT t.id,t.transaction_type,t.source_id,t.idempotency_key,t.occurred_at,e.ledger_scope,e.direction,e.amount,e.currency FROM ledger_transactions t JOIN ledger_entries e ON e.ledger_transaction_id=t.id WHERE t.transaction_type IN ('WEEKLY_BILLING_RECEIPT','WEEKLY_BILLING_CORRECTION') ORDER BY t.occurred_at DESC,t.id LIMIT 201 OFFSET $1",
        [page * 200],
      ),
    ]);
    const rolling = await readOnlySnapshot(this.database, async (tx, now) => {
      const subs = (
        await tx.query<RollingSubscriptionRow>(
          SUBSCRIPTION_SQL("", "ORDER BY s.updated_at DESC, s.id LIMIT 201 OFFSET $2"),
          [now, page * 200],
        )
      ).rows;
      const records = (
        await tx.query<ObligationRow>(
          OBLIGATION_SQL("", "ORDER BY o.created_at DESC, o.id LIMIT 201 OFFSET $2"),
          [now, page * 200],
        )
      ).rows;
      return { now, subs, records };
    });
    const records = rolling.records.slice(0, 200);
    const current = currentBySubscription(records.map(obligationRecord));
    const read: AdminRollingBillingRead = adminRollingBillingReadSchema.parse({
      asOf: rolling.now,
      rolling: {
        subscriptions: rolling.subs.slice(0, 200).map((row) => ({
          ...subscriptionDto(row, current.get(row.id)),
          userId: row.user_id,
        })),
        obligations: records.map((row) => ({
          ...obligationRecord(row),
          reviewReason: row.review_reason,
          affiliateCodeId: row.affiliate_code_id,
        })),
      },
      historical: {
        legacySubscriptions: subscriptions.rows
          .slice(0, 200)
          .map((row) => ({ historical: true, ...row })),
        legacyObligations: obligations.rows
          .slice(0, 200)
          .map((row) => ({ historical: true, ...row })),
      },
      page,
      nextPage:
        [
          subscriptions,
          obligations,
          schedules,
          closures,
          attempts,
          commissions,
          attribution,
          ledger,
        ].some((r) => r.rows.length > 200) ||
        rolling.subs.length > 200 ||
        rolling.records.length > 200
          ? page + 1
          : null,
    });
    return {
      page,
      nextPage: read.nextPage,
      asOf: read.asOf,
      rolling: read.rolling,
      historical: read.historical,
      workers: workers.rows,
      attribution: attribution.rows.slice(0, 200),
      ledger: ledger.rows.slice(0, 200),
      products: products.rows,
      subscriptions: subscriptions.rows.slice(0, 200),
      obligations: obligations.rows.slice(0, 200),
      financial: financial.rows[0],
      schedules: schedules.rows.slice(0, 200),
      closures: closures.rows.slice(0, 200),
      attempts: attempts.rows.slice(0, 200),
      commissions: commissions.rows.slice(0, 200),
      limit: 200,
    };
  }
}
