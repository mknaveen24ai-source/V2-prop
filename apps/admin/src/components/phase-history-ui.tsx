import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import type {
  AdminQualificationSummary,
  AdminTradeItem,
} from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { errorMessage } from "../hooks/use-resource";
import { useCommandKey } from "../hooks/use-command-key";
import { reauthenticateAdmin } from "../lib/governance-api";
import {
  FAILURE_LABEL,
  failureKind,
  isRetryableFailure,
  resolveQualification,
} from "../lib/phase-history-api";
import { GuardedActionDialog } from "./guarded-action-dialog";
import { DateValue, FactGrid, Notice, Status } from "./ui";

/** One failure state per kind: forbidden, stale, conflict, not found, invalid or unavailable. */
export function FailureNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const kind = failureKind(error);
  return (
    <div className="space-y-3" data-failure-kind={kind}>
      <Notice title={FAILURE_LABEL[kind]} variant="destructive">
        {errorMessage(error)}
        {kind === "STALE" || kind === "CONFLICT"
          ? " Refresh the evidence and confirm again; the earlier confirmation was not applied."
          : null}
      </Notice>
      {onRetry && (
        <Button variant="outline" onClick={onRetry}>
          {kind === "STALE" || kind === "CONFLICT" ? "Refresh evidence" : "Retry"}
        </Button>
      )}
    </div>
  );
}

const nullable = (value: string | null) => (value === null ? "Unknown" : value);

