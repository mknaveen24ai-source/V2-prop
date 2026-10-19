import { useCallback, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import {
  DateValue,
  FactGrid,
  Notice,
  ReasonDialog,
  ResourcePanel,
  SearchInput,
  Status,
} from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { AdminApiError } from "../lib/api-client";
import {
  getChallengeReviewDetail,
  listChallengeReviews,
  submitChallengeReviewDecision,
  type ChallengeReviewDecision,
} from "../lib/operations-api";

export function ChallengeReviewsQueueRoute() {
  const [status, setStatus] = useState<"" | "PENDING_ADMIN_REVIEW" | "HELD">("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);
  const resource = useResource(
    useCallback(
      (signal: AbortSignal) =>
        listChallengeReviews(
          {
            ...(status ? { status } : {}),
            search,
            limit,
            offset,
          },
          signal,
        ),
      [status, search, limit, offset],
    ),
  );
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Challenge operations</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
          Challenge Reviews
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Qualified attempts awaiting review, oldest request first.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <SearchInput
          label="Search email or public account ID"
          value={search}
          onChange={(value) => {
            setSearch(value);
            setOffset(0);
          }}
        />
        <label className="space-y-2 text-sm font-medium">
          Review status
          <select
            className="admin-select"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as typeof status);
              setOffset(0);
            }}
          >
            <option value="">All</option>
            <option value="PENDING_ADMIN_REVIEW">Pending</option>
            <option value="HELD">Held</option>
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium">
          Page size
          <select
            className="admin-select"
            value={limit}
            onChange={(event) => {
              setLimit(Number(event.target.value));
              setOffset(0);
            }}
          >
            {[25, 50, 100].map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <Card>
          <CardHeader>
            <CardTitle>Review queue</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="admin-table-wrap">
              <table className="admin-table whitespace-nowrap">
                <thead>
                  <tr>
                    {[
                      "Public Account ID",
                      "Trader",
                      "Account Size",
                      "Net Profit",
                      "Profit Target",
                      "Consistency",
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
                  {resource.data?.items.map((item) => (
                    <tr key={item.attemptId}>
                      <td>
                        <Link
                          className="font-mono text-xs hover:underline"
                          to={`/challenge-reviews/${item.attemptId}`}
                        >
                          {item.publicAccountId}
                        </Link>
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
            {resource.data?.items.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No challenge reviews match these filters.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - limit))}
              >
                Previous
              </Button>
              <span className="text-sm text-muted-foreground">
                Page {Math.floor(offset / limit) + 1}
              </span>
              <Button
                variant="outline"
                disabled={!resource.data?.pagination.hasMore}
                onClick={() => setOffset(offset + limit)}
              >
                Next
              </Button>
            </div>
          </CardContent>
        </Card>
      </ResourcePanel>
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

function capturedDuration(snapshot: Readonly<Record<string, unknown>>) {
  const rule = snapshot["purchasedRule"];
  if (rule !== null && typeof rule === "object" && !Array.isArray(rule)) {
    const captured = rule as Record<string, unknown>;
    if (typeof captured["ruleVersionId"] === "string" && captured["ruleVersionId"].length > 0) {
      if (
        snapshot["challengeType"] === "ONE_STEP" &&
        snapshot["deadlineAt"] === null &&
        captured["ruleVersion"] === 3 &&
        captured["durationDays"] === null
      )
        return { label: "Evaluation Duration", value: "Unlimited" };
      const days = captured["durationDays"];
      if (
        snapshot["deadlineAt"] === null &&
        typeof days === "number" &&
        Number.isSafeInteger(days) &&
        days > 0 &&
        typeof captured["ruleVersion"] === "number" &&
        Number.isSafeInteger(captured["ruleVersion"]) &&
        captured["ruleVersion"] > 0
      )
        return { label: "Evaluation Duration", value: `${days} ${days === 1 ? "day" : "days"}` };
    }
  }
  return { label: "Deadline", value: timestamp(snapshot["deadlineAt"]) };
}

export function ChallengeReviewDetailRoute() {
  const { attemptId = "" } = useParams();
  const resource = useResource(
    useCallback((signal: AbortSignal) => getChallengeReviewDetail(attemptId, signal), [attemptId]),
  );
  const [decision, setDecision] = useState<ChallengeReviewDecision | null>(null);
  const [notes, setNotes] = useState("");
  const [approvalReason, setApprovalReason] = useState("Qualification requirements verified");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const inFlight = useRef(false);
  const detail = resource.data;
  const snapshot = detail?.eligibilitySnapshot ?? {};
  const reviewable = detail?.status === "PENDING_ADMIN_REVIEW" || detail?.status === "HELD";
  async function submit(reason: string): Promise<boolean> {
    if (!decision || !detail || inFlight.current) return false;
    inFlight.current = true;
    setPending(true);
    setNotice(null);
    try {
      await submitChallengeReviewDecision(attemptId, {
        decision,
        reason,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        idempotencyKey: crypto.randomUUID(),
      });
      setNotice("Decision confirmed. Review evidence refreshed.");
      setNotes("");
      return true;
    } catch (error) {
      const prefix =
        error instanceof AdminApiError && error.status === 409
          ? "Review conflict"
          : error instanceof AdminApiError && error.status === 403
            ? "Permission or CSRF denied"
            : "Decision not confirmed";
      setNotice(`${prefix}: ${errorMessage(error)} Review refreshed evidence before trying again.`);
      setDecision(null);
      return false;
    } finally {
      resource.reload();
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
      {notice && <Notice title="Review operation">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {detail && (
          <div className="space-y-5">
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
                    { label: "Public account ID", value: detail.publicAccountId },
                    { label: "Challenge ID", value: detail.challengeId },
                    { label: "Challenge type", value: detail.challengeType },
                    { label: "Account size", value: detail.accountSize },
                    { label: "Attempt version", value: detail.version },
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
            <Card>
              <CardHeader>
                <CardTitle>Review decision</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                {reviewable ? (
                  <>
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
                          disabled={pending || (action === "APPROVE" && !approvalReason.trim())}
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
      </ResourcePanel>
      <ReasonDialog
        key={decision ?? "closed"}
        open={decision !== null}
        onOpenChange={(open) => {
          if (!open) setDecision(null);
        }}
        title={
          decision === "APPROVE"
            ? "Approve challenge review"
            : decision === "HOLD"
              ? "Hold challenge review"
              : "Reject challenge review"
        }
        description={
          decision === "APPROVE" ? (
            <>
              Approval on the final One-Step phase passes the challenge and creates a KYC
              requirement. Historical accounts follow their existing phase progression.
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
