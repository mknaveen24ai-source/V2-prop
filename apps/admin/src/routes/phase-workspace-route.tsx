import { useCallback, useMemo } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  ADMIN_WORKSPACE_SECTIONS,
  type AdminPhaseWorkspace,
  type AdminTradeItem,
  type AdminWorkspaceSection,
} from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { FailureNotice, QualificationResolveCard } from "../components/phase-history-ui";
import { TradeHistoryView } from "../components/trade-history-view";
import { DateValue, FactGrid, Notice, Status } from "../components/ui";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { getPhaseWorkspace, listTradeHistory } from "../lib/phase-history-api";

const TAB_LABEL: Record<AdminWorkspaceSection, string> = {
  SUMMARY: "Summary",
  TRADES: "Trades",
  ORDERS: "Orders",
  FILLS: "Fills",
  RISK: "Risk",
  QUALIFICATION: "Qualification",
  REVIEW: "Review",
  AUDIT: "Audit",
};

const CONSEQUENCE: Record<NonNullable<AdminPhaseWorkspace["approvalConsequence"]>, string> = {
  ADVANCE_TO_NEXT_PHASE:
    "Approving this phase advances the evaluation to the next phase with a new account. It cannot approve any later phase.",
  FINAL_APPROVAL_REQUIRES_PAID_FUNDED_ACTIVATION:
    "Final approval passes the evaluation only. A Funded account is created by a separate paid Funded activation; approval never grants it.",
  NONE: "No approval consequence applies to this attempt.",
};

function SectionGate({
  workspace,
  section,
  children,
}: {
  workspace: AdminPhaseWorkspace;
  section: AdminWorkspaceSection;
  children: React.ReactNode;
}) {
  // An absent section is forbidden to the client (contract); navigation never broadens access.
  const access = workspace.sectionAccess[section] ?? "FORBIDDEN";
  if (access === "FORBIDDEN")
    return (
      <Notice title="Not permitted" variant="destructive">
        Your permissions do not include the {TAB_LABEL[section]} section of this attempt.
      </Notice>
    );
  if (access === "UNAVAILABLE")
    return (
      <Notice title="Unavailable">
        The {TAB_LABEL[section]} section has no evidence for this attempt. Nothing is inferred.
      </Notice>
    );
  return <>{children}</>;
}