export function TradeTable({
  trades,
  traderId,
}: {
  trades: readonly AdminTradeItem[];
  /** When known, each trade links to its exact phase and attempt workspace. */
  traderId?: string;
}) {
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Trade</th>
            <th scope="col">Scope</th>
            <th scope="col">Market</th>
            <th scope="col">Volume</th>
            <th scope="col">Entry / exit</th>
            <th scope="col">Net P&amp;L</th>
            <th scope="col">Close</th>
            <th scope="col">Opened / closed</th>
          </tr>
        </thead>
        <tbody>
          {trades.map((trade) => (
            <tr key={trade.tradeId}>
              <td className="admin-break font-mono text-xs">
                {trade.tradeId}
                <br />
                <Status value={trade.positionStatus} />
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs">
                    {trade.executionCount} execution{trade.executionCount === 1 ? "" : "s"}
                  </summary>
                  <ul className="mt-2 space-y-1 text-xs">
                    {trade.executions.map((execution) => (
                      <li key={execution.id} className="admin-break font-mono">
                        {execution.executionType} {execution.side} {execution.volume} @{" "}
                        {execution.executionPrice} · commission {execution.commission} · swap{" "}
                        {execution.swap} · gross {nullable(execution.grossRealizedPnl)} · net{" "}
                        {nullable(execution.netRealizedPnl)}
                        {execution.closeReason ? ` · ${execution.closeReason}` : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              </td>
              <td className="text-xs">
                <Link
                  className="font-mono underline-offset-4 hover:underline"
                  to={`/accounts/${trade.scope.tradingAccountId}`}
                >
                  {trade.scope.publicAccountId}
                </Link>
                <br />
                {trade.scope.phaseNumber === null
                  ? "No evaluation phase"
                  : `Phase ${trade.scope.phaseNumber} · attempt ${trade.scope.attemptNumber ?? "?"}`}
                {traderId &&
                trade.scope.challengeId &&
                trade.scope.phaseNumber !== null &&
                trade.scope.attemptId ? (
                  <>
                    <br />
                    <Link
                      className="underline-offset-4 hover:underline"
                      to={`/traders/${traderId}/evaluations/${trade.scope.challengeId}/phases/${trade.scope.phaseNumber}/attempts/${trade.scope.attemptId}`}
                    >
                      Open workspace
                    </Link>
                  </>
                ) : null}
              </td>
              <td className="font-mono text-xs">
                {trade.symbol} · {trade.side}
              </td>
              <td className="font-mono text-xs tabular-nums">
                {trade.closedVolume ?? "Open"} / {trade.initialVolume}
              </td>
              <td className="font-mono text-xs tabular-nums">
                {trade.entryPrice} / {nullable(trade.averageExitPrice)}
              </td>
              <td className="font-mono text-xs tabular-nums">{nullable(trade.netRealizedPnl)}</td>
              <td className="text-xs">{trade.closeReason?.replaceAll("_", " ") ?? "—"}</td>
              <td className="whitespace-nowrap text-xs">
                <DateValue value={trade.openedAt} />
                <br />
                <DateValue value={trade.closedAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The fence fields are required; evidence fields are shown only when the source carries them. */
export type QualificationView = Pick<
  AdminQualificationSummary,
  "qualificationId" | "status" | "latestReconciliationSequence" | "lifecycleVersion"
> &
  Partial<
    Pick<
      AdminQualificationSummary,
      "reasonCode" | "preLiquidationBalance" | "postLiquidationBalance" | "recordedAt"
    >
  >;

/**
 * REVIEW_REQUIRED resolution (design 5.2). The browser sends only identifiers and versions it was
 * shown; the server re-runs the proof. No money, target or risk fact is editable, and a success is a
 * RECONCILED record, never an approval, advance or Funded activation.
 */
export function QualificationResolveCard({
  attemptId,
  qualification,
  onResolved,
}: {
  attemptId: string;
  qualification: QualificationView;
  onResolved: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "destructive"; text: string } | null>(
    null,
  );
  const button = useRef<HTMLButtonElement | null>(null);
  const keys = useCommandKey();
  async function confirm(input: {
    reason: string;
    password: string;
    totpCode: string;
  }): Promise<boolean> {
    const fingerprint = [
      qualification.qualificationId,
      qualification.lifecycleVersion,
      qualification.latestReconciliationSequence,
      input.reason,
    ].join("|");
    const proof = await reauthenticateAdmin(
      "EVALUATION_RECONCILIATION_RESOLVE",
      input.password,
      input.totpCode,
    );
    try {
      const result = await resolveQualification(
        attemptId,
        {
          qualificationId: qualification.qualificationId,
          expectedLifecycleVersion: qualification.lifecycleVersion,
          expectedReconciliationSequence: qualification.latestReconciliationSequence,
          reason: input.reason,
          idempotencyKey: keys.keyFor(fingerprint),
        },
        proof,
      );
      keys.reset();
      setNotice(
        result.appended
          ? {
              tone: "success",
              text: `Proof re-run: record ${result.sequence} is ${result.status.replaceAll("_", " ")}. Ordinary review may now proceed; nothing was approved.`,
            }
          : {
              tone: "destructive",
              text: `The proof could not be reconstructed; the record stays ${result.status.replaceAll("_", " ")}${result.reasonCode ? ` (${result.reasonCode})` : ""}.`,
            },
      );
      onResolved();
      return true;
    } catch (error) {
      if (!isRetryableFailure(error)) keys.reset();
      throw error;
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Qualification reconciliation</CardTitle>
        <CardDescription>
          Append-only evidence; resolution re-runs the proof and never approves or funds.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <FactGrid
          facts={[
            { label: "Qualification", value: qualification.qualificationId },
            { label: "Status", value: <Status value={qualification.status} /> },
            ...(qualification.reasonCode !== undefined
              ? [{ label: "Reason code", value: qualification.reasonCode }]
              : []),
            { label: "Reconciliation record", value: qualification.latestReconciliationSequence },
            { label: "Lifecycle version", value: qualification.lifecycleVersion },
            ...(qualification.preLiquidationBalance !== undefined
              ? [
                  {
                    label: "Balance before liquidation",
                    value: qualification.preLiquidationBalance,
                  },
                  {
                    label: "Balance after liquidation",
                    value: qualification.postLiquidationBalance ?? null,
                  },
                ]
              : []),
            ...(qualification.recordedAt !== undefined
              ? [{ label: "Recorded", value: <DateValue value={qualification.recordedAt} /> }]
              : []),
          ]}
        />
        {notice && (
          <Notice title="Qualification resolution" variant={notice.tone}>
            {notice.text}
          </Notice>
        )}
        {qualification.status === "REVIEW_REQUIRED" ? (
          <Button ref={button} variant="outline" onClick={() => setOpen(true)}>
            Re-run qualification proof
          </Button>
        ) : qualification.status === "RISK_BLOCKED" ? (
          <p className="text-sm text-muted-foreground">
            An active risk breach keeps this record RISK_BLOCKED. There is no manual bypass.
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">
            No resolution action applies to this status.
          </p>
        )}
        <GuardedActionDialog
          open={open}
          onOpenChange={setOpen}
          title="Re-run qualification proof"
          description={`Records version ${qualification.lifecycleVersion}, reconciliation record ${qualification.latestReconciliationSequence}. A newer record or version is refused as stale. Success appends a RECONCILED record only; it does not approve, advance or grant a Funded account.`}
          actionLabel="Re-run proof"
          onConfirm={confirm}
          returnFocusRef={button}
        />
      </CardContent>
    </Card>
  );
}
