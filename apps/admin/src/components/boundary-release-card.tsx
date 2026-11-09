import { useCallback, useRef, useState } from "react";
import type {
  BoundaryDayItem,
  BoundaryDayReleaseResult,
} from "@propfirm/contracts/admin-operations";
import type { AccountLifecycleResult } from "@propfirm/contracts/account-lifecycle";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { useCommandKey } from "../hooks/use-command-key";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { reauthenticateAdmin } from "../lib/governance-api";
import {
  FAILURE_LABEL,
  failureKind,
  getBoundaryDays,
  isRetryableFailure,
  releaseBoundaryDay,
} from "../lib/phase-history-api";
import { GuardedActionDialog } from "./guarded-action-dialog";
import { FailureNotice } from "./phase-history-ui";
import { DateValue, FactGrid, Notice, Status } from "./ui";

/** Server eligibility reasons in operator words; the server remains the authority. */
const RELEASE_REASON_TEXT: Record<BoundaryDayItem["releaseReason"], string> = {
  FLAT_EVIDENCE_VERIFIED: "Flat evidence verified: releasable.",
  EXPOSED_PROOF_UNAVAILABLE:
    "The capture had open exposure and no reviewed server calculation exists yet, so it cannot be released here.",
  CAPTURE_UNAVAILABLE: "No usable evidence capture exists for this day.",
  PERMANENT_BLOCK: "A permanent block applies; it cannot be released.",
  MODE_UNSUPPORTED: "The account's current mode does not support a boundary-day release.",
  ALREADY_RELEASED: "Already released.",
};

function releasable(day: BoundaryDayItem): boolean {
  return day.releasable && day.captureId !== null && day.expectedFenceId !== null;
}

/**
 * Boundary-day release, flat evidence only (design 5.1). The card lists the account's boundary days
 * from `GET /admin/accounts/:id/boundary-days`; the operator picks a releasable day and the capture
 * and fence ids come from that read, never from typing. It has no reference, equity, floor or
 * balance field. Exposed-position evidence is listed as not releasable with the server's reason, and
 * this card never labels itself full D-77 acceptance.
 */
