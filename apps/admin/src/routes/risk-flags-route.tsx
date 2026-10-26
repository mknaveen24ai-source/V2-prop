import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Textarea } from "@propfirm/ui/components/textarea";
import { FlagHoldBadge, FlagStatusBadge } from "../components/payout-risk-flags";
import { DateValue, Notice, ResourcePanel } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import {
  RISK_FLAG_TYPES,
  RISK_FLAG_TYPE_LABELS,
  reviewRiskFlag,
  riskFlagDetail,
  riskFlagList,
  type RiskFlag,
  type RiskFlagDecision,
  type RiskFlagStatus,
  type RiskFlagType,
} from "../lib/risk-flags-api";

const STATUSES: readonly RiskFlagStatus[] = ["OPEN", "CONFIRMED", "CLEARED"];
const MAX_EVIDENCE_CHARACTERS = 8_000;

function statusFrom(value: string | null): RiskFlagStatus {
  return STATUSES.find((status) => status === value) ?? "OPEN";
}

function evidenceText(flag: RiskFlag): string {
  const full = JSON.stringify(flag.evidence, null, 2);
  return full.length > MAX_EVIDENCE_CHARACTERS
    ? `${full.slice(0, MAX_EVIDENCE_CHARACTERS)}\n… truncated; the stored evidence is complete`
    : full;
}

function ReviewForm({
  flag,
  pending,
  onReview,
}: {
  flag: RiskFlag;
  pending: boolean;
  onReview: (decision: RiskFlagDecision, reason: string) => Promise<void>;
}) {
  const [decision, setDecision] = useState<RiskFlagDecision>("CLEAR");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const reason = formText(new FormData(event.currentTarget), "reason").trim();
    void onReview(decision, reason);
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      <label className="block space-y-1 text-sm">
        Decision
        <select
          className="admin-select"
          value={decision}
          onChange={(event) => setDecision(event.target.value as RiskFlagDecision)}
        >
          <option value="CLEAR">
            Clear: not a violation{flag.holdsPayouts ? ", release the payout hold" : ""}
          </option>
          <option value="CONFIRM">
            Confirm: record the violation{flag.holdsPayouts ? ", keep the payout hold" : ""}
          </option>
        </select>
      </label>
      <label className="block space-y-1 text-sm">
        Review reason
        <Textarea name="reason" required minLength={20} maxLength={4000} />
      </label>
      <p className="text-xs text-muted-foreground">
        At least 20 characters. The review is final, audit-logged with your reason, and cannot be
        edited. Clearing releases every held payout of the traders named in this flag.
      </p>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Working…" : decision === "CLEAR" ? "Confirm clear" : "Confirm violation"}
      </Button>
    </form>
  );
}

