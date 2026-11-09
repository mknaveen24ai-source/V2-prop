import type { AccountLifecycleView } from "@propfirm/contracts/account-lifecycle";
import {
  inactivitySeverity,
  lifecycleRemainingSeconds,
  subscriptionSeverity,
  type LifecycleSeverity,
} from "./lifecycle-clock";

export type SubscriptionStatus =
  "PENDING" | "ACTIVE" | "FROZEN" | "PAID_LIQUIDATION_PENDING" | "EXPIRED" | "CONFIRMING" | "ENDED";

export interface LifecyclePresentation {
  readonly subscription: {
    readonly seconds: number | null;
    readonly severity: LifecycleSeverity;
    readonly status: SubscriptionStatus;
    readonly statusLabel: string;
    readonly expiresAt: string | null;
  };
  readonly inactivity: {
    readonly seconds: number | null;
    readonly severity: LifecycleSeverity;
    readonly deadlineAt: string | null;
  };
  readonly ended: boolean;
  readonly terminal: boolean;
  /** True when a clock reached zero but the server has not yet confirmed the state. */
  readonly confirming: boolean;
  /** Severity-only announcement; it never contains seconds, so it changes at most a few times. */
  readonly announcement: string;
  /** The renewal call to action exists only for a live account the server says may renew. */
  readonly showRenewal: boolean;
}

const STATUS_LABELS: Readonly<Record<SubscriptionStatus, string>> = {
  PENDING: "Pending activation",
  ACTIVE: "Active",
  FROZEN: "Frozen by an account hold",
  PAID_LIQUIDATION_PENDING: "Paid, position closure pending",
  EXPIRED: "Expired",
  CONFIRMING: "Deadline reached, confirming",
  ENDED: "Ended",
};

function severityText(kind: "subscription" | "inactivity", severity: LifecycleSeverity): string {
  if (severity === "warning") {
    return kind === "subscription" ? "less than 24 hours remain" : "less than 48 hours remain";
  }
  if (severity === "urgent") return "less than 24 hours remain";
  if (severity === "reached") return "deadline reached, confirming the latest account state";
  return "";
}

export function humanize(value: string): string {
  return value.toLowerCase().replaceAll("_", " ");
}

/** Pure projection of a server lifecycle view and the conservative server "now". */
export function presentLifecycle(
  view: AccountLifecycleView,
  serverNowMilliseconds: number,
): LifecyclePresentation {
  const terminal = view.state === "PERMANENTLY_CLOSED";
  const completed = view.state === "COMPLETED";
  const ended = terminal || completed;
  const pending = view.state === "PENDING_ACTIVATION";
  const subscriptionSeconds = ended
    ? null
    : lifecycleRemainingSeconds(view.subscription.paidThrough, serverNowMilliseconds);
  const inactivitySeconds = ended
    ? null
    : lifecycleRemainingSeconds(view.inactivity.deadlineAt, serverNowMilliseconds);
  const subscriptionReached = !ended && !pending && subscriptionSeconds === 0;
  const inactivityReached = !ended && !pending && inactivitySeconds === 0;
  const confirming = subscriptionReached || inactivityReached;

  let status: SubscriptionStatus;
  if (ended) status = "ENDED";
  else if (pending) status = "PENDING";
  else if (subscriptionReached && view.subscription.coverage === "ACTIVE") status = "CONFIRMING";
  else if (view.subscription.coverage === "EXPIRED" || subscriptionReached) status = "EXPIRED";
  else if (view.liquidation.required) status = "PAID_LIQUIDATION_PENDING";
  else if (view.holds.length > 0) status = "FROZEN";
  else status = "ACTIVE";

  const subscriptionSeverityValue =
    pending || ended ? "none" : subscriptionSeverity(subscriptionSeconds);
  const inactivitySeverityValue = pending || ended ? "none" : inactivitySeverity(inactivitySeconds);
  const parts: string[] = [];
  const subscriptionText = severityText("subscription", subscriptionSeverityValue);
  if (subscriptionText !== "") parts.push(`Subscription: ${subscriptionText}.`);
  const inactivityText = severityText("inactivity", inactivitySeverityValue);
  if (inactivityText !== "") parts.push(`Inactivity: ${inactivityText}.`);

  return {
    subscription: {
      seconds: subscriptionSeconds,
      severity: subscriptionSeverityValue,
      status,
      statusLabel: STATUS_LABELS[status],
      expiresAt: view.subscription.paidThrough,
    },
    inactivity: {
      seconds: inactivitySeconds,
      severity: inactivitySeverityValue,
      deadlineAt: view.inactivity.deadlineAt,
    },
    ended,
    terminal,
    confirming,
    announcement: parts.join(" "),
    showRenewal: !ended && view.subscription.canRenew,
  };
}

/** Explanation text for the current state; payment never resets inactivity or reopens an account. */
export function lifecycleExplanation(
  view: AccountLifecycleView,
  presentation: LifecyclePresentation,
): string {
  if (view.terminal !== null) {
    return `Account permanently closed: ${view.terminal.reasons.map(humanize).join(", ")}. Payment cannot reopen it.`;
  }
  if (view.state === "COMPLETED") {
    return "This account phase is completed. Check your next phase or the separate Funded activation.";
  }
  if (view.state === "PENDING_ACTIVATION") {
    return "Coverage and activity clocks start only after verified activation.";
  }
  if (presentation.confirming) {
    return "A deadline has been reached. Checking the latest account state.";
  }
  if (view.holds.length > 0) {
    return `Account held: ${view.holds.map((hold) => humanize(hold.reason)).join(", ")}.`;
  }
  return "Both clocks run continuously, including weekends and account locks.";
}
