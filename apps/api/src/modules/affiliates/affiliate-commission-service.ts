/**
 * Affiliate commission capture and recognition (PV-ROLLING-MODEL-002 spec 18.2, 18.4, D6, D7, D8,
 * D11, D18; design 1.4, 2.1, 4.3).
 *
 * `captureAtIssuance` freezes the override version and the category policy version on the new
 * obligation (later edits never touch an issued invoice) and enforces gates G2/G3/G4: attributed
 * cases that the founder has not configured (D18) are refused, never defaulted.
 *
 * `recognizeInTransaction` recognizes the commission upfront at settlement, on the net collected USD
 * of the obligation (never the crypto quantity), under the per-affiliate `affiliate_renewal_progress`
 * row lock. One starting tier applies to the whole payment (D6). Events are append-only; the
 * `apply_commission_event` trigger moves the lifetime counters in the same statement. The tier of a
 * later part of a D18 multiweek first purchase starts from the previous part's `count_after`.
 *
 * No external call is made here (no provider, HTTP or Redis).
 */
import { randomUUID } from "node:crypto";
import type { DatabaseTransaction, DbInstant, QueryResultRow } from "@propfirm/database";
import { moneyFromString, moneyToString } from "@propfirm/shared/pricing";
import {
  AFFILIATE_POLICY_VERSION,
  allocateCommission,
  startingTierSettlement,
  type CommissionCategory,
  type EventCategory,
  type FirstFundedActivationCategory,
} from "./affiliate-policy.js";
import { readFirstPurchaseEligibility } from "./affiliate-first-purchase-authority.js";
import { instantText } from "./affiliate-attribution-service.js";
import type { AttributionPeriod } from "./affiliate-attribution-service.js";

export type AffiliateCommissionErrorCode =
  | "CATEGORY_POLICY_REQUIRED"
  | "COMMISSION_LEGACY_OBLIGATION"
  | "COMMISSION_BASIS_NOT_POSITIVE"
  | "COMMISSION_OBLIGATION_NOT_FOUND"
  | "COMMISSION_ATTRIBUTION_MISMATCH"
  | "COMMISSION_ALLOCATION_INVALID";

export class AffiliateCommissionError extends Error {
  readonly code: AffiliateCommissionErrorCode;
  constructor(code: AffiliateCommissionErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "AffiliateCommissionError";
    this.code = code;
  }
}

export type OverrideState = "NONE" | "APPLIED";
export type CommissionScope = "EVALUATION" | "FUNDED";

export interface CaptureAtIssuanceInput {
  /** The buyer's current attribution; `null` when unattributed (FD-3 still blocks multiweek first purchases). */
  readonly attribution: Pick<AttributionPeriod, "id" | "affiliateId" | "affiliateCodeId"> | null;
  readonly scope: CommissionScope;
  readonly category: CommissionCategory;
  readonly weeks: number;
  readonly now: DbInstant | Date;
  /** True for the first Funded activation PURCHASE (G4): the policy category must be set, whatever it is. */
  readonly firstFundedActivation?: boolean;
}

export interface CaptureAtIssuanceResult {
  readonly overrideState: OverrideState;
  readonly overrideVersionId: string | null;
  readonly overrideRate: string | null;
  readonly categoryPolicyVersionId: string | null;
}

export interface RecognizeInput {
  readonly payment: { readonly id: string };
  readonly obligation: { readonly id: string };
  readonly now: DbInstant | Date;
  /** The receipt journal of the same payment, recorded in the commission journal metadata. */
  readonly ledgerReceiptId: string | null;
}

export type RecognizeResult =
  | {
      readonly eventIds: readonly string[];
      readonly commissionTotal: string;
      /** True when the payment already had events: nothing was written. */
      readonly replayed: boolean;
    }
  | { readonly skipped: "NO_ATTRIBUTION" };

interface PolicyRow extends QueryResultRow {
  readonly id: string;
  readonly multiweek_first_purchase_allocation: unknown;
  readonly first_funded_activation_category: string | null;
  readonly reactivation_counts_toward_renewals: boolean | null;
}