function FlagDetail({
  flagId,
  onReviewed,
}: {
  flagId: string;
  onReviewed: (message: string) => void;
}) {
  const load = useCallback((signal: AbortSignal) => riskFlagDetail(flagId, signal), [flagId]);
  const resource = useResource(load);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flag = resource.data;

  async function review(decision: RiskFlagDecision, reason: string) {
    if (flag === null) return;
    setPending(true);
    setError(null);
    try {
      const result = await reviewRiskFlag(flag.id, {
        decision,
        reason,
        expectedVersion: flag.version,
      });
      onReviewed(
        result.status === "CLEARED"
          ? "Flag cleared. The payout hold for this flag is released."
          : "Violation confirmed. The payout hold stays in place.",
      );
      resource.reload();
    } catch (failure) {
      setError(
        `The review was not recorded: ${errorMessage(failure)} Reload the flag before retrying.`,
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
      {flag !== null && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <FlagStatusBadge status={flag.status} />
            <FlagHoldBadge flag={flag} />
          </div>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-border p-4 text-sm">
            <dt className="text-muted-foreground">Score</dt>
            <dd className="text-right font-mono">{flag.score} / 100</dd>
            <dt className="text-muted-foreground">Detector</dt>
            <dd className="text-right font-mono">{flag.detector}</dd>
            <dt className="text-muted-foreground">Detected</dt>
            <dd className="text-right">
              <DateValue value={flag.detectedAt} />
            </dd>
            <dt className="text-muted-foreground">Trading accounts</dt>
            <dd className="text-right">{flag.tradingAccountIds.length}</dd>
          </dl>
          <div className="space-y-1 text-sm">
            <p className="font-medium">Traders involved</p>
            {[flag.subjectUserId, ...flag.relatedUserIds].map((userId) => (
              <Link
                key={userId}
                to={`/traders/${userId}`}
                className="admin-break block font-mono text-xs underline-offset-4 hover:underline"
              >
                {userId}
              </Link>
            ))}
            {flag.payoutId !== null && (
              <Link to="/payouts" className="block text-xs underline-offset-4 hover:underline">
                Payout {flag.payoutId}
              </Link>
            )}
          </div>
          <div className="space-y-1">
            <p className="text-sm font-medium">Evidence</p>
            <p className="text-xs text-muted-foreground">
              Ids, signal types and truncated hashes only. Digest {flag.evidenceSha256.slice(0, 16)}
              …
            </p>
            <pre
              tabIndex={0}
              aria-label="Flag evidence"
              className="admin-break max-h-80 overflow-auto rounded-md border border-border bg-background-secondary p-3 text-xs"
            >
              {evidenceText(flag)}
            </pre>
          </div>
          {flag.status === "OPEN" ? (
            <>
              {error !== null && (
                <Notice title="Review not recorded" variant="destructive">
                  {error}
                </Notice>
              )}
              <ReviewForm
                key={`${flag.id}:${flag.version}`}
                flag={flag}
                pending={pending}
                onReview={review}
              />
            </>
          ) : (
            <div className="space-y-1 rounded-md border border-border p-4 text-sm">
              <p className="font-medium">
                {flag.status === "CLEARED" ? "Cleared" : "Violation confirmed"} by admin{" "}
                <span className="font-mono text-xs">{flag.reviewedByAdminId ?? "unknown"}</span>
              </p>
              <p className="text-xs text-muted-foreground">
                <DateValue value={flag.reviewedAt} />
              </p>
              <p className="admin-break">{flag.reviewReason}</p>
            </div>
          )}
        </div>
      )}
    </ResourcePanel>
  );
}

/** F-01/F-02: every fraud and reconciliation flag with its evidence, and the final review. */
export function RiskFlagsRoute() {
  const [params] = useSearchParams();
  const [status, setStatus] = useState<RiskFlagStatus>(statusFrom(params.get("status")));
  const [flagType, setFlagType] = useState<RiskFlagType | "">("");
  const [holdsOnly, setHoldsOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(params.get("flag"));
  const [notice, setNotice] = useState<string | null>(null);
  const [extra, setExtra] = useState<{ items: RiskFlag[]; next: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);

  const filters = useMemo(
    () => ({
      status,
      flagType: flagType === "" ? undefined : flagType,
      holdsPayouts: holdsOnly ? true : undefined,
    }),
    [status, flagType, holdsOnly],
  );
  const load = useCallback((signal: AbortSignal) => riskFlagList(filters, null, signal), [filters]);
  const resource = useResource(load);
  useEffect(() => {
    setExtra(null);
    setMoreError(null);
  }, [resource.data]);

  const items = [...(resource.data?.items ?? []), ...(extra?.items ?? [])];
  const cursor = extra === null ? (resource.data?.nextCursor ?? null) : extra.next;

  async function loadMore() {
    if (cursor === null || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await riskFlagList(filters, cursor);
      setExtra({ items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
    } catch (failure) {
      setMoreError(errorMessage(failure));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Fraud and compliance</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Risk flags</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Linked identities, linked funded capital over the limit, hedging and copy trading, and
          paid payouts that do not match the chain. A flag that holds payouts blocks approval,
          processing and payment until it is cleared here.
        </p>
      </div>
      {notice !== null && <Notice title="Risk flag review">{notice}</Notice>}
      <div className="flex flex-wrap items-end gap-4">
        <label className="space-y-1 text-sm">
          Status
          <select
            className="admin-select"
            value={status}
            onChange={(event) => setStatus(statusFrom(event.target.value))}
          >
            {STATUSES.map((value) => (
              <option key={value} value={value}>
                {value.charAt(0) + value.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          Type
          <select
            className="admin-select"
            value={flagType}
            onChange={(event) => setFlagType(event.target.value as RiskFlagType | "")}
          >
            <option value="">All types</option>
            {RISK_FLAG_TYPES.map((value) => (
              <option key={value} value={value}>
                {RISK_FLAG_TYPE_LABELS[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={holdsOnly}
            onChange={(event) => setHoldsOnly(event.target.checked)}
          />
          Payout-holding flags only
        </label>
      </div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_28rem]">
        <Card>
          <CardHeader>
            <CardTitle>Flags</CardTitle>
            <CardDescription>
              Newest first. {items.length} shown{cursor === null ? "" : ", more available"}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <ResourcePanel
              loading={resource.loading}
              error={resource.error}
              onRetry={resource.reload}
            >
              {items.map((flag) => (
                <button
                  type="button"
                  key={flag.id}
                  className={`w-full rounded-md border p-4 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${selectedId === flag.id ? "border-ring bg-accent" : "border-border"}`}
                  onClick={() => {
                    setSelectedId(flag.id);
                    setNotice(null);
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <strong>{RISK_FLAG_TYPE_LABELS[flag.flagType]}</strong>
                    <span className="flex flex-wrap gap-2">
                      <FlagStatusBadge status={flag.status} />
                      <FlagHoldBadge flag={flag} />
                    </span>
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Score {flag.score} · <DateValue value={flag.detectedAt} /> ·{" "}
                    {flag.relatedUserIds.length + 1} trader
                    {flag.relatedUserIds.length === 0 ? "" : "s"}
                  </p>
                </button>
              ))}
              {items.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No {status.toLowerCase()} risk flags match these filters.
                </p>
              )}
              {moreError !== null && (
                <Notice title="Could not load more" variant="destructive">
                  {moreError}
                </Notice>
              )}
              {cursor !== null && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore ? "Loading…" : "Load more"}
                </Button>
              )}
            </ResourcePanel>
          </CardContent>
        </Card>
        <Card className="h-fit border-border-strong">
          <CardHeader>
            <CardTitle>{selectedId === null ? "Select a flag" : "Flag detail"}</CardTitle>
            <CardDescription>
              {selectedId === null
                ? "Choose a flag to read its evidence and review it."
                : "Evidence is immutable; only the review outcome can be added."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {selectedId !== null && (
              <FlagDetail
                key={selectedId}
                flagId={selectedId}
                onReviewed={(message) => {
                  setNotice(message);
                  resource.reload();
                }}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