export function BoundaryReleaseCard({
  accountId,
  lifecycle,
  lifecycleError,
  onReleased,
}: {
  accountId: string;
  lifecycle: AccountLifecycleResult | null;
  lifecycleError: unknown;
  onReleased: (result: BoundaryDayReleaseResult) => void;
}) {
  const days = useDetailedResource(
    useCallback((signal: AbortSignal) => getBoundaryDays(accountId, signal), [accountId]),
  );
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<BoundaryDayReleaseResult | null>(null);
  const [failure, setFailure] = useState<{ title: string; text: string } | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const keys = useCommandKey();
  const rolling = lifecycle !== null && lifecycle.model === "ROLLING" ? lifecycle.lifecycle : null;
  const lifecycleVersion = rolling?.version ?? null;
  const chosen =
    days.data?.days.find((candidate) => candidate.day === selectedDay && releasable(candidate)) ??
    null;
  const day = chosen?.day ?? "";
  const captureId = chosen?.captureId ?? "";
  const fenceId = chosen?.expectedFenceId ?? "";

  function begin() {
    if (chosen === null) return;
    setFailure(null);
    setOpen(true);
  }
  async function confirm(input: { reason: string; password: string; totpCode: string }) {
    if (chosen === null || chosen.captureId === null || chosen.expectedFenceId === null)
      throw new Error("No releasable day is selected.");
    const fingerprint = [
      chosen.day,
      chosen.captureId,
      chosen.expectedFenceId,
      lifecycleVersion ?? "",
      input.reason,
    ].join("|");
    const proof = await reauthenticateAdmin(
      "RISK_BOUNDARY_DAY_RELEASE",
      input.password,
      input.totpCode,
    );
    try {
      const released = await releaseBoundaryDay(
        accountId,
        chosen.day,
        {
          captureId: chosen.captureId,
          expectedFenceId: chosen.expectedFenceId,
          ...(lifecycleVersion === null ? {} : { expectedLifecycleVersion: lifecycleVersion }),
          reason: input.reason,
          idempotencyKey: keys.keyFor(fingerprint),
        },
        proof,
      );
      keys.reset();
      setResult(released);
      setSelectedDay(null);
      days.refresh();
      onReleased(released);
      return true;
    } catch (error) {
      if (!isRetryableFailure(error)) {
        keys.reset();
        setFailure({
          title: FAILURE_LABEL[failureKind(error)],
          text: "The release was not applied and the restriction is unchanged. Re-read the evidence before trying again.",
        });
        days.refresh();
      }
      throw error;
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Boundary-day release</CardTitle>
        <CardDescription>
          Flat evidence only. Releases a blocked broker trading day from a durable flat capture.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <Notice title="Limitation">
          Only a verified flat capture can be released here. Evidence with open exposure is shown as
          unavailable for release until a separately reviewed server calculation exists. This is not
          full boundary-day acceptance. No amount can be entered; the server derives everything.
        </Notice>
        {lifecycleError !== null ? (
          <Notice title="Lifecycle unavailable">
            The lifecycle could not be read ({FAILURE_LABEL[failureKind(lifecycleError)]}). The
            release is sent without a lifecycle fence only for non-rolling accounts.
          </Notice>
        ) : lifecycle !== null && rolling === null ? (
          <Notice title="Lifecycle">
            Account model {lifecycle.model}; no lifecycle fence applies.
          </Notice>
        ) : null}
        {rolling && (
          <FactGrid
            facts={[
              { label: "Lifecycle state", value: <Status value={rolling.state} /> },
              { label: "Lifecycle version (fence)", value: rolling.version },
              { label: "As of", value: <DateValue value={rolling.serverNow} /> },
              {
                label: "Active holds",
                value: rolling.holds.map((hold) => hold.reason).join(", ") || "None",
              },
            ]}
          />
        )}
        {days.loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading boundary-day evidence
          </p>
        ) : days.error !== null || days.data === null ? (
          <FailureNotice error={days.error} onRetry={days.reload} />
        ) : days.data.days.length === 0 ? (
          <Notice title="No boundary days">
            No boundary-day evidence exists for this account, so there is nothing to release.
          </Notice>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <caption className="sr-only">Boundary days of this account, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Select</th>
                  <th scope="col">Broker trading day</th>
                  <th scope="col">State</th>
                  <th scope="col">Evidence</th>
                  <th scope="col">Open positions captured</th>
                  <th scope="col">Closed balance</th>
                  <th scope="col">Captured</th>
                  <th scope="col">Release</th>
                </tr>
              </thead>
              <tbody>
                {days.data.days.map((candidate) => (
                  <tr key={candidate.day}>
                    <td>
                      <input
                        type="radio"
                        name="boundary-day"
                        aria-label={`Select ${candidate.day}`}
                        checked={chosen?.day === candidate.day}
                        disabled={!releasable(candidate)}
                        onChange={() => {
                          setSelectedDay(candidate.day);
                          setResult(null);
                          setFailure(null);
                        }}
                      />
                    </td>
                    <td>{candidate.day}</td>
                    <td>
                      <Status value={candidate.state} />
                    </td>
                    <td>{candidate.evidence}</td>
                    <td>{candidate.capturedOpenPositions ?? "Not available"}</td>
                    <td>
                      {candidate.closedBalance === null
                        ? "Not available"
                        : `${candidate.closedBalance} USD`}
                    </td>
                    <td>
                      <DateValue value={candidate.capturedAt} />
                    </td>
                    <td>
                      {releasable(candidate) ? (
                        <span>Releasable. {RELEASE_REASON_TEXT[candidate.releaseReason]}</span>
                      ) : (
                        <span>
                          Not releasable. {RELEASE_REASON_TEXT[candidate.releaseReason]}
                          {candidate.blockedReason !== null && (
                            <> Blocked reason: {candidate.blockedReason}.</>
                          )}
                          {candidate.release !== null && (
                            <>
                              {" "}
                              Release {candidate.release.releaseId} (audit{" "}
                              {candidate.release.auditEventId}).
                            </>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {chosen && (
          <FactGrid
            facts={[
              { label: "Selected day", value: chosen.day },
              { label: "Evidence capture", value: <span className="font-mono">{captureId}</span> },
              { label: "Day fence", value: <span className="font-mono">{fenceId}</span> },
            ]}
          />
        )}
        {failure && (
          <Notice title={failure.title} variant="destructive">
            {failure.text}
          </Notice>
        )}
        {result && (
          <Notice title="Boundary day released" variant="success">
            Release {result.releaseId} for {result.brokerTradingDay} from {result.evidence} evidence
            {result.replayed ? " (replay of the identical command)" : ""}. Audit event{" "}
            {result.auditEventId}.
          </Notice>
        )}
        <Button ref={button} variant="outline" onClick={begin} disabled={chosen === null}>
          Release blocked day
        </Button>
        {chosen === null && (
          <p className="text-xs text-muted-foreground">
            Select a releasable day above. Evidence and fence are taken from the server read.
          </p>
        )}
        <GuardedActionDialog
          open={open}
          onOpenChange={setOpen}
          title="Release blocked boundary day"
          description={`Releases ${day || "the day"} for this account from capture ${captureId} against fence ${fenceId}${lifecycleVersion ? ` at lifecycle version ${lifecycleVersion}` : ""}. A moved fence or version is refused. The release is audited and cannot be undone here.`}
          actionLabel="Release day"
          onConfirm={confirm}
          returnFocusRef={button}
        />
      </CardContent>
    </Card>
  );
}
