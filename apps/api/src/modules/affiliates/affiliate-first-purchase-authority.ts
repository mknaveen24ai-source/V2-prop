/** FD-1 evidence is immutable recognition, never an invoice or a mutable code pointer. */
import type { DatabaseTransaction, QueryResultRow } from "@propfirm/database";

export interface FirstPurchaseEvidence extends QueryResultRow {
  readonly source: string;
  readonly source_id: string;
  readonly payment_id: string | null;
  readonly eligibility: "CONSUMED" | "UNPROVEN";
}

export interface FirstPurchaseEligibility {
  readonly status: "ELIGIBLE" | "CONSUMED" | "UNPROVEN";
  readonly evidence: readonly FirstPurchaseEvidence[];
}

/** Caller owns the buyer users row FOR UPDATE. No eligibility is consumed by reading. */
export async function readFirstPurchaseEligibility(
  tx: Pick<DatabaseTransaction, "query">,
  input: { buyerUserId: string; affiliateId: string; excludePaymentId?: string },
): Promise<FirstPurchaseEligibility> {
  const evidence = (
    await tx.query<FirstPurchaseEvidence>(
      "SELECT * FROM public.affiliate_first_purchase_evidence($1::uuid,$2::uuid,$3::uuid)",
      [input.buyerUserId, input.affiliateId, input.excludePaymentId ?? null],
    )
  ).rows;
  return {
    status: evidence.some((row) => row.eligibility === "CONSUMED")
      ? "CONSUMED"
      : evidence.length > 0
        ? "UNPROVEN"
        : "ELIGIBLE",
    evidence,
  };
}

export type CommercialPolicyBlock =
  | "FUNDED_REACTIVATION_POLICY_REQUIRED"
  | "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED"
  | "FIRST_PURCHASE_RELATIONSHIP_CONSUMED"
  | "FIRST_PURCHASE_RELATIONSHIP_UNPROVEN"
  | "AFFILIATE_ATTRIBUTION_UNPROVEN"
  | "HISTORICAL_FIRST_PURCHASE_RECONCILIATION_REQUIRED";

/**
 * Before any new grant/provider attempt, under canonical buyer authority. Existing snapshots are
 * read unchanged; the commercial policy decides whether they can still be acted on.
 */
export async function rollingCommercialPolicyBlock(
  tx: Pick<DatabaseTransaction, "query">,
  obligationId: string,
  nowText: string,
): Promise<CommercialPolicyBlock | null> {
  const row = (
    await tx.query<
      {
        user_id: string;
        state: string;
        scope: string | null;
        purpose: string;
        purchased_weeks: number;
        attribution_period_id: string | null;
        affiliate_id: string | null;
        attribution_buyer: string | null;
        code_matches: boolean;
        coverage_expired: boolean;
        commission_category: string | null;
      } & QueryResultRow
    >(
      `SELECT s.user_id,o.state,s.scope,o.purpose,o.purchased_weeks,o.attribution_period_id,
              a.affiliate_id,a.buyer_user_id AS attribution_buyer,
              (a.affiliate_code_id = o.affiliate_code_id) AS code_matches,
              COALESCE(s.paid_through <= $2::timestamptz,false) AS coverage_expired,
              o.commission_category
         FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id
         LEFT JOIN affiliate_attribution_periods a ON a.id=o.attribution_period_id
        WHERE o.id=$1`,
      [obligationId, nowText],
    )
  ).rows[0];
  if (row === undefined) throw new Error("BILLING_OBLIGATION_NOT_FOUND");
  // Historical grants replay unchanged. Report duplicate protected recognition without clawback,
  // reclassification, journal mutation or changing eligibility that was already granted.
  if (row.state === "SETTLED" || row.state === "PROMOTED") {
    if (row.affiliate_id === null) return null;
    const history = await readFirstPurchaseEligibility(tx, {
      buyerUserId: row.user_id,
      affiliateId: row.affiliate_id,
    });
    const payments = new Set(
      history.evidence.filter((e) => e.eligibility === "CONSUMED").map((e) => e.payment_id),
    );
    return payments.size > 1 ? "HISTORICAL_FIRST_PURCHASE_RECONCILIATION_REQUIRED" : null;
  }
  if (
    row.scope === "FUNDED" &&
    row.purpose === "SUBSCRIPTION_RENEWAL" &&
    (row.coverage_expired || row.commission_category === "REACTIVATION")
  )
    return "FUNDED_REACTIVATION_POLICY_REQUIRED";
  const purchase = row.purpose === "SUBSCRIPTION_PURCHASE" || row.purpose === "FUNDED_ACTIVATION";
  if (purchase && row.purchased_weeks > 1 && row.attribution_period_id === null)
    return "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED";
  if (!purchase || row.attribution_period_id === null) return null;
  if (row.affiliate_id === null || row.attribution_buyer !== row.user_id || !row.code_matches)
    return "AFFILIATE_ATTRIBUTION_UNPROVEN";
  const result = await readFirstPurchaseEligibility(tx, {
    buyerUserId: row.user_id,
    affiliateId: row.affiliate_id,
  });
  return result.status === "ELIGIBLE" ? null : `FIRST_PURCHASE_RELATIONSHIP_${result.status}`;
}
