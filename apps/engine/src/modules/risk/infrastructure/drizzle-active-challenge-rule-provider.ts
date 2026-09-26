import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import type { ActiveChallengeRule, ActiveChallengeRuleProvider } from "../application/index.js";

interface RuleRow extends QueryResultRow {
  readonly rule_version: number;
  readonly daily_loss_percent: string;
  readonly overall_loss_percent: string;
}

interface CachedRule {
  readonly expiresAt: number;
  readonly value: ActiveChallengeRule;
}

function snapshotRule(account: HydratedTradingAccount): ActiveChallengeRule {
  const snapshot = account.ruleSnapshot;
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new Error(`Challenge rule snapshot is unavailable for account ${account.id}`);
  }
  const values = snapshot as Record<string, unknown>;
  const daily =
    values["dailyLossPercent"] ??
    (account.dailyRiskState === null
      ? undefined
      : decimalFromString("100")
          .minus(
            decimalFromString(account.dailyRiskState.dailyFloor)
              .dividedBy(account.dailyRiskState.dailyReference)
              .times(100),
          )
          .toString());
  const overall =
    values["overallLossPercent"] ??
    values["maxDrawdownPercent"] ??
    account.drawdownState?.rulePercent;
  if (typeof daily !== "string" || typeof overall !== "string") {
    throw new Error(`Challenge risk percentages are unavailable for account ${account.id}`);
  }
  decimalFromString(daily);
  decimalFromString(overall);
  return Object.freeze({
    ruleVersion: account.ruleSnapshotVersion,
    dailyLossPercent: daily,
    overallLossPercent: overall,
  });
}

/** Reads live rules without a publication delay; a future event feed may safely enable caching. */
export class DrizzleActiveChallengeRuleProvider implements ActiveChallengeRuleProvider {
  readonly #cache = new Map<string, CachedRule>();

  constructor(
    private readonly database: DatabaseClient,
    private readonly ttlMilliseconds = 0,
  ) {
    if (!Number.isSafeInteger(ttlMilliseconds) || ttlMilliseconds < 0) {
      throw new RangeError("Challenge rule cache TTL must be a non-negative safe integer");
    }
  }

  async current(account: HydratedTradingAccount): Promise<ActiveChallengeRule> {
    if (account.purpose !== "CHALLENGE") return snapshotRule(account);
    const now = Date.now();
    const cached = this.#cache.get(account.id);
    if (cached !== undefined && cached.expiresAt > now) return cached.value;
    const result = await this.database.query<RuleRow>(
      `SELECT versions.rule_version,versions.daily_loss_percent::text,
              versions.overall_loss_percent::text
         FROM challenge_phase_attempts attempts
         JOIN challenge_phases phases ON phases.id=attempts.challenge_phase_id
         JOIN challenges challenges ON challenges.id=phases.challenge_id
         JOIN challenge_model_rule_versions versions
           ON versions.model_id=challenges.challenge_model_id
          AND versions.status='ACTIVE' AND versions.effective_at <= clock_timestamp()
        WHERE attempts.trading_account_id=$1`,
      [account.id],
    );
    const row = result.rows[0];
    const snapshot = account.ruleSnapshot;
    if (
      row === undefined &&
      typeof snapshot === "object" &&
      snapshot !== null &&
      !Array.isArray(snapshot) &&
      (snapshot as Record<string, unknown>)["challengeModelId"] !== undefined
    ) {
      throw new Error(`Active challenge rule is unavailable for account ${account.id}`);
    }
    const value =
      row === undefined
        ? snapshotRule(account)
        : Object.freeze({
            ruleVersion: row.rule_version,
            dailyLossPercent: row.daily_loss_percent,
            overallLossPercent: row.overall_loss_percent,
          });
    this.#cache.set(account.id, { value, expiresAt: now + this.ttlMilliseconds });
    return value;
  }

  invalidate(accountId?: string): void {
    if (accountId === undefined) this.#cache.clear();
    else this.#cache.delete(accountId);
  }
}
