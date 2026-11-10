import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ADMIN_REVIEW_QUEUE_STATUSES,
  type AdminReviewDetail,
} from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { FailureNotice, QualificationResolveCard } from "../components/phase-history-ui";
import { DateValue, FactGrid, Notice, ReasonDialog, SearchInput, Status } from "../components/ui";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { useCommandKey } from "../hooks/use-command-key";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { errorMessage } from "../hooks/use-resource";
import {
  FAILURE_LABEL,
  failureKind,
  getReviewDetail,
  isRetryableFailure,
  listReviewQueue,
  submitReviewDecision,
} from "../lib/phase-history-api";

type ReviewDecision = "APPROVE" | "HOLD" | "REJECT";

const PAGE_SIZES = [25, 50, 100];

function Loading() {
  return (
    <div role="status" aria-label="Loading data" className="space-y-3">
      <Skeleton className="h-12 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/** Queue filters, offset and page size live in the URL: a link, reload or Back restores them. */
export function ChallengeReviewsQueueRoute() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const plan = params.get("plan") ?? "";
  const phaseNumber = params.get("phaseNumber") ?? "";
  const traderId = params.get("traderId") ?? "";
  const challengeId = params.get("challengeId") ?? "";
  const search = params.get("search") ?? "";
  const limit = PAGE_SIZES.includes(Number(params.get("limit"))) ? Number(params.get("limit")) : 25;
  const offset = Math.max(0, Number.parseInt(params.get("offset") ?? "0", 10) || 0);
  function patch(changes: Record<string, string | null>, resetOffset = true) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    if (resetOffset) next.delete("offset");
    setParams(next, { replace: changes["search"] !== undefined });
  }
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) =>
        listReviewQueue(
          { status, plan, phaseNumber, traderId, challengeId, search, limit, offset },
          signal,
        ),
      [status, plan, phaseNumber, traderId, challengeId, search, limit, offset],
    ),
  );
  const heading = useRef<HTMLHeadingElement | null>(null);
  const first = useRef(true);
  useEffect(() => {
    if (resource.loading) return;
    if (!first.current) heading.current?.focus();
    first.current = false;
  }, [resource.loading, offset]);
  const page = resource.data;
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Challenge operations</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
          Challenge Reviews
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Qualified attempts awaiting review, oldest request first. Each row is one exact phase
          attempt.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <SearchInput
          label="Search email or public account ID"
          value={search}
          onChange={(value) => patch({ search: value })}
        />
        <label className="space-y-2 text-sm font-medium">
          Review status
          <select
            className="admin-select"
            value={status}
            onChange={(event) => patch({ status: event.target.value })}
          >
            <option value="">All</option>
            {ADMIN_REVIEW_QUEUE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value === "PENDING_ADMIN_REVIEW"
                  ? "Pending"
                  : value.charAt(0) + value.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium">
          Plan
          <select
            className="admin-select"
            value={plan}
            onChange={(event) => patch({ plan: event.target.value })}
          >
            <option value="">All</option>
            <option value="ONE_STEP">One-Step</option>
            <option value="TWO_STEP">Two-Step</option>
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium">
          Phase
          <select
            className="admin-select"
            value={phaseNumber}
            onChange={(event) => patch({ phaseNumber: event.target.value })}
          >
            <option value="">All</option>
            <option value="1">Phase 1</option>
            <option value="2">Phase 2</option>
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium">
          Trader ID
          <Input
            value={traderId}
            onChange={(event) => patch({ traderId: event.target.value.trim() }, true)}
            placeholder="Trader UUID"
          />
        </label>
        <label className="space-y-2 text-sm font-medium">
          Challenge ID
          <Input
            value={challengeId}
            onChange={(event) => patch({ challengeId: event.target.value.trim() }, true)}
            placeholder="Challenge UUID"
          />
        </label>
        <label className="space-y-2 text-sm font-medium">
          Page size
          <select
            className="admin-select"
            value={limit}
            onChange={(event) => patch({ limit: event.target.value })}
          >
            {PAGE_SIZES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      </div>
      {resource.loading ? (
        <Loading />
      ) : resource.error !== null || page === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>
              <h2
                ref={heading}
                tabIndex={-1}
                className="outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Review queue
              </h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="admin-table-wrap">
              <table className="admin-table whitespace-nowrap">
                <thead>
                  <tr>
                    {[
                      "Public Account ID",
                      "Phase / attempt",
                      "Trader",
                      "Account Size",
                      "Net Profit",
                      "Profit Target",
                      "Consistency",
                      "Qualification",
                      "Requested At",
                      "Review Age",
                      "Status",
                    ].map((label) => (
                      <th scope="col" key={label}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {page.items.map((item) => (
                    <tr key={item.attemptId}>
                      <td>
                        <Link
                          className="font-mono text-xs hover:underline"
                          to={`/challenge-reviews/${item.attemptId}`}
                        >
                          {item.publicAccountId}
                        </Link>
                      </td>
                      <td className="text-xs">
                        {item.challengeType.replace("_", "-")} · phase {item.phaseNumber} · attempt{" "}
                        {item.attemptNumber}
                      </td>
                      <td>
                        <p>{item.traderName ?? "—"}</p>
                        <p className="admin-break text-xs text-muted-foreground">
                          {item.traderEmail}
                        </p>
                      </td>
                      <td className="font-mono tabular-nums">{item.accountSize}</td>
                      <td className="font-mono tabular-nums">{item.totalNetProfit ?? "—"}</td>
                      <td>{item.profitTargetPct === null ? "—" : `${item.profitTargetPct}%`}</td>
                      <td>{item.consistencyPct === null ? "—" : `${item.consistencyPct}%`}</td>
                      <td>
                        {item.qualificationStatus === null ? (
                          "—"
                        ) : (
                          <Status value={item.qualificationStatus} />
                        )}
                      </td>
                      <td>
                        <DateValue value={item.requestedAt} />
                      </td>
                      <td>{reviewAge(item.requestedAt)}</td>
                      <td>
                        <Status value={item.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {page.items.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No challenge reviews match these filters.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                disabled={offset === 0}
                onClick={() => patch({ offset: String(Math.max(0, offset - limit)) }, false)}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {Math.floor(offset / limit) + 1}
              </span>
              <Button
                variant="outline"
                disabled={!page.pagination.hasMore}
                onClick={() => patch({ offset: String(offset + limit) }, false)}
              >
                Next
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </>
  );
}
function reviewAge(value: string) {
  const elapsed = Date.now() - new Date(value).getTime();
  if (!Number.isFinite(elapsed)) return "—";
  const minutes = Math.max(0, Math.floor(elapsed / 60000));
  return minutes < 60
    ? `${minutes}m`
    : minutes < 1440
      ? `${Math.floor(minutes / 60)}h`
      : `${Math.floor(minutes / 1440)}d`;
}
const qualificationFields = [
  ["profitTargetPct", "Target %"],
  ["requiredProfit", "Required profit"],
  ["totalNetProfit", "Net profit"],
  ["highestProfitableDay", "Highest profitable day"],
  ["consistencyPct", "Consistency %"],
  ["scalpingRealizedNetProfit", "Scalping realized net profit"],
  ["scalpingPct", "Scalping %"],
  ["scalpingCompletionHold", "Scalping completion hold"],
  ["dailyReference", "Daily reference"],
  ["dailyFloor", "Daily floor"],
  ["highestBalance", "Highest balance"],
  ["trailingFloor", "Trailing floor"],
  ["newsWarningCount", "Historical news warnings"],
  ["newsViolationCount", "Historical news violations"],
  ["terminalBreachExists", "Terminal breach"],
  ["openPositionCount", "Open position count"],
  ["pendingOrderCount", "Pending order count"],
  ["brokerTradingDay", "Broker trading day"],
] as const;
function evidence(value: unknown) {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return typeof value === "string" || typeof value === "number" ? String(value) : "—";
}
function timestamp(value: unknown) {
  return typeof value === "string" ? <DateValue value={value} /> : "—";
}

/**
 * The evidence contract is flat (nested objects arrive as dotted keys), so the purchased rule is
 * read from `purchasedRule.*`. Unlimited is shown only from complete captured version-3 evidence.
 */
function capturedDuration(snapshot: Readonly<Record<string, unknown>>) {
  const ruleVersionId = snapshot["purchasedRule.ruleVersionId"];
  const ruleVersion = snapshot["purchasedRule.ruleVersion"];
  const durationDays = snapshot["purchasedRule.durationDays"];
  if (typeof ruleVersionId === "string" && ruleVersionId.length > 0) {
    if (
      snapshot["challengeType"] === "ONE_STEP" &&
      snapshot["deadlineAt"] === null &&
      ruleVersion === 3 &&
      durationDays === null
    )
      return { label: "Evaluation Duration", value: "No maximum" };
    if (
      snapshot["deadlineAt"] === null &&
      typeof durationDays === "number" &&
      Number.isSafeInteger(durationDays) &&
      durationDays > 0 &&
      typeof ruleVersion === "number" &&
      Number.isSafeInteger(ruleVersion) &&
      ruleVersion > 0
    )
      return {
        label: "Evaluation Duration",
        value: `${durationDays} ${durationDays === 1 ? "day" : "days"}`,
      };
  }
  return { label: "Deadline", value: timestamp(snapshot["deadlineAt"]) };
}

/** Presentational only: the server owns the approval consequence and enforces every fence. */
function approvalConsequence(detail: AdminReviewDetail): string {
  const final =
    (detail.challengeType === "ONE_STEP" && detail.phaseNumber === 1) ||
    (detail.challengeType === "TWO_STEP" && detail.phaseNumber === 2);
  return final
    ? `Approving phase ${detail.phaseNumber} is the FINAL approval of this ${detail.challengeType.replace("_", "-")} evaluation. It passes the evaluation only; a Funded account needs a separate paid Funded activation and is not created by this approval.`
    : `Approving phase ${detail.phaseNumber} advances the evaluation to phase ${detail.phaseNumber + 1} with a new account. Approving this phase cannot approve phase ${detail.phaseNumber + 1}.`;
}

export function ChallengeReviewDetailRoute() {
  const { attemptId = "" } = useParams();
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => getReviewDetail(attemptId, signal), [attemptId]),
  );
  const [decision, setDecision] = useState<ReviewDecision | null>(null);
  const [notes, setNotes] = useState("");
  const [approvalReason, setApprovalReason] = useState("Qualification requirements verified");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{
    tone: "default" | "destructive" | "success";
    title: string;
    text: string;
  } | null>(null);
  const inFlight = useRef(false);
  const keys = useCommandKey();
  const detail = resource.data;
  const snapshot = detail?.eligibilitySnapshot ?? {};
  const reviewable = detail?.status === "PENDING_ADMIN_REVIEW" || detail?.status === "HELD";
  const qualificationBlocks =
    detail !== null &&
    detail.qualificationStatus !== null &&
    detail.qualificationStatus !== "RECONCILED";
  async function submit(reason: string): Promise<boolean> {
    if (!decision || !detail || inFlight.current) return false;
    inFlight.current = true;
    setPending(true);
    setNotice(null);
    const fingerprint = [
      decision,
      reason,
      notes.trim(),
      detail.version,
      detail.phaseNumber,
      detail.lifecycleVersion ?? "",
    ].join("|");
    try {
      const result = await submitReviewDecision(attemptId, {
        decision,
        reason,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        idempotencyKey: keys.keyFor(fingerprint),
        expectedAttemptVersion: detail.version,
        expectedPhaseNumber: detail.phaseNumber,
        ...(detail.lifecycleVersion === null
          ? {}
          : { expectedLifecycleVersion: detail.lifecycleVersion }),
      });
      keys.reset();
      setNotice({
        tone: "success",
        title: "Decision confirmed",
        text: `${result.decision} recorded for phase ${result.lifecycle.phaseNumber}${result.replayed ? " (replay of an earlier identical decision)" : ""}. Review evidence refreshed.`,
      });
      setNotes("");
      resource.reload();
      return true;
    } catch (error) {
      const retryable = isRetryableFailure(error);
      if (!retryable) keys.reset();
      const kind = failureKind(error);
      setNotice({
        tone: "destructive",
        title: FAILURE_LABEL[kind],
        text: retryable
          ? `${errorMessage(error)} The outcome is unknown: confirm again to retry the identical decision safely.`
          : `${errorMessage(error)} Evidence was refreshed; review the current versions and confirm again.`,
      });
      if (!retryable) {
        setDecision(null);
        resource.reload();
      }
      return false;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }
  return (
    <>
      <div>
        <Link to="/challenge-reviews" className="text-sm text-foreground-secondary hover:underline">
          ← Challenge Reviews
        </Link>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold tracking-tight">Challenge review</h1>
          {detail && <Status value={detail.status} />}
        </div>
        <p className="admin-break mt-1 font-mono text-xs text-muted-foreground">{attemptId}</p>
      </div>
      {notice && (
        <Notice title={notice.title} variant={notice.tone}>
          {notice.text}
        </Notice>
      )}
      {resource.loading ? (
        <Loading />
      ) : resource.error !== null || detail === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Exact attempt</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <FactGrid
                facts={[
                  { label: "Plan", value: detail.challengeType.replace("_", "-") },
                  { label: "Phase", value: `Phase ${detail.phaseNumber}` },
                  { label: "Attempt", value: detail.attemptNumber },
                  { label: "Attempt version", value: detail.version },
                  { label: "Lifecycle version", value: detail.lifecycleVersion },
                  { label: "Public account ID", value: detail.publicAccountId },
                  { label: "Challenge ID", value: detail.challengeId },
                ]}
              />
              <p className="flex flex-wrap gap-4 text-sm">
                <Link
                  className="underline-offset-4 hover:underline"
                  to={`/traders/${detail.userId}/evaluations/${detail.challengeId}`}
                >
                  Evaluation journey
                </Link>
                <Link
                  className="underline-offset-4 hover:underline"
                  to={`/traders/${detail.userId}/evaluations/${detail.challengeId}/phases/${detail.phaseNumber}/attempts/${detail.attemptId}`}
                >
                  Phase workspace
                </Link>
                {detail.tradingAccountId && (
                  <Link
                    className="underline-offset-4 hover:underline"
                    to={`/accounts/${detail.tradingAccountId}`}
                  >
                    Trading account
                  </Link>
                )}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Trader</CardTitle>
            </CardHeader>
            <CardContent>
              <FactGrid
                facts={[
                  { label: "Name", value: detail.trader.name ?? "—" },
                  { label: "Email", value: detail.trader.email },
                  { label: "User ID", value: detail.trader.userId },
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Account</CardTitle>
            </CardHeader>
            <CardContent>
              <FactGrid
                facts={[
                  { label: "Account size", value: detail.accountSize },
                  ...(
                    [
                      ["startingBalance", "Starting balance"],
                      ["settledBalance", "Settled balance"],
                      ["equity", "Equity"],
                    ] as const
                  ).map(([key, label]) => ({ label, value: evidence(snapshot[key]) })),
                ]}
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Qualification evidence</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Immutable evidence captured when completion review was requested.
              </p>
              <FactGrid
                facts={[
                  ...qualificationFields.map(([key, label]) => ({
                    label,
                    value: evidence(snapshot[key]),
                  })),
                  ...(
                    [
                      ["startedAt", "Started at"],
                      ["deadlineAt", "Deadline"],
                      ["qualifyingExecutionAt", "Qualifying execution"],
                      ["evaluatedAt", "Evaluated at"],
                    ] as const
                  ).map(([key, label]) =>
                    key === "deadlineAt"
                      ? capturedDuration(snapshot)
                      : { label, value: timestamp(snapshot[key]) },
                  ),
                ]}
              />
            </CardContent>
          </Card>
          {detail.qualificationId !== null &&
            detail.qualificationStatus !== null &&
            detail.latestReconciliationSequence !== null &&
            detail.lifecycleVersion !== null && (
              <QualificationResolveCard
                attemptId={detail.attemptId}
                qualification={{
                  qualificationId: detail.qualificationId,
                  status: detail.qualificationStatus,
                  latestReconciliationSequence: detail.latestReconciliationSequence,
                  lifecycleVersion: detail.lifecycleVersion,
                }}
                onResolved={resource.refresh}
              />
            )}
          <Card>
            <CardHeader>
              <CardTitle>Review decision</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {reviewable ? (
                <>
                  <Notice title={`Phase ${detail.phaseNumber} approval`}>
                    {approvalConsequence(detail)}
                  </Notice>
                  {qualificationBlocks && (
                    <Notice title="Approval unavailable" variant="destructive">
                      Qualification is {detail.qualificationStatus?.replaceAll("_", " ")}. Approval
                      needs a RECONCILED qualification; hold or reject remain available.
                    </Notice>
                  )}
                  <label className="block space-y-2 text-sm font-medium">
                    Approval reason
                    <Input
                      value={approvalReason}
                      onChange={(event) => setApprovalReason(event.target.value)}
                      maxLength={2000}
                      disabled={pending}
                    />
                  </label>
                  <label className="block space-y-2 text-sm font-medium">
                    Internal notes (optional)
                    <Textarea
                      value={notes}
                      onChange={(event) => setNotes(event.target.value)}
                      maxLength={2000}
                      disabled={pending}
                    />
                  </label>
                  <div className="flex flex-wrap gap-3">
                    {(["APPROVE", "HOLD", "REJECT"] as const).map((action) => (
                      <Button
                        key={action}
                        variant={
                          action === "REJECT"
                            ? "destructive"
                            : action === "HOLD"
                              ? "outline"
                              : "default"
                        }
                        disabled={
                          pending ||
                          (action === "APPROVE" && (!approvalReason.trim() || qualificationBlocks))
                        }
                        onClick={() => setDecision(action)}
                      >
                        {action === "APPROVE" ? "Approve" : action === "HOLD" ? "Hold" : "Reject"}
                      </Button>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">
                  This attempt is no longer reviewable.
                </p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Review history</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {detail.reviewHistory.length === 0 && (
                <p className="text-sm text-muted-foreground">No decisions recorded.</p>
              )}
              {detail.reviewHistory.map((review) => (
                <div
                  className="space-y-2 rounded-md border border-border p-4"
                  key={review.reviewId}
                >
                  <Status value={review.decision} />
                  <p className="admin-break text-sm">{review.reason}</p>
                  {review.notes && (
                    <p className="admin-break whitespace-pre-wrap text-sm text-muted-foreground">
                      {review.notes}
                    </p>
                  )}
                  <p className="admin-break font-mono text-xs text-muted-foreground">
                    Admin {review.adminId} · Review {review.reviewId}
                  </p>
                  <DateValue value={review.createdAt} />
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      )}
      <ReasonDialog
        key={decision ?? "closed"}
        open={decision !== null}
        onOpenChange={(open) => {
          if (!open) setDecision(null);
        }}
        title={
          decision === "APPROVE"
            ? `Approve phase ${detail?.phaseNumber ?? ""} review`
            : decision === "HOLD"
              ? "Hold challenge review"
              : "Reject challenge review"
        }
        description={
          decision === "APPROVE" && detail ? (
            <>
              {approvalConsequence(detail)}
              <br />
              Source versions: attempt {detail.version}
              {detail.lifecycleVersion ? `, lifecycle ${detail.lifecycleVersion}` : ""};
              qualification{" "}
              {detail.qualificationStatus?.replaceAll("_", " ") ??
                "not recorded (historical attempt)"}
              .
              <br />
              Confirm the reason: {approvalReason}
            </>
          ) : decision === "HOLD" ? (
            "Trading account remains locked while review is held."
          ) : (
            "Rejection is irreversible through the review workflow."
          )
        }
        actionLabel={
          decision === "APPROVE"
            ? "Confirm approval"
            : decision === "HOLD"
              ? "Confirm hold"
              : "Confirm rejection"
        }
        initialReason={decision === "APPROVE" ? approvalReason : ""}
        destructive={decision === "REJECT"}
        onConfirm={submit}
      />
    </>
  );
}
