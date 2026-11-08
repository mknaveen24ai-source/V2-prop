import { Link } from "react-router-dom";
import { cn } from "@propfirm/ui/lib/utils";
import { useAccountLifecycles } from "../hooks/use-account-lifecycles";
import {
  formatLifecycleInstant,
  formatLifecycleRemaining,
  type LifecycleSeverity,
} from "../lib/lifecycle-clock";
import { humanize, lifecycleExplanation, presentLifecycle } from "../lib/lifecycle-presentation";

const SEVERITY_CLASS: Readonly<Record<LifecycleSeverity, string>> = {
  none: "text-foreground",
  normal: "text-foreground",
  warning: "text-warning-text",
  urgent: "text-danger",
  reached: "text-danger",
};

const SEVERITY_BADGE: Readonly<Record<LifecycleSeverity, string>> = {
  none: "",
  normal: "",
  warning: "Warning",
  urgent: "Urgent",
  reached: "Deadline reached",
};

function Timer({
  label,
  seconds,
  severity,
  deadline,
  deadlineLabel,
  ended,
  detail,
}: {
  readonly label: string;
  readonly seconds: number | null;
  readonly severity: LifecycleSeverity;
  readonly deadline: string | null;
  readonly deadlineLabel: string;
  readonly ended: boolean;
  readonly detail: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd
        className={cn("numeric mt-1 text-lg font-semibold", SEVERITY_CLASS[severity])}
        aria-live="off"
      >
        {ended ? "Ended" : formatLifecycleRemaining(seconds)}
        {SEVERITY_BADGE[severity] === "" || ended ? null : (
          <span className="ml-2 text-xs font-medium">{SEVERITY_BADGE[severity]}</span>
        )}
      </dd>
      <dd className="mt-1 text-xs text-muted-foreground">
        {deadlineLabel}:{" "}
        {deadline === null || ended ? (
          "Not applicable"
        ) : (
          <time dateTime={deadline}>{formatLifecycleInstant(deadline)}</time>
        )}
      </dd>
      <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd>
    </div>
  );
}

export type AccountLifecyclePanelVariant = "full" | "compact";

/**
 * The two account clocks (subscription coverage and 240-hour inactivity) for one account.
 * Everything shown comes from the server lifecycle view; the clock only advances the display.
 */
export function AccountLifecyclePanel({
  publicAccountId,
  variant = "full",
}: {
  readonly publicAccountId: string;
  readonly variant?: AccountLifecyclePanelVariant;
}) {
  const resource = useAccountLifecycles([publicAccountId]);
  const result = resource.batch?.accounts.find(
    (item) => item.publicAccountId === publicAccountId,
  )?.result;
  const compact = variant === "compact";

  if (resource.status === "loading") {
    return (
      <div
        role="status"
        className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground"
      >
        Loading account deadlines…
      </div>
    );
  }
  if (result === undefined || result.model === "UNAVAILABLE") {
    return (
      <section
        className="rounded-lg border border-border bg-card p-4 text-sm"
        aria-label="Account deadlines unavailable"
      >
        <p>Account deadlines are unavailable. Refresh before taking an account action.</p>
        <button
          type="button"
          className="mt-2 underline focus-visible:outline-2 focus-visible:outline-offset-2"
          onClick={resource.refresh}
        >
          Refresh deadlines
        </button>
      </section>
    );
  }
  // LEGACY and NOT_APPLICABLE accounts keep their existing surface; no synthetic timer is shown.
  if (result.model !== "ROLLING" || resource.serverNow === null) return null;

  const view = result.lifecycle;
  const presentation = presentLifecycle(view, resource.serverNow);
  const { subscription, inactivity } = presentation;
  const uncertainty = resource.uncertaintyMilliseconds ?? 0;
  const lastActivity =
    view.inactivity.lastQualifyingActivityAt === null
      ? "No qualifying activity yet"
      : `Last qualifying ${humanize(view.inactivity.lastQualifyingActivityKind ?? "activity")}: ${formatLifecycleInstant(view.inactivity.lastQualifyingActivityAt)}`;

  return (
    <section
      aria-label="Account subscription and inactivity"
      className={cn("rounded-lg border border-border bg-card", compact ? "p-3" : "p-4")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Account deadlines</h2>
        <span className="text-xs text-muted-foreground">{subscription.statusLabel}</span>
        <button
          type="button"
          onClick={resource.refresh}
          className="text-xs underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Refresh
        </button>
      </div>
      <dl className={cn("mt-3 grid gap-4", compact ? "grid-cols-2" : "sm:grid-cols-2")}>
        <Timer
          label="Subscription time remaining"
          seconds={subscription.seconds}
          severity={subscription.severity}
          deadline={subscription.expiresAt}
          deadlineLabel="Expires"
          ended={presentation.ended}
          detail={`${humanize(view.subscription.coverage)} coverage, 168 hours per purchased week`}
        />
        <Timer
          label="Inactivity time remaining"
          seconds={inactivity.seconds}
          severity={inactivity.severity}
          deadline={inactivity.deadlineAt}
          deadlineLabel="Deadline"
          ended={presentation.ended}
          detail={`${lastActivity}. 240 hours from the latest qualifying activity`}
        />
      </dl>
      {/* Severity changes only; never the seconds. */}
      <p role="status" className="sr-only">
        {presentation.announcement}
      </p>
      <p className="mt-3 text-sm text-foreground-secondary">
        {resource.stale
          ? "Deadline information is stale. Refresh to confirm account status."
          : lifecycleExplanation(view, presentation)}
      </p>
      {uncertainty >= 1000 ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Clock precision: up to {Math.ceil(uncertainty / 1000)} seconds of network delay is not
          counted toward your remaining time.
        </p>
      ) : null}
      {view.liquidation.required ? (
        <p className="mt-2 text-sm">
          Position closure is {humanize(view.liquidation.state ?? "required")}. Trading remains
          subject to server checks.
        </p>
      ) : null}
      {view.holds.some((hold) => hold.reason === "PAYOUT_PROCEED_REQUIRED") ? (
        <p className="mt-2 text-sm">
          Your payout status and trading access are separate. Admin Proceed review is required
          before this hold can be released.
        </p>
      ) : null}
      {compact ? null : (
        <p className="mt-2 text-xs text-muted-foreground">
          Payment does not reset inactivity or remove independent account holds. Login, payment and
          holding a position are not qualifying activity.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-4 text-sm">
        {presentation.showRenewal ? (
          <Link
            className="underline focus-visible:outline-2 focus-visible:outline-offset-2"
            to="/app/subscriptions"
          >
            Renew this account
          </Link>
        ) : null}
        <Link
          className="underline focus-visible:outline-2 focus-visible:outline-offset-2"
          to="/app/subscriptions"
        >
          Billing history
        </Link>
        <Link
          className="underline focus-visible:outline-2 focus-visible:outline-offset-2"
          to="/app/support"
        >
          Support
        </Link>
      </div>
    </section>
  );
}