interface ObligationRow extends QueryResultRow {
  readonly id: string;
  readonly purpose: string;
  readonly commission_basis: string;
  readonly purchased_weeks: number | null;
  readonly commission_category: CommissionCategory | null;
  readonly attribution_period_id: string | null;
  readonly affiliate_code_id: string | null;
  readonly override_state: OverrideState | null;
  readonly override_version_id: string | null;
  readonly override_rate: string | null;
  readonly category_policy_version_id: string | null;
}

interface Part {
  readonly key: string;
  readonly category: EventCategory;
  readonly weeks: number;
}

export interface AllocationPart {
  readonly category: "FIRST_PURCHASE" | "ORDINARY_RENEWAL";
  readonly weeks: number;
}

/**
 * Validates the shape of one D18 multiweek allocation entry: a non-empty list of parts, each with a
 * protected-or-ordinary category and a positive integer week count, summing to `weeks`. Returns the
 * parts or `null` when the entry is absent or incomplete.
 */
export function parseAllocationParts(
  allocation: unknown,
  weeks: number,
): readonly AllocationPart[] | null {
  if (typeof allocation !== "object" || allocation === null || Array.isArray(allocation))
    return null;
  const entry = (allocation as Record<string, unknown>)[String(weeks)];
  if (!Array.isArray(entry) || entry.length === 0) return null;
  const parts: AllocationPart[] = [];
  let sum = 0;
  for (const item of entry as unknown[]) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const { category, weeks: partWeeks, ...rest } = item as Record<string, unknown>;
    if (Object.keys(rest).length > 0) return null;
    if (category !== "FIRST_PURCHASE" && category !== "ORDINARY_RENEWAL") return null;
    if (typeof partWeeks !== "number" || !Number.isSafeInteger(partWeeks) || partWeeks < 1)
      return null;
    sum += partWeeks;
    parts.push(Object.freeze({ category, weeks: partWeeks }));
  }
  return sum === weeks ? parts : null;
}

/** Advisory lock key shared with `AffiliateCategoryPolicyService` (activation takes it exclusively). */
export const CATEGORY_POLICY_LOCK_KEY = "affiliate-category-policy";

/**
 * Reads the ACTIVE category policy after a shared advisory lock, in a statement of its own, so an
 * activation either completes before this issuance or waits for it (a row lock alone would let a
 * READ COMMITTED reader miss the newly activated row).
 */
async function activePolicy(tx: DatabaseTransaction): Promise<PolicyRow | undefined> {
  await tx.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
    CATEGORY_POLICY_LOCK_KEY,
  ]);
  return (
    await tx.query<PolicyRow>(
      `SELECT id, multiweek_first_purchase_allocation, first_funded_activation_category,
              reactivation_counts_toward_renewals
         FROM affiliate_category_policy_versions WHERE status = 'ACTIVE'`,
      [],
    )
  ).rows[0];
}

export class AffiliateCommissionService {
  /**
   * G4 read: the ACTIVE policy's `first_funded_activation_category`, or `null` when no policy is
   * ACTIVE or the value is unset (the caller then refuses an attributed sale). Same shared advisory
   * lock as `captureAtIssuance`, so an activation either precedes this issuance or waits for it.
   */
  async firstFundedActivationCategory(
    tx: DatabaseTransaction,
  ): Promise<FirstFundedActivationCategory | null> {
    const value = (await activePolicy(tx))?.first_funded_activation_category ?? null;
    if (value === null) return null;
    if (value !== "FIRST_PURCHASE" && value !== "ORDINARY_RENEWAL" && value !== "REACTIVATION")
      throw new AffiliateCommissionError("CATEGORY_POLICY_REQUIRED", "first Funded category (G4)");
    return value;
  }

