import { AccountRiskHoldError, assertNoPendingAccountRiskHold } from "./account-risk-holds.js";
import { fundedNewsEntryCode } from "./funded-news-authority.js";
import { gateLifecycleForCommand } from "./account-lifecycle-authority.js";
import type { QueryResultRow } from "pg";
import type { DatabaseTransaction } from "../transactions/index.js";

export interface InstrumentSessionSchedule {
  symbol: string;
  timeZone: string;
  authority: string;
  reference: string;
  approvedBy: string;
  verifiedAt: string;
  validFrom: string;
  validUntil: string;
  suspended: boolean;
  sessions: {
    opensAt: string;
    closesAt: string;
    fridayClose: boolean;
    exceptionReason?: string | undefined;
  }[];
}
const instant = (value: string) => {
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw new Error("MARKET_SCHEDULE_INVALID");
  return Date.parse(value);
};

/** Explicit dated instants avoid ambiguous/nonexistent local times at DST changes.
 * Omitted sessions are holidays/closures; an early close replaces the dated close.
 * This validates a supplied contract, and does not certify the external source. */
export function validateInstrumentSchedule(input: InstrumentSessionSchedule): void {
  if (
    !input ||
    !/^[A-Z0-9]{3,20}$/.test(input.symbol) ||
    ![input.authority, input.reference, input.approvedBy].every(
      (v) => typeof v === "string" && v.trim().length > 0 && v.length <= 1000,
    ) ||
    typeof input.timeZone !== "string" ||
    !input.timeZone.trim() ||
    input.timeZone.length > 100 ||
    typeof input.suspended !== "boolean" ||
    !Array.isArray(input.sessions)
  )
    throw new Error("MARKET_SCHEDULE_INVALID");
  let weekdays: Intl.DateTimeFormat;
  try {
    weekdays = new Intl.DateTimeFormat("en-US", { timeZone: input.timeZone, weekday: "short" });
  } catch {
    throw new Error("MARKET_SCHEDULE_INVALID");
  }
  const start = instant(input.validFrom),
    end = instant(input.validUntil),
    verified = instant(input.verifiedAt);
  if (start >= end || verified > end || end - start > 35 * 86400000 || input.sessions.length > 250)
    throw new Error("MARKET_SCHEDULE_INVALID");
  let previous = start;
  const fridayDates = new Set<string>();
  for (const session of input.sessions) {
    const open = instant(session.opensAt),
      close = instant(session.closesAt);
    if (open < previous || close <= open || close > end || typeof session.fridayClose !== "boolean")
      throw new Error("MARKET_SCHEDULE_INVALID");
    if (session.fridayClose) {
      if (
        (weekdays.format(new Date(close - 1)) !== "Fri" &&
          !(
            typeof session.exceptionReason === "string" &&
            session.exceptionReason.trim().length > 0 &&
            session.exceptionReason.length <= 1000 &&
            ["Mon", "Tue", "Wed", "Thu"].includes(weekdays.format(new Date(close - 1)))
          )) ||
        close - open < 900000
      )
        throw new Error("MARKET_SCHEDULE_INVALID");
      const closingDate = new Date(close - 1);
      const midnight = Date.UTC(
        closingDate.getUTCFullYear(),
        closingDate.getUTCMonth(),
        closingDate.getUTCDate(),
      );
      const key = String(midnight - ((closingDate.getUTCDay() + 6) % 7) * 86400000);
      if (fridayDates.has(key)) throw new Error("MARKET_SCHEDULE_INVALID");
      fridayDates.add(key);
    }
    previous = close;
  }
  // Every supplied Friday's last session must identify its mandatory closing time.
  for (let i = 0; i < input.sessions.length; i++) {
    const session = input.sessions[i]!;
    const close = instant(session.closesAt);
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: input.timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const next = input.sessions[i + 1];
    if (
      weekdays.format(new Date(close - 1)) === "Fri" &&
      (!next || day.format(new Date(instant(next.opensAt))) !== day.format(new Date(close - 1))) &&
      !session.fridayClose
    )
      throw new Error("MARKET_SCHEDULE_INVALID");
    if (
      session.fridayClose &&
      next &&
      day.format(new Date(instant(next.opensAt))) === day.format(new Date(close - 1))
    )
      throw new Error("MARKET_SCHEDULE_INVALID");
  }
}

export type MarketSessionCode =
  | "MARKET_OPEN"
  | "MARKET_CLOSED"
  | "MARKET_SUSPENDED"
  | "MARKET_SCHEDULE_UNAVAILABLE"
  | "MARKET_SCHEDULE_STALE"
  | "FRIDAY_CUTOFF"
  | "TRADING_WEEKEND_CLOSED";
