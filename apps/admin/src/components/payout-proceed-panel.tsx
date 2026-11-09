import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { AdminPayoutSettlementFacts } from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { useCommandKey } from "../hooks/use-command-key";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { reauthenticateAdmin } from "../lib/governance-api";
import { FAILURE_LABEL, failureKind, isRetryableFailure } from "../lib/phase-history-api";
import { PROCEED_BLOCKER_TEXT, getProceedPreview, proceedPayout } from "../lib/payout-proceed-api";
import { GuardedActionDialog } from "./guarded-action-dialog";
import { FailureNotice } from "./phase-history-ui";
import { Notice } from "./ui";

/**
 * Proceed for a settled payout. Money status, holds, coverage, reconciliation and exposure are shown
 * as separate groups; a PAID payout alone never lifts the hold, and no payment grants trading. The
 * action exists only for an explicit Admin with the PAYOUTS_PROCEED right (the server decides).
 */
export function PayoutProceedPanel({
  payoutId,
  fundedAccountId,
  settlement,
}: {
  payoutId: string;
  fundedAccountId: string;
  /** Server facts from the payout read: the authoritative PAID count and the settlement mode. */
  settlement: AdminPayoutSettlementFacts | null;
}) {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => getProceedPreview(payoutId, signal), [payoutId]),
  );
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "success" | "destructive";
    title: string;
    text: string;
  } | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const keys = useCommandKey();
  const preview = resource.data;
  const facts = preview?.facts ?? null;
  async function confirm(input: { reason: string; password: string; totpCode: string }) {
    if (facts === null) return false;
    const fingerprint = [payoutId, facts.payoutVersion, facts.lifecycleVersion, input.reason].join(
      "|",
    );
    const proof = await reauthenticateAdmin("PAYOUT_PROCEED", input.password, input.totpCode);
    try {
      const result = await proceedPayout(
        payoutId,
        {
          expectedPayoutVersion: facts.payoutVersion,
          expectedLifecycleVersion: facts.lifecycleVersion,
          reason: input.reason,
        },
        proof,
        keys.keyFor(fingerprint),
      );
      keys.reset();
      setNotice({
        tone: "success",
        title: "Proceed authorized",
        text: `The hold on ${result.payoutStatus} payout was released${result.replayed ? " (replay of the identical command)" : ""}. Lifecycle ${result.lifecycleState}.`,
      });
      resource.refresh();
      return true;
    } catch (error) {
      if (!isRetryableFailure(error)) {
        keys.reset();
        resource.refresh();
        setNotice({
          tone: "destructive",
          title: FAILURE_LABEL[failureKind(error)],
          text: "Proceed was not applied. The evidence below was refreshed.",
        });
      }
      throw error;
    }
  }
  if (resource.loading)
    return (
      <div role="status" aria-label="Loading data">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  if (resource.error !== null || preview === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  const group = (
    title: string,
    rows: readonly (readonly [string, string | number | boolean | null])[],
  ) => (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h4>
      <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd className="admin-break text-right font-mono">
              {value === null
                ? "None"
                : typeof value === "boolean"
                  ? value
                    ? "Yes"
                    : "No"
                  : String(value)}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
  return (
    <section
      aria-labelledby="proceed-heading"
      className="space-y-3 rounded-md border border-border p-4"
    >
      <h3 id="proceed-heading" className="text-sm font-semibold">
        Proceed hold
      </h3>
      <p className="text-xs text-muted-foreground">
        A paid, rejected or cancelled payout stays held until an Admin explicitly authorizes
        Proceed. Payment never grants trading.
      </p>
      {notice && (
        <Notice title={notice.title} variant={notice.tone}>
          {notice.text}
        </Notice>
      )}
      {facts === null ? (
        <Notice title="No lifecycle authority">
          This payout has no lifecycle hold to release.
        </Notice>
      ) : (
        <div className="space-y-3">
          {group("Money", [
            ["Payout status", facts.payoutStatus],
            ["Payout version", facts.payoutVersion],
            [
              "Paid payouts of this account (server count)",
              settlement === null ? "Not provided by the server" : settlement.paidPayoutCount,
            ],
            [
              "Settlement mode of the next payout",
              settlement === null
                ? "Not provided by the server"
                : (settlement.settlementMode ?? "Not applicable (unmapped account)"),
            ],
            [
              "Settlement mode recorded on this request",
              settlement === null
                ? "Not provided by the server"
                : (settlement.requestSettlementMode ?? "None recorded"),
            ],
          ])}
          {group("Holds", [
            ["Proceed hold", facts.holdId],
            ["Other active holds", facts.otherActiveHoldCount],
            ["Lifecycle state", facts.lifecycleState],
            ["Lifecycle version", facts.lifecycleVersion],
            ["Terminal due", facts.terminalDue],
          ])}
          {group("Coverage and exposure", [
            ["Subscription coverage active", facts.coverageActive],
            ["Open positions", facts.openPositionCount],
            ["Working orders", facts.workingOrderCount],
            [
              "Funded / trading / instance",
              `${facts.fundedStatus} / ${facts.tradingStatus} / ${facts.instanceStatus}`,
            ],
          ])}
          {group("Reconciliation", [
            ["Transfer outcome", facts.transferOutcomeState],
            ["Transfer reconciliation", facts.transferReconciliationStatus],
            ["Unreconciled liquidation intents", facts.unreconciledIntentCount],
          ])}
        </div>
      )}
      <div aria-live="polite" className="space-y-1">
        {preview.blockers.length === 0 ? (
          <p className="text-sm">No blockers: Proceed can be authorized.</p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {preview.blockers.map((code) => (
              <li key={code}>{PROCEED_BLOCKER_TEXT[code]}</li>
            ))}
          </ul>
        )}
      </div>
      <Button
        ref={button}
        className="w-full"
        disabled={facts === null || preview.blockers.length > 0}
        onClick={() => setOpen(true)}
      >
        Authorize Proceed
      </Button>
      <p className="text-xs text-muted-foreground">
        Principal protection stays a refusal.{" "}
        <Link className="underline" to="/operations/break-glass/balance">
          Reviewed balance adjustment
        </Link>{" "}
        (account {fundedAccountId}, payout {payoutId}) is the only adjustment path; it needs its own
        governance approval and changes no principal or clock.
      </p>
      <GuardedActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Authorize Proceed"
        description={`Releases the hold of payout ${payoutId} at payout version ${facts?.payoutVersion ?? "?"} and lifecycle version ${facts?.lifecycleVersion ?? "?"}. A newer version is refused as stale. It does not create payment.`}
        actionLabel="Authorize Proceed"
        onConfirm={confirm}
        returnFocusRef={button}
      />
    </section>
  );
}