  /**
   * Captures, on an attributed obligation, the versions that decide its commission later.
   *
   * - Override: only `ORDINARY_RENEWAL`; the current non-superseded override row of the code
   *   (`active` -> APPLIED with its rate, otherwise or absent -> NONE). The code row is locked
   *   `FOR SHARE` first so an override edit (which holds it `FOR UPDATE`) either precedes or follows
   *   this issuance entirely (RACE-8); the version is then read by a new statement.
   * - G2 (FD-3 blocks unattributed multiweek first purchases): attributed multiweek first
   *   purchase needs a complete D18 allocation for `weeks`, else `CATEGORY_POLICY_REQUIRED`.
   * - G3 (FD-2): attributed REACTIVATION needs `reactivation_counts_toward_renewals` set.
   * - G4: attributed first Funded activation (FUNDED scope, FIRST_PURCHASE) needs
   *   `first_funded_activation_category` set. Phase 6 owns that sale path.
   */
  async captureAtIssuance(
    tx: DatabaseTransaction,
    input: CaptureAtIssuanceInput,
  ): Promise<CaptureAtIssuanceResult> {
    void input.now;
    const none: CaptureAtIssuanceResult = Object.freeze({
      overrideState: "NONE",
      overrideVersionId: null,
      overrideRate: null,
      categoryPolicyVersionId: null,
    });
    if (input.attribution === null) {
      if (
        input.weeks > 1 &&
        (input.firstFundedActivation === true ||
          input.category === "FIRST_PURCHASE" ||
          input.category === "FIRST_PURCHASE_MULTIWEEK")
      )
        throw new AffiliateCommissionError(
          "CATEGORY_POLICY_REQUIRED",
          "unattributed multiweek purchase (FD-3)",
        );
      return none;
    }
    if (!Number.isSafeInteger(input.weeks) || input.weeks < 1)
      throw new AffiliateCommissionError("COMMISSION_ALLOCATION_INVALID", "weeks");

    let categoryPolicyVersionId: string | null = null;
    const multiweekFirst =
      input.category === "FIRST_PURCHASE_MULTIWEEK" ||
      (input.category === "FIRST_PURCHASE" && input.weeks >= 2);
    const firstFundedActivation =
      input.firstFundedActivation === true ||
      (input.scope === "FUNDED" && input.category === "FIRST_PURCHASE");
    if (multiweekFirst || input.category === "REACTIVATION" || firstFundedActivation) {
      const policy = await activePolicy(tx);
      if (multiweekFirst) {
        // The scope here is the evaluation purchase; the allocation is keyed by the weeks sold.
        if (
          policy === undefined ||
          parseAllocationParts(policy.multiweek_first_purchase_allocation, input.weeks) === null
        )
          throw new AffiliateCommissionError(
            "CATEGORY_POLICY_REQUIRED",
            `multiweek first purchase allocation for ${input.weeks} weeks (G2)`,
          );
      }
      if (input.category === "REACTIVATION") {
        if (policy === undefined || policy.reactivation_counts_toward_renewals === null)
          throw new AffiliateCommissionError(
            "CATEGORY_POLICY_REQUIRED",
            "reactivation count rule (G3)",
          );
      }
      if (firstFundedActivation) {
        if (policy === undefined || policy.first_funded_activation_category === null)
          throw new AffiliateCommissionError(
            "CATEGORY_POLICY_REQUIRED",
            "first Funded activation category (G4)",
          );
      }
      categoryPolicyVersionId = policy?.id ?? null;
    }

    if (input.category !== "ORDINARY_RENEWAL") {
      return Object.freeze({ ...none, categoryPolicyVersionId });
    }
    await tx.query("SELECT id FROM affiliate_codes WHERE id = $1 FOR SHARE", [
      input.attribution.affiliateCodeId,
    ]);
    const override = (
      await tx.query<{ id: string; active: boolean; rate_pct: string | null } & QueryResultRow>(
        `SELECT id, active, rate_pct::text AS rate_pct FROM affiliate_commission_overrides
          WHERE affiliate_code_id = $1 AND category = 'ORDINARY_RENEWAL' AND superseded_at IS NULL`,
        [input.attribution.affiliateCodeId],
      )
    ).rows[0];
    if (override === undefined || !override.active || override.rate_pct === null) {
      return Object.freeze({ ...none, categoryPolicyVersionId });
    }
    return Object.freeze({
      overrideState: "APPLIED" as const,
      overrideVersionId: override.id,
      overrideRate: moneyToString(moneyFromString(override.rate_pct)),
      categoryPolicyVersionId,
    });
  }

