export interface Clock {
  now(): Date;
}

/** The production clock boundary for code that needs the current UTC instant. */
export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export { WeeklyBillingCalendar, UTC_WEEK } from "./weekly-billing.js";
export {
  SUBSCRIPTION_WEEK_HOURS,
  SUBSCRIPTION_WEEK_MS,
  TERMINAL_WINDOW_HOURS,
  TERMINAL_WINDOW_MS,
  subscriptionDurationMs,
  subscriptionDurationHours,
  addSubscriptionWeeks,
  extendCoverage,
  coverageState,
  unpaidTerminalInstant,
  isUnpaidTerminal,
  inactivityDeadline,
  isInactivityDue,
} from "./rolling-subscription.js";
export type { CoverageKind, CoverageState, CoverageExtension } from "./rolling-subscription.js";
