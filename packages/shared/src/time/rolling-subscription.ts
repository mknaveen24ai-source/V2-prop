/**
 * Rolling subscription arithmetic (PV-ROLLING-MODEL-002 spec 4.1 to 4.3, 9).
 *
 * Pure functions over `Date` epoch milliseconds. A subscription week is exactly 168 hours and the
 * unpaid and inactivity windows are exactly 240 hours. No calendar, weekday, time zone or `Intl`
 * API is read, so DST and the host zone can never change a result.
 */

export const SUBSCRIPTION_WEEK_HOURS = 168 as const;
export const SUBSCRIPTION_WEEK_MS = 604_800_000 as const; // 168 * 3_600_000
/** Unpaid and inactivity windows (spec 4.2, 4.3). */
export const TERMINAL_WINDOW_HOURS = 240 as const;
export const TERMINAL_WINDOW_MS = 864_000_000 as const; // 240 * 3_600_000

export type CoverageKind = "INITIAL" | "ADVANCE" | "LATE";
export type CoverageState = "PENDING" | "ACTIVE" | "EXPIRED";

const HOUR_MS = 3_600_000;

function instant(value: Date | null | undefined): number {
  if (!(value instanceof Date)) throw new RangeError("ROLLING_TIME_INVALID");
  const milliseconds = value.getTime();
  if (!Number.isFinite(milliseconds)) throw new RangeError("ROLLING_TIME_INVALID");
  return milliseconds;
}

function checkedDate(milliseconds: number): Date {
  const result = new Date(milliseconds);
  if (!Number.isFinite(milliseconds) || Number.isNaN(result.getTime()))
    throw new RangeError("ROLLING_RANGE_INVALID");
  return result;
}

function validWeeks(weeks: number): number {
  if (!Number.isSafeInteger(weeks) || weeks < 1) throw new RangeError("ROLLING_WEEKS_INVALID");
  return weeks;
}

/** `weeks` must be a positive safe integer. No upper cap is approved (spec 4.1). */
export function subscriptionDurationMs(weeks: number): number {
  const duration = validWeeks(weeks) * SUBSCRIPTION_WEEK_MS;
  if (!Number.isSafeInteger(duration)) throw new RangeError("ROLLING_RANGE_INVALID");
  return duration;
}

export function subscriptionDurationHours(weeks: number): number {
  return validWeeks(weeks) * SUBSCRIPTION_WEEK_HOURS;
}

export function addSubscriptionWeeks(from: Date, weeks: number): Date {
  return checkedDate(instant(from) + subscriptionDurationMs(weeks));
}

export interface CoverageExtension {
  kind: CoverageKind;
  start: Date;
  end: Date;
  addedMs: number;
}

/**
 * `currentPaidThrough` null => INITIAL (start = at). `currentPaidThrough > at` => ADVANCE
 * (start = currentPaidThrough, so the whole unexpired remainder is retained).
 * `currentPaidThrough <= at` => LATE (start = at; missed time is neither charged nor added).
 */
export function extendCoverage(input: {
  currentPaidThrough: Date | null;
  at: Date;
  weeks: number;
}): CoverageExtension {
  const at = instant(input.at);
  const addedMs = subscriptionDurationMs(input.weeks);
  if (input.currentPaidThrough === null) {
    return { kind: "INITIAL", start: checkedDate(at), end: checkedDate(at + addedMs), addedMs };
  }
  const paidThrough = instant(input.currentPaidThrough);
  if (paidThrough > at) {
    return {
      kind: "ADVANCE",
      start: checkedDate(paidThrough),
      end: checkedDate(paidThrough + addedMs),
      addedMs,
    };
  }
  return { kind: "LATE", start: checkedDate(at), end: checkedDate(at + addedMs), addedMs };
}

/** Half-open: ACTIVE iff activatedAt <= at < paidThrough. `paidThrough` null => PENDING. */
export function coverageState(input: {
  activatedAt: Date | null;
  paidThrough: Date | null;
  at: Date;
}): CoverageState {
  const at = instant(input.at);
  if (input.paidThrough === null) return "PENDING";
  const paidThrough = instant(input.paidThrough);
  if (input.activatedAt === null) return paidThrough > at ? "PENDING" : "EXPIRED";
  const activatedAt = instant(input.activatedAt);
  if (at < activatedAt) return "PENDING";
  return at < paidThrough ? "ACTIVE" : "EXPIRED";
}

export function unpaidTerminalInstant(paidThrough: Date): Date {
  return checkedDate(instant(paidThrough) + TERMINAL_WINDOW_HOURS * HOUR_MS);
}

/** Equality is terminal: `at >= paidThrough + 240h`. A never-paid subscription is never unpaid-terminal. */
export function isUnpaidTerminal(paidThrough: Date | null, at: Date): boolean {
  const now = instant(at);
  if (paidThrough === null) return false;
  return now >= unpaidTerminalInstant(paidThrough).getTime();
}

export function inactivityDeadline(anchor: Date): Date {
  return checkedDate(instant(anchor) + TERMINAL_WINDOW_HOURS * HOUR_MS);
}

/** Equality is terminal: `at >= deadline`. */
export function isInactivityDue(deadline: Date, at: Date): boolean {
  return instant(at) >= instant(deadline);
}