  /**
   * Recognizes the commission of a settled rolling payment. Call inside the settlement transaction,
   * after the obligation, subscription and payment locks (lock order: the progress row is last).
   * Replay-safe: a payment that already has events writes nothing.
   */
  async recognizeInTransaction(
    tx: DatabaseTransaction,
    input: RecognizeInput,
  ): Promise<RecognizeResult> {
    const obligation = (
      await tx.query<ObligationRow>(
        `SELECT id, purpose, commission_basis::text AS commission_basis, purchased_weeks, commission_category,
                attribution_period_id, affiliate_code_id, override_state, override_version_id,
                override_rate::text AS override_rate, category_policy_version_id
           FROM billing_obligations WHERE id = $1`,
        [input.obligation.id],
      )
    ).rows[0];
    if (obligation === undefined)
      throw new AffiliateCommissionError("COMMISSION_OBLIGATION_NOT_FOUND");
    if (obligation.purchased_weeks === null)
      throw new AffiliateCommissionError("COMMISSION_LEGACY_OBLIGATION");
    if (obligation.attribution_period_id === null) return { skipped: "NO_ATTRIBUTION" };
    if (obligation.commission_category === null)
      throw new AffiliateCommissionError("COMMISSION_ALLOCATION_INVALID", "category missing");

    const period = (
      await tx.query<
        {
          affiliate_id: string;
          affiliate_code_id: string;
          affiliate_user_id: string;
          buyer_user_id: string;
        } & QueryResultRow
      >(
        `SELECT p.affiliate_id, p.affiliate_code_id, p.buyer_user_id, a.user_id AS affiliate_user_id
           FROM affiliate_attribution_periods p JOIN affiliate_profiles a ON a.id = p.affiliate_id
          WHERE p.id = $1`,
        [obligation.attribution_period_id],
      )
    ).rows[0];
    if (period === undefined || period.affiliate_code_id !== obligation.affiliate_code_id)
      throw new AffiliateCommissionError("COMMISSION_ATTRIBUTION_MISMATCH");

    const at = instantText(input.now);
    const basis = moneyFromString(obligation.commission_basis);
    if (!basis.gt(0)) throw new AffiliateCommissionError("COMMISSION_BASIS_NOT_POSITIVE");

    const payment = (
      await tx.query<{ user_id: string; billing_obligation_id: string | null } & QueryResultRow>(
        "SELECT user_id,billing_obligation_id FROM payments WHERE id=$1",
        [input.payment.id],
      )
    ).rows[0];
    if (
      payment === undefined ||
      payment.user_id !== period.buyer_user_id ||
      payment.billing_obligation_id !== obligation.id
    )
      throw new AffiliateCommissionError("COMMISSION_ATTRIBUTION_MISMATCH");
    // Buyer before affiliate progress: different subscriptions/codes of the same pair serialize.
    await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [period.buyer_user_id]);

    // (1) + (2) the canonical per-affiliate serialization point.
    await tx.query(
      `INSERT INTO affiliate_renewal_progress (affiliate_id, updated_at) VALUES ($1, $2::timestamptz)
         ON CONFLICT (affiliate_id) DO NOTHING`,
      [period.affiliate_id, at],
    );
    const progress = (
      await tx.query<{ lifetime_renewals: string } & QueryResultRow>(
        "SELECT lifetime_renewals::text AS lifetime_renewals FROM affiliate_renewal_progress WHERE affiliate_id = $1 FOR UPDATE",
        [period.affiliate_id],
      )
    ).rows[0];
    if (progress === undefined) throw new Error("AFFILIATE_PROGRESS_MISSING");

    // Replay: the payment was already recognized (the event unique key is the backstop).
    const existing = await tx.query<{ id: string; commission_amount: string } & QueryResultRow>(
      `SELECT id, commission_amount::text AS commission_amount FROM affiliate_commission_events
        WHERE payment_id = $1 AND event_kind = 'RECOGNITION' ORDER BY allocation_key`,
      [input.payment.id],
    );
    if (existing.rows.length > 0) {
      const total = existing.rows.reduce(
        (sum, row) => sum.plus(moneyFromString(row.commission_amount)),
        moneyFromString("0"),
      );
      return {
        eventIds: existing.rows.map((row) => row.id),
        commissionTotal: moneyToString(total),
        replayed: true,
      };
    }

