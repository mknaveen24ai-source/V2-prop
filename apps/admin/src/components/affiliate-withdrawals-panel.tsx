import { useCallback, useState } from "react";
import { AFFILIATE_WITHDRAWAL_STATUSES } from "@propfirm/contracts/rolling-billing";
import {
  isAffiliateWithdrawalSendUnknown,
  type AffiliateWithdrawalStatus,
  type AffiliateWithdrawalView,
} from "@propfirm/contracts/rolling-billing";
import { Button } from "@propfirm/ui/components/button";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { withdrawalAttempts, withdrawalQueue } from "../lib/affiliate-api";
import { formatInstant, formatUsd } from "../lib/affiliate-format";
import { LabeledSelect, LoadingBlock } from "./affiliate-ui";
import { FailureNotice } from "./phase-history-ui";
import { Notice } from "./ui";

function Attempts({ id }: { id: string }) {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => withdrawalAttempts(id, signal), [id]),
  );
  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || resource.data === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  if (resource.data.length === 0)
    return <p className="text-xs text-muted-foreground">No transfer attempt has been recorded.</p>;
  return (
    <ul className="space-y-1 text-xs">
      {resource.data.map((attempt) => (
        <li key={attempt.id} className="admin-break">
          Attempt {attempt.attemptNumber}: {attempt.outcome.replaceAll("_", " ")} ·{" "}
          {attempt.providerReference ?? "no provider reference"} · recorded{" "}
          {formatInstant(attempt.recordedAt)} · evidence {attempt.evidenceFingerprint.slice(0, 12)}
        </li>
      ))}
    </ul>
  );
}

function Row({ withdrawal }: { withdrawal: AffiliateWithdrawalView }) {
  const [open, setOpen] = useState(false);
  const unknown = isAffiliateWithdrawalSendUnknown(withdrawal);
  return (
    <li className="space-y-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">
          {formatUsd(withdrawal.amount)} · {withdrawal.status.replaceAll("_", " ")}
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? "Hide attempts" : "Show attempts"}
        </Button>
      </div>
      {unknown && (
        <Notice title="Transfer outcome unknown" variant="destructive">
          A transfer was sent but not confirmed. It is never retried or resubmitted automatically.
          Reconcile it against the provider evidence before any further action.
        </Notice>
      )}
      <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">Requested</dt>
          <dd>{formatInstant(withdrawal.requestedAt)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Destination</dt>
          <dd>
            {withdrawal.destinationAsset} on {withdrawal.destinationNetwork}, wallet ending{" "}
            {withdrawal.walletHashTail}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Settled</dt>
          <dd>
            {withdrawal.settledAt === null ? "Not settled" : formatInstant(withdrawal.settledAt)}
          </dd>
        </div>
        <div className="sm:col-span-3">
          <dt className="text-muted-foreground">Decision</dt>
          <dd className="admin-break">
            {withdrawal.decidedAt === null
              ? "Undecided"
              : `${formatInstant(withdrawal.decidedAt)}: ${withdrawal.decisionReason ?? "no reason recorded"}`}
          </dd>
        </div>
      </dl>
      {open && <Attempts id={withdrawal.id} />}
    </li>
  );
}

/**
 * The affiliate withdrawal queue. It lists recorded requests and recorded transfer evidence only:
 * there is no sender, no decision control and no resubmit action here. Decisions and attempt
 * recording are staged until the coordinated Phase 9 cutover.
 */
export function AffiliateWithdrawalsPanel() {
  const [status, setStatus] = useState<AffiliateWithdrawalStatus | "">("");
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) => withdrawalQueue(status === "" ? undefined : status, signal),
      [status],
    ),
  );
  return (
    <section aria-label="Withdrawal queue" className="space-y-3">
      <h3 className="text-base font-semibold">Withdrawal queue</h3>
      <Notice title="Read-only evidence">
        Approving, rejecting and recording transfer attempts is staged until the coordinated Phase 9
        cutover. Nothing on this page sends funds, and an uncertain send is never resubmitted.
      </Notice>
      <div className="max-w-xs">
        <LabeledSelect
          label="Status"
          value={status}
          onChange={(value) => setStatus(value as AffiliateWithdrawalStatus | "")}
          options={[
            { value: "", label: "All statuses" },
            ...AFFILIATE_WITHDRAWAL_STATUSES.map((value) => ({
              value,
              label: value.replaceAll("_", " "),
            })),
          ]}
        />
      </div>
      {resource.loading ? (
        <LoadingBlock />
      ) : resource.error !== null || resource.data === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : resource.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">No withdrawal requests match this filter.</p>
      ) : (
        <ul className="space-y-3">
          {resource.data.map((withdrawal) => (
            <Row key={withdrawal.id} withdrawal={withdrawal} />
          ))}
        </ul>
      )}
    </section>
  );
}
