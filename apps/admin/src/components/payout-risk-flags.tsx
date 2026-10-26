import { useCallback } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { useResource } from "../hooks/use-resource";
import {
  payoutRiskFlags,
  RISK_FLAG_TYPE_LABELS,
  type RiskFlag,
  type RiskFlagStatus,
} from "../lib/risk-flags-api";
import { DateValue, Notice } from "./ui";

/** CONFIRMED is a confirmed violation, so it is shown as a danger, not as the green "confirmed". */
export function FlagStatusBadge({ status }: { status: RiskFlagStatus }) {
  return (
    <Badge variant={status === "OPEN" ? "warning" : status === "CONFIRMED" ? "danger" : "outline"}>
      {status}
    </Badge>
  );
}

export function FlagHoldBadge({
  flag,
}: {
  flag: Pick<RiskFlag, "currentlyHoldingPayouts" | "holdsPayouts">;
}) {
  if (flag.currentlyHoldingPayouts) return <Badge variant="danger">HOLDS PAYOUTS</Badge>;
  return <Badge variant="outline">{flag.holdsPayouts ? "HOLD RELEASED" : "REVIEW ONLY"}</Badge>;
}

/**
 * F-01/F-02: the open risk flags for the selected payout's trader, with the evidence summary and
 * a link to review each one. The server refuses APPROVE, MARK PROCESSING and PAID while a holding
 * flag is open or confirmed (PAYOUT_RISK_FLAG_HOLD); this panel says so before the operator tries.
 */
export function PayoutRiskFlags({ payoutId }: { payoutId: string }) {
  const load = useCallback((signal: AbortSignal) => payoutRiskFlags(payoutId, signal), [payoutId]);
  const resource = useResource(load);
  return (
    <section aria-label="Risk flags" className="space-y-3 rounded-md border border-border p-4">
      <h3 className="text-sm font-semibold">Risk flags</h3>
      {resource.loading && (
        <p role="status" className="text-sm text-muted-foreground">
          Checking risk flags…
        </p>
      )}
      {resource.error !== null && (
        <Notice title="Risk flags could not be loaded" variant="destructive">
          {resource.error} Do not approve until they load.
        </Notice>
      )}
      {resource.data !== null && (
        <>
          {resource.data.holdsPayout ? (
            <Notice title="Payout is on hold" variant="destructive">
              An open or confirmed flag blocks approval, processing and payment of this trader's
              payouts until an admin with the review permission clears it.
            </Notice>
          ) : (
            <p className="text-sm text-muted-foreground">
              {resource.data.flags.length === 0
                ? "No open risk flags for this trader."
                : "Open flags are for review only; none holds this payout."}
            </p>
          )}
          <ul className="space-y-2">
            {resource.data.flags.map((flag) => (
              <li key={flag.id} className="rounded-md border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong>{RISK_FLAG_TYPE_LABELS[flag.flagType]}</strong>
                  <span className="flex flex-wrap gap-2">
                    <FlagStatusBadge status={flag.status} />
                    <FlagHoldBadge flag={flag} />
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Score {flag.score} · detected <DateValue value={flag.detectedAt} /> ·{" "}
                  {flag.relatedUserIds.length + 1} trader
                  {flag.relatedUserIds.length === 0 ? "" : "s"} involved
                </p>
                <Link
                  to={`/risk-flags?flag=${encodeURIComponent(flag.id)}&status=${flag.status}`}
                  className="mt-2 inline-block text-xs underline-offset-4 hover:underline"
                >
                  Open evidence and review
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