export function instrumentSessionStatus(schedule: InstrumentSessionSchedule | null, at: Date) {
  const now = at.getTime();
  if (!Number.isFinite(now)) throw new Error("MARKET_TIME_INVALID");
  let code: MarketSessionCode = "MARKET_SCHEDULE_UNAVAILABLE";
  let fridayMarketCloseAt: string | null = null;
  if (schedule) {
    try {
      validateInstrumentSchedule(schedule);
    } catch {
      return {
        code,
        executable: false,
        exposureAllowed: false,
        fridayMarketCloseAt,
        mandatoryCloseAt: null,
      };
    }
    const midnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
    const monday = midnight - ((at.getUTCDay() + 6) % 7) * 86400000;
    fridayMarketCloseAt =
      schedule.sessions.find(
        (s) =>
          s.fridayClose &&
          instant(s.closesAt) >= monday &&
          instant(s.closesAt) < monday + 7 * 86400000,
      )?.closesAt ?? null;
    if (
      now < instant(schedule.validFrom) ||
      now >= instant(schedule.validUntil) ||
      now < instant(schedule.verifiedAt)
    )
      code = "MARKET_SCHEDULE_STALE";
    else if (schedule.suspended) code = "MARKET_SUSPENDED";
    else
      code = schedule.sessions.some((s) => instant(s.opensAt) <= now && now < instant(s.closesAt))
        ? "MARKET_OPEN"
        : "MARKET_CLOSED";
  }
  const executable = code === "MARKET_OPEN";
  if (executable && !fridayMarketCloseAt) code = "MARKET_SCHEDULE_UNAVAILABLE";
  const mandatoryCloseAt = fridayMarketCloseAt
    ? new Date(instant(fridayMarketCloseAt) - 900000).toISOString()
    : null;
  if (at.getUTCDay() === 0 || at.getUTCDay() === 6) code = "TRADING_WEEKEND_CLOSED";
  else if (
    mandatoryCloseAt &&
    now >= instant(mandatoryCloseAt) &&
    code !== "MARKET_SCHEDULE_STALE" &&
    code !== "MARKET_SUSPENDED"
  )
    code = "FRIDAY_CUTOFF";
  return {
    code,
    executable,
    exposureAllowed: code === "MARKET_OPEN",
    fridayMarketCloseAt,
    mandatoryCloseAt,
  };
}

export async function readInstrumentSchedule(
  tx: Pick<DatabaseTransaction, "query">,
  symbol: string,
  lock = false,
) {
  const result = await tx.query<
    { document: InstrumentSessionSchedule; verified_at: Date } & QueryResultRow
  >(
    `SELECT document,verified_at FROM instrument_session_schedules WHERE symbol=$1 AND verified_at=(SELECT max(verified_at) FROM instrument_session_schedules WHERE symbol=$1) ORDER BY id DESC ${lock ? "FOR SHARE" : ""}`,
    [symbol],
  );
  const latest = result.rows[0];
  if (
    !latest ||
    latest.document.symbol !== symbol ||
    Date.parse(latest.document.verifiedAt) !== latest.verified_at.getTime()
  )
    return null;
  if (result.rows.some((row) => JSON.stringify(row.document) !== JSON.stringify(latest.document)))
    return null;
  return latest.document;
}

export class TradingEntitlementError extends Error {
  constructor(readonly code: string) {
    super(
      (
        {
          NEWS_RESTRICTED:
            "New funded exposure is blocked during the global high-impact news blackout. No strike is recorded.",
          NEWS_CALENDAR_UNAVAILABLE:
            "New funded exposure is blocked until verified calendar coverage is restored.",
          NEWS_LIQUIDATION_PENDING:
            "New funded exposure is blocked until news liquidation and cancellation reconcile.",
          BILLING_NOT_ENTITLED: "The account is outside a verified paid subscription period.",
          FRIDAY_CUTOFF:
            "New exposure is blocked at this instrument's mandatory Friday closing cutoff.",
          TRADING_WEEKEND_CLOSED: "New trading is closed Saturday and Sunday UTC.",
          MARKET_CLOSED: "The instrument market session is closed.",
          MARKET_SUSPENDED: "Trading in this instrument is suspended.",
          MARKET_SCHEDULE_UNAVAILABLE:
            "An authorized instrument market-session schedule is unavailable.",
          MARKET_SCHEDULE_STALE:
            "The instrument market-session schedule is stale or not yet valid.",
          FEED_UNAVAILABLE: "The executable quote expired before settlement.",
          ACCOUNT_NOT_ACTIVE: "Independent account or risk authority does not permit new exposure.",
          ACCOUNT_RISK_HOLD_PENDING:
            "New exposure is blocked until this account's unresolved risk hold is resolved.",
          TRADING_ACCOUNT_NOT_FOUND: "Trading account was not found.",
        } as Record<string, string>
      )[code] ?? code,
    );
    this.name = "TradingEntitlementError";
  }
}