    if (
      obligation.purpose === "SUBSCRIPTION_PURCHASE" ||
      obligation.purpose === "FUNDED_ACTIVATION" ||
      obligation.commission_category === "FIRST_PURCHASE" ||
      obligation.commission_category === "FIRST_PURCHASE_MULTIWEEK"
    ) {
      const eligibility = await readFirstPurchaseEligibility(tx, {
        buyerUserId: period.buyer_user_id,
        affiliateId: period.affiliate_id,
      });
      if (eligibility.status !== "ELIGIBLE")
        throw new AffiliateCommissionError(
          "CATEGORY_POLICY_REQUIRED",
          `first purchase relationship ${eligibility.status}`,
        );
    }

    // The captured category policy (G2/G3) decides the allocation and the reactivation count rule.
    const policy =
      obligation.category_policy_version_id === null
        ? undefined
        : (
            await tx.query<PolicyRow>(
              `SELECT id, multiweek_first_purchase_allocation, first_funded_activation_category,
                      reactivation_counts_toward_renewals
                 FROM affiliate_category_policy_versions WHERE id = $1`,
              [obligation.category_policy_version_id],
            )
          ).rows[0];

    const parts = this.allocation(obligation, obligation.purchased_weeks, policy);
    const split = allocateCommission(moneyToString(basis), parts);

    let count = BigInt(progress.lifetime_renewals);
    const calculated = split.map((part) => {
      const settlement = startingTierSettlement({
        countBefore: count,
        weeks: part.weeks,
        category: part.category,
        overrideRate:
          part.category === "ORDINARY_RENEWAL" && obligation.override_state === "APPLIED"
            ? obligation.override_rate
            : null,
        basis: part.basis,
        reactivationCountsTowardRenewals:
          part.category === "REACTIVATION"
            ? (policy?.reactivation_counts_toward_renewals ?? null)
            : null,
      });
      const row = { part, settlement, countBefore: count };
      count = settlement.countAfter;
      return row;
    });
    const total = calculated.reduce(
      (sum, row) => sum.plus(moneyFromString(row.settlement.commission)),
      moneyFromString("0"),
    );

