import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { WeeklyBillingCalendar, type Clock } from "@propfirm/shared/time";

/** What `BillingReadService` needs to show a legacy (calendar) subscription as `historical`. */
export interface LegacyBillingReadPort {
  readonly calendar: Pick<WeeklyBillingCalendar, "now" | "weekStart">;
  eligibility(
    userId: string,
    subscriptionId: string,
  ): Promise<{
    readonly weeklyFee: string;
    readonly fundedUnlockFee: string | null;
    readonly billingState: string;
    readonly paidThrough: string | null;
    readonly renewalAnchor: string;
    readonly evaluationChallengeId: string | null;
    readonly fundedAccountId: string | null;
  }>;
}

interface LegacySubscriptionFacts extends QueryResultRow {
  weekly_fee: string;
  unlock_fee: string | null;
  billing_state: string;
  paid_through: Date | null;
  renewal_anchor: Date;
  evaluation_challenge_id: string | null;
  funded_account_id: string | null;
}

/**
 * PV-ROLLING-MODEL-002 Phase 9: the READ-ONLY legacy history source of the billing read model.
 *
 * It replaces `WeeklyBillingService.eligibility`, which refreshes billing state (a write) before it
 * answers: after the cutover no legacy code writes, and a dashboard GET never mutates a legacy row.
 * The stored facts are shown as they are; the calendar is the pure `WeeklyBillingCalendar`.
 */
export class LegacyBillingReads implements LegacyBillingReadPort {
  readonly calendar: WeeklyBillingCalendar;

  constructor(
    private readonly database: DatabaseClient,
    clock: Clock,
  ) {
    this.calendar = new WeeklyBillingCalendar(clock);
  }

  async eligibility(userId: string, subscriptionId: string) {
    const row = (
      await this.database.query<LegacySubscriptionFacts>(
        `SELECT weekly_fee::text AS weekly_fee, unlock_fee::text AS unlock_fee, billing_state,
                paid_through, renewal_anchor, evaluation_challenge_id, funded_account_id
           FROM weekly_subscriptions WHERE id = $1 AND user_id = $2 AND scope IS NULL`,
        [subscriptionId, userId],
      )
    ).rows[0];
    if (row === undefined) throw new Error("SUBSCRIPTION_NOT_FOUND");
    return Object.freeze({
      weeklyFee: row.weekly_fee,
      fundedUnlockFee: row.unlock_fee,
      billingState: row.billing_state,
      paidThrough: row.paid_through?.toISOString() ?? null,
      renewalAnchor: row.renewal_anchor.toISOString(),
      evaluationChallengeId: row.evaluation_challenge_id,
      fundedAccountId: row.funded_account_id,
    });
  }
}