/** The final SQL exposure trigger may cross onset after an earlier admission check. */
export function fundedNewsTriggerError(error: unknown): TradingEntitlementError | undefined {
  if (
    error instanceof Error &&
    "code" in error &&
    error.code === "23514" &&
    ["NEWS_RESTRICTED", "NEWS_CALENDAR_UNAVAILABLE", "NEWS_LIQUIDATION_PENDING"].includes(
      error.message,
    )
  )
    return new TradingEntitlementError(error.message);
  return undefined;
}

/** Caller owns the account lock before domain locks. Billing writers acquire the
 * same financial parent. public.prop_venturas_risk_now() is sampled after lock waits, never a
 * client order timestamp or transaction-start timestamp. No eligibility cache. */
export async function assertExposureEntitlement(
  tx: DatabaseTransaction,
  accountId: string,
  symbol: string,
  userId?: string,
): Promise<void> {
  const account = (
    await tx.query<{ status: string; purpose: string; user_id: string } & QueryResultRow>(
      "SELECT status,purpose,user_id FROM trading_accounts WHERE id=$1 FOR UPDATE",
      [accountId],
    )
  ).rows[0];
  if (!account || (userId !== undefined && account.user_id !== userId))
    throw new TradingEntitlementError("TRADING_ACCOUNT_NOT_FOUND");
  if (account.status !== "ACTIVE") throw new TradingEntitlementError("ACCOUNT_NOT_ACTIVE");
  // PV-ROLLING-MODEL-002: lifecycle deadlines and terminal state. Without a mapping this is
  // inert (NO_LIFECYCLE). Engine callers gate and commit-then-refuse before reaching this line.
  const lifecycleGate = await gateLifecycleForCommand(tx, accountId, "ENTRY");
  if (lifecycleGate.kind === "BLOCKED") throw new TradingEntitlementError(lifecycleGate.code);
  // Shared durable risk hold (migration 0048), under the account lock a hold writer must wait on.
  try {
    await assertNoPendingAccountRiskHold(tx, accountId);
  } catch (error: unknown) {
    if (error instanceof AccountRiskHoldError)
      throw new TradingEntitlementError("ACCOUNT_RISK_HOLD_PENDING");
    throw error;
  }
  if (account.purpose === "FUNDED") {
    const funded = (
      await tx.query<{ allowed: boolean } & QueryResultRow>(
        `SELECT f.status='ACTIVE' AND i.status='ACTIVE' AS allowed FROM funded_account_instances i JOIN funded_accounts f ON f.id=i.funded_account_id WHERE i.trading_account_id=$1 AND i.instance_number=(SELECT max(j.instance_number) FROM funded_account_instances j WHERE j.funded_account_id=f.id)`,
        [accountId],
      )
    ).rows[0];
    if (!funded?.allowed) throw new TradingEntitlementError("ACCOUNT_NOT_ACTIVE");
  }
  await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", ["session:" + symbol]);
  const schedule = await readInstrumentSchedule(tx, symbol, true);
  const at = (
    await tx.query<{ at: Date } & QueryResultRow>(
      "SELECT public.prop_venturas_risk_now() AS at",
      [],
    )
  ).rows[0]!.at;
  const unresolved = await tx.query(
    `SELECT 1 FROM friday_close_intents i JOIN positions p ON p.id=i.position_id
    WHERE i.trading_account_id=$1 AND i.symbol=$2 AND i.mandatory_close_at<=$3
      AND p.status IN ('OPEN','CLOSING') LIMIT 1`,
    [accountId, symbol, at],
  );
  if (unresolved.rowCount) throw new TradingEntitlementError("FRIDAY_CUTOFF");
  if (account.purpose !== "COMPETITION") {
    const billing = (
      await tx.query<{ allowed: boolean } & QueryResultRow>(
        `SELECT s.billing_state='PAID' AND EXISTS(SELECT 1 FROM billing_periods p WHERE p.subscription_id=s.id AND p.period_start <= $2 AND p.period_end > $2) AS allowed
      FROM weekly_subscriptions s WHERE s.user_id=$3 AND (
        (s.funded_account_id IS NULL AND EXISTS(SELECT 1 FROM challenge_phases p JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE p.challenge_id=s.evaluation_challenge_id AND a.trading_account_id=$1)) OR
        EXISTS(SELECT 1 FROM funded_account_instances i WHERE i.funded_account_id=s.funded_account_id AND i.trading_account_id=$1 AND i.instance_number=(SELECT max(j.instance_number) FROM funded_account_instances j WHERE j.funded_account_id=i.funded_account_id)))`,
        [accountId, at, account.user_id],
      )
    ).rows;
    if (billing.length !== 1 || !billing[0]!.allowed)
      throw new TradingEntitlementError("BILLING_NOT_ENTITLED");
  }
  const newsCode = await fundedNewsEntryCode(tx, accountId);
  if (newsCode) throw new TradingEntitlementError(newsCode);
  const status = instrumentSessionStatus(schedule, at);
  if (!status.exposureAllowed) throw new TradingEntitlementError(status.code);
}