    // (5) one journal for the payment: DEBIT AFFILIATE_COMMISSION_EXPENSE / CREDIT AFFILIATE_PAYABLE.
    let ledgerTransactionId: string | null = null;
    if (total.gt(0)) {
      const header = randomUUID();
      const key = `affiliate-commission:${input.payment.id}`;
      const inserted = await tx.query<{ id: string } & QueryResultRow>(
        `INSERT INTO ledger_transactions
           (id, transaction_type, source_type, source_id, idempotency_key, status, occurred_at, posted_at, metadata, created_at)
         VALUES ($1, 'AFFILIATE_COMMISSION_RECOGNITION', 'Payment', $2, $3, 'POSTED', $4::timestamptz, $4::timestamptz, $5::jsonb, $4::timestamptz)
         ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
        [
          header,
          input.payment.id,
          key,
          at,
          JSON.stringify({
            obligationId: obligation.id,
            affiliateId: period.affiliate_id,
            receiptLedgerTransactionId: input.ledgerReceiptId,
          }),
        ],
      );
      if (inserted.rows[0] === undefined) {
        // The journal exists without events: never post it twice, reuse it.
        const prior = (
          await tx.query<{ id: string } & QueryResultRow>(
            "SELECT id FROM ledger_transactions WHERE idempotency_key = $1",
            [key],
          )
        ).rows[0];
        if (prior === undefined) throw new Error("AFFILIATE_COMMISSION_JOURNAL_MISSING");
        ledgerTransactionId = prior.id;
      } else {
        ledgerTransactionId = header;
        for (const [scope, direction] of [
          ["AFFILIATE_COMMISSION_EXPENSE", "DEBIT"],
          ["AFFILIATE_PAYABLE", "CREDIT"],
        ] as const) {
          await tx.query(
            `INSERT INTO ledger_entries
               (id, ledger_transaction_id, ledger_scope, user_id, entry_type, direction, amount, currency, created_at)
             VALUES ($1, $2, $3, $4, 'AFFILIATE_COMMISSION_RECOGNITION', $5, $6::numeric, 'USD', $7::timestamptz)`,
            [
              randomUUID(),
              header,
              scope,
              period.affiliate_user_id,
              direction,
              moneyToString(total),
              at,
            ],
          );
        }
      }
    }

    // (6) the events; the trigger moves the counters in the same statement.
    const eventIds: string[] = [];
    for (const { part, settlement, countBefore } of calculated) {
      const id = randomUUID();
      const overrideApplied =
        part.category === "ORDINARY_RENEWAL" && obligation.override_state === "APPLIED";
      const inserted = await tx.query<{ id: string } & QueryResultRow>(
        `INSERT INTO affiliate_commission_events
           (id, payment_id, obligation_id, allocation_key, event_kind, affiliate_id, affiliate_code_id,
            attribution_period_id, category, allocated_weeks, counted_weeks, count_before, count_after,
            tier_before, tier_after, default_rate, override_rate, effective_rate, basis, commission_amount,
            policy_version, override_version_id, category_policy_version_id, ledger_transaction_id,
            recognized_at, available_at, created_at)
         VALUES ($1, $2, $3, $4, 'RECOGNITION', $5, $6, $7, $8, $9, $10, $11::bigint, $12::bigint, $13, $14,
                 $15::numeric, $16::numeric, $17::numeric, $18::numeric, $19::numeric, $20, $21, $22, $23,
                 $24::timestamptz, $24::timestamptz, $24::timestamptz)
         ON CONFLICT (payment_id, allocation_key, event_kind) DO NOTHING RETURNING id`,
        [
          id,
          input.payment.id,
          obligation.id,
          part.key,
          period.affiliate_id,
          period.affiliate_code_id,
          obligation.attribution_period_id,
          part.category,
          part.weeks,
          settlement.countedWeeks,
          countBefore.toString(),
          settlement.countAfter.toString(),
          settlement.tierBefore,
          settlement.tierAfter,
          settlement.defaultRate,
          overrideApplied ? obligation.override_rate : null,
          settlement.effectiveRate,
          part.basis,
          settlement.commission,
          AFFILIATE_POLICY_VERSION,
          overrideApplied ? obligation.override_version_id : null,
          obligation.category_policy_version_id,
          moneyFromString(settlement.commission).gt(0) ? ledgerTransactionId : null,
          at,
        ],
      );
      if (inserted.rows[0] === undefined) {
        // A concurrent identical recognition won the unique key: it is a replay, write nothing more.
        const all = await tx.query<{ id: string; commission_amount: string } & QueryResultRow>(
          `SELECT id, commission_amount::text AS commission_amount FROM affiliate_commission_events
            WHERE payment_id = $1 AND event_kind = 'RECOGNITION' ORDER BY allocation_key`,
          [input.payment.id],
        );
        return {
          eventIds: all.rows.map((row) => row.id),
          commissionTotal: moneyToString(
            all.rows.reduce(
              (sum, row) => sum.plus(moneyFromString(row.commission_amount)),
              moneyFromString("0"),
            ),
          ),
          replayed: true,
        };
      }
      eventIds.push(id);
    }
    return { eventIds, commissionTotal: moneyToString(total), replayed: false };
  }

  /** One part `MAIN` for every ordinary case; the D18 allocation for an attributed multiweek first purchase. */
  private allocation(
    obligation: ObligationRow,
    weeks: number,
    policy: PolicyRow | undefined,
  ): readonly Part[] {
    const category = obligation.commission_category;
    if (category === "FIRST_PURCHASE_MULTIWEEK") {
      const parts =
        policy === undefined
          ? null
          : parseAllocationParts(policy.multiweek_first_purchase_allocation, weeks);
      if (parts === null) throw new AffiliateCommissionError("CATEGORY_POLICY_REQUIRED", "G2");
      return parts.map((part, index) =>
        Object.freeze({ key: `P${index + 1}`, category: part.category, weeks: part.weeks }),
      );
    }
    if (
      category === "FIRST_PURCHASE" ||
      category === "ORDINARY_RENEWAL" ||
      category === "REACTIVATION"
    )
      return [Object.freeze({ key: "MAIN", category, weeks })];
    throw new AffiliateCommissionError("COMMISSION_ALLOCATION_INVALID", "category");
  }
}