/** Orders and fills views derive from the same exact trade/execution lineage as the Trades tab. */
function ExecutionLists({
  accountId,
  attemptId,
  mode,
}: {
  accountId: string;
  attemptId: string;
  mode: "ORDERS" | "FILLS";
}) {
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) =>
        listTradeHistory({ kind: "ACCOUNT", id: accountId }, { attemptId }, null, 100, signal),
      [accountId, attemptId],
    ),
  );
  if (resource.loading)
    return (
      <div role="status" aria-label="Loading data">
        <Skeleton className="h-16 w-full" />
      </div>
    );
  if (resource.error !== null || resource.data === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  const trades: readonly AdminTradeItem[] = resource.data.trades;
  const fills = trades.flatMap((trade) =>
    trade.executions.map((execution) => ({ trade, execution })),
  );
  if (fills.length === 0)
    return (
      <p className="text-sm text-muted-foreground">
        No {mode === "ORDERS" ? "orders" : "fills"} recorded for this attempt.
      </p>
    );
  if (mode === "ORDERS") {
    const orders = new Map<string, number>();
    for (const { execution } of fills)
      if (execution.orderId)
        orders.set(execution.orderId, (orders.get(execution.orderId) ?? 0) + 1);
    return (
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Orders that produced a recorded execution on this attempt. Pending and rejected orders are
          in the{" "}
          <Link className="underline" to={`/accounts/${accountId}`}>
            account record
          </Link>
          .
        </p>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {[...orders].map(([orderId, count]) => (
            <li
              key={orderId}
              className="admin-break flex justify-between gap-3 p-3 font-mono text-xs"
            >
              <span>{orderId}</span>
              <span>
                {count} fill{count === 1 ? "" : "s"}
              </span>
            </li>
          ))}
          {orders.size === 0 && (
            <li className="p-3 text-sm text-muted-foreground">No execution carries an order ID.</li>
          )}
        </ul>
        {resource.data.pagination.hasMore && (
          <p className="text-xs text-muted-foreground">
            Showing the newest 100 trades; open Trades for older records.
          </p>
        )}
      </div>
    );
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr>
            <th scope="col">Execution</th>
            <th scope="col">Type</th>
            <th scope="col">Volume / price</th>
            <th scope="col">Commission / swap</th>
            <th scope="col">Gross / net</th>
            <th scope="col">Executed</th>
          </tr>
        </thead>
        <tbody>
          {fills.map(({ trade, execution }) => (
            <tr key={execution.id}>
              <td className="admin-break font-mono text-xs">{execution.id}</td>
              <td className="font-mono text-xs">
                {trade.symbol} · {execution.executionType} {execution.side}
                {execution.closeReason ? ` · ${execution.closeReason}` : ""}
              </td>
              <td className="font-mono text-xs tabular-nums">
                {execution.volume} @ {execution.executionPrice}
              </td>
              <td className="font-mono text-xs tabular-nums">
                {execution.commission} / {execution.swap}
              </td>
              <td className="font-mono text-xs tabular-nums">
                {execution.grossRealizedPnl ?? "Unknown"} / {execution.netRealizedPnl ?? "Unknown"}
              </td>
              <td className="text-xs">
                <DateValue value={execution.executedAt} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Phase and attempt workspace (design 4.2/7). The header always names trader, challenge, phase,
 * attempt and account; tabs replace duplicate phase sidebars and the selected tab is in the URL.
 */
export function PhaseWorkspaceRoute() {
  const { traderId = "", challengeId = "", phaseNumber = "", attemptId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const phase = Number(phaseNumber);
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) =>
        Number.isInteger(phase) && phase >= 1 && phase <= 4
          ? getPhaseWorkspace(traderId, challengeId, phase, attemptId, signal)
          : Promise.reject(new Error("The phase number in this address is invalid.")),
      [traderId, challengeId, phase, attemptId],
    ),
  );
  const workspace = resource.data;
  const requested = params.get("tab");
  const tab: AdminWorkspaceSection = (ADMIN_WORKSPACE_SECTIONS as readonly string[]).includes(
    requested ?? "",
  )
    ? (requested as AdminWorkspaceSection)
    : "SUMMARY";
  const accountId = workspace?.header.tradingAccountId ?? null;
  const fixed = useMemo(() => ({ attemptId }), [attemptId]);
  const hidden = useMemo(() => ["plan", "phaseNumber", "attemptId", "accountId"] as const, []);
  const scope = useMemo(() => ({ kind: "ACCOUNT" as const, id: accountId ?? "" }), [accountId]);
  const header = workspace?.header;
  return (
    <>
      <div className="space-y-3">
        <Link
          to={`/traders/${traderId}/evaluations/${challengeId}`}
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Evaluation journey
        </Link>
        <p className="text-sm font-medium text-foreground-secondary">Phase workspace</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          {header
            ? `Phase ${header.phaseNumber} · attempt ${header.attemptNumber}`
            : "Phase workspace"}
        </h1>
        <dl className="admin-break grid gap-1 font-mono text-xs text-muted-foreground sm:grid-cols-2">
          <div>Trader {traderId}</div>
          <div>Challenge {challengeId}</div>
          <div>Attempt {attemptId}</div>
          <div>Account {header?.publicAccountId ?? header?.tradingAccountId ?? "none"}</div>
        </dl>
      </div>
      {resource.loading ? (
        <div role="status" aria-label="Loading data" className="space-y-3">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : resource.error !== null || workspace === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Status value={workspace.attemptStatus} />
            {workspace.historical && <Status value="HISTORICAL" />}
            <span className="text-xs text-muted-foreground">
              Attempt version {workspace.attemptVersion} · as of{" "}
              <DateValue value={workspace.asOf} />
            </span>
          </div>
          <div role="tablist" aria-label="Workspace sections" className="flex flex-wrap gap-2">
            {ADMIN_WORKSPACE_SECTIONS.map((section) => (
              <Button
                key={section}
                role="tab"
                id={`tab-${section}`}
                aria-selected={tab === section}
                aria-controls="workspace-panel"
                variant={tab === section ? "default" : "outline"}
                onClick={() => {
                  const next = new URLSearchParams(params);
                  next.set("tab", section);
                  next.delete("cursor");
                  setParams(next);
                }}
              >
                {TAB_LABEL[section]}
              </Button>
            ))}
          </div>
          <div
            role="tabpanel"
            id="workspace-panel"
            aria-labelledby={`tab-${tab}`}
            className="space-y-4"
          >
            {tab === "SUMMARY" && (
              <SectionGate workspace={workspace} section="SUMMARY">
                <FactGrid
                  facts={[
                    { label: "Plan", value: workspace.header.plan.replace("_", "-") },
                    { label: "Account size", value: workspace.header.accountSize },
                    { label: "Account model", value: workspace.adoption.model },
                    { label: "Rule snapshot", value: workspace.adoption.ruleSnapshotVersion },
                    { label: "Balance", value: workspace.summary?.balance },
                    { label: "Equity", value: workspace.summary?.equity },
                    { label: "Realized P&L", value: workspace.summary?.realizedPnl },
                    { label: "Open positions", value: workspace.summary?.openPositions },
                    { label: "Account status", value: workspace.summary?.status },
                  ]}
                />
                {Object.keys(workspace.ruleSnapshot).length > 0 && (
                  <Card>
                    <CardHeader>
                      <CardTitle>Immutable rule snapshot</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <FactGrid
                        facts={Object.entries(workspace.ruleSnapshot).map(([label, value]) => ({
                          label,
                          value: value === null ? "Not set" : String(value),
                        }))}
                      />
                    </CardContent>
                  </Card>
                )}
              </SectionGate>
            )}
            {tab === "TRADES" && (
              <SectionGate workspace={workspace} section="TRADES">
                {accountId === null ? (
                  <Notice title="No account">
                    This attempt has no trading account, so it has no trades.
                  </Notice>
                ) : (
                  <TradeHistoryView
                    scope={scope}
                    traderId={traderId}
                    fixedFilters={fixed}
                    hiddenFilters={hidden}
                  />
                )}
              </SectionGate>
            )}
            {(tab === "ORDERS" || tab === "FILLS") && (
              <SectionGate workspace={workspace} section={tab}>
                {accountId === null ? (
                  <Notice title="No account">This attempt has no trading account.</Notice>
                ) : (
                  <ExecutionLists accountId={accountId} attemptId={attemptId} mode={tab} />
                )}
              </SectionGate>
            )}
            {tab === "RISK" && (
              <SectionGate workspace={workspace} section="RISK">
                <FactGrid
                  facts={[
                    { label: "Daily floor", value: workspace.summary?.dailyFloor },
                    { label: "Overall floor", value: workspace.summary?.overallFloor },
                    {
                      label: "Risk captured",
                      value: <DateValue value={workspace.summary?.riskCapturedAt ?? null} />,
                    },
                    {
                      label: "Lifecycle",
                      value:
                        workspace.lifecycle === null
                          ? "Not read"
                          : workspace.lifecycle.lifecycle === null
                            ? workspace.lifecycle.model
                            : workspace.lifecycle.lifecycle.state.replaceAll("_", " "),
                    },
                    {
                      label: "Active holds",
                      value: workspace.lifecycle?.lifecycle
                        ? workspace.lifecycle.lifecycle.holds
                            .map((hold) => hold.reason)
                            .join(", ") || "None"
                        : null,
                    },
                  ]}
                />
                {accountId && (
                  <p className="text-sm">
                    <Link
                      className="underline-offset-4 hover:underline"
                      to={`/accounts/${accountId}`}
                    >
                      Open the account record for breaches, warnings and boundary-day release
                    </Link>
                  </p>
                )}
              </SectionGate>
            )}
            {tab === "QUALIFICATION" && (
              <SectionGate workspace={workspace} section="QUALIFICATION">
                {workspace.qualification === null ? (
                  <Notice title="No qualification">
                    No qualification record exists for this attempt.
                  </Notice>
                ) : (
                  <QualificationResolveCard
                    attemptId={attemptId}
                    qualification={workspace.qualification}
                    onResolved={resource.refresh}
                  />
                )}
              </SectionGate>
            )}
            {tab === "REVIEW" && (
              <SectionGate workspace={workspace} section="REVIEW">
                {workspace.review === null ? (
                  <Notice title="No review">
                    No completion review was requested for this attempt.
                  </Notice>
                ) : (
                  <Card>
                    <CardHeader>
                      <CardTitle>Review evidence</CardTitle>
                      <CardDescription>
                        Status {workspace.review.status.replaceAll("_", " ")} · attempt version{" "}
                        {workspace.review.attemptVersion}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {workspace.approvalConsequence && (
                        <Notice
                          title={`Consequence of approving phase ${workspace.header.phaseNumber}`}
                        >
                          {CONSEQUENCE[workspace.approvalConsequence]}
                        </Notice>
                      )}
                      <FactGrid
                        facts={Object.entries(workspace.review.eligibilitySnapshot).map(
                          ([label, value]) => ({
                            label,
                            value: value === null ? "Not captured" : String(value),
                          }),
                        )}
                      />
                      <p className="text-sm">
                        <Link
                          className="underline-offset-4 hover:underline"
                          to={`/challenge-reviews/${attemptId}`}
                        >
                          Open the versioned review decision
                        </Link>
                      </p>
                    </CardContent>
                  </Card>
                )}
              </SectionGate>
            )}
            {tab === "AUDIT" && (
              <SectionGate workspace={workspace} section="AUDIT">
                {workspace.review === null || workspace.review.history.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No review decisions are recorded for this attempt.
                  </p>
                ) : (
                  <ul className="divide-y divide-border rounded-lg border border-border">
                    {workspace.review.history.map((entry) => (
                      <li key={entry.reviewId} className="space-y-1 p-4 text-sm">
                        <Status value={entry.decision} />
                        <p className="admin-break">{entry.reason}</p>
                        <p className="admin-break font-mono text-xs text-muted-foreground">
                          Admin {entry.adminId} · <DateValue value={entry.createdAt} />
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-sm">
                  <Link className="underline-offset-4 hover:underline" to="/audit-log">
                    Open the Admin audit log
                  </Link>
                </p>
              </SectionGate>
            )}
          </div>
        </div>
      )}
    </>
  );
}
