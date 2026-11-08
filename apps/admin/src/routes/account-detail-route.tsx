import { useCallback, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { BoundaryReleaseCard } from "../components/boundary-release-card";
import { DateValue, FactGrid, Notice, ReasonDialog, ResourcePanel, Status } from "../components/ui";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { useResource } from "../hooks/use-resource";
import { getAdminAccountLifecycle } from "../lib/phase-history-api";
import {
  adminAccountDetail,
  changeAccountStatus,
  previewAccountDeletion,
  type AccountDeletionPreview,
  type AccountDetail,
} from "../lib/account-operations-api";

function RecordCard({
  title,
  description,
  empty,
  children,
}: {
  title: string;
  description: string;
  empty: boolean;
  children: ReactNode;
}) {
  return (
    <Card className="min-w-0">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {empty ? <p className="text-sm text-muted-foreground">No records.</p> : children}
      </CardContent>
    </Card>
  );
}

function PositionsTable({ positions }: { positions: AccountDetail["positions"] }) {
  return (
    <RecordCard
      title="Positions"
      description="Up to 50 persisted positions, newest first."
      empty={positions.length === 0}
    >
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Position</th>
              <th scope="col">Market</th>
              <th scope="col">Volume</th>
              <th scope="col">Entry</th>
              <th scope="col">State</th>
              <th scope="col">Opened / closed</th>
            </tr>
          </thead>
          <tbody>
            {positions.map((position) => (
              <tr key={position.id}>
                <td className="admin-break font-mono text-xs">{position.id}</td>
                <td className="font-mono text-xs">
                  {position.symbol} · {position.side}
                </td>
                <td className="font-mono text-xs tabular-nums">
                  {position.openVolume} / {position.initialVolume}
                </td>
                <td className="font-mono text-xs tabular-nums">{position.entryPrice}</td>
                <td>
                  <Status value={position.status} />
                </td>
                <td className="whitespace-nowrap text-xs">
                  <DateValue value={position.openedAt} />
                  {position.closedAt ? (
                    <>
                      <br />
                      <DateValue value={position.closedAt} />
                    </>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </RecordCard>
  );
}

function OrdersTable({ orders }: { orders: AccountDetail["orders"] }) {
  return (
    <RecordCard
      title="Orders"
      description="Up to 50 persisted orders, newest first."
      empty={orders.length === 0}
    >
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Order</th>
              <th scope="col">Type</th>
              <th scope="col">Market</th>
              <th scope="col">Volume / requested price</th>
              <th scope="col">State</th>
              <th scope="col">Created</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.id}>
                <td className="admin-break font-mono text-xs">{order.id}</td>
                <td className="text-xs">{order.type}</td>
                <td className="font-mono text-xs">
                  {order.symbol} · {order.side}
                </td>
                <td className="font-mono text-xs tabular-nums">
                  {order.requestedVolume} / {order.requestedPrice ?? "Market"}
                </td>
                <td>
                  <Status value={order.status} />
                </td>
                <td className="whitespace-nowrap text-xs">
                  <DateValue value={order.createdAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </RecordCard>
  );
}

function ExecutionsTable({ executions }: { executions: AccountDetail["executions"] }) {
  return (
    <RecordCard
      title="Executions"
      description="Up to 50 durable executions. Provider secrets and raw evidence are omitted."
      empty={executions.length === 0}
    >
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Execution</th>
              <th scope="col">Type / market</th>
              <th scope="col">Volume / price</th>
              <th scope="col">Commission / swap</th>
              <th scope="col">Gross / net realized P&amp;L</th>
              <th scope="col">Executed</th>
            </tr>
          </thead>
          <tbody>
            {executions.map((execution) => (
              <tr key={execution.id}>
                <td className="admin-break font-mono text-xs">{execution.id}</td>
                <td className="font-mono text-xs">
                  {execution.type}
                  <br />
                  {execution.symbol} · {execution.side}
                </td>
                <td className="font-mono text-xs tabular-nums">
                  {execution.volume} / {execution.price}
                </td>
                <td className="font-mono text-xs tabular-nums">
                  {execution.commission} / {execution.swap}
                </td>
                <td className="font-mono text-xs tabular-nums">
                  {execution.grossRealizedPnl ?? "—"} / {execution.netRealizedPnl ?? "—"}
                </td>
                <td className="whitespace-nowrap text-xs">
                  <DateValue value={execution.executedAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </RecordCard>
  );
}

function DeletionPreviewPanel({ preview }: { preview: AccountDeletionPreview }) {
  return (
    <Card aria-live="polite">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Deletion safety preview</CardTitle>
            <CardDescription>
              Version {preview.entity.version} · assessed <DateValue value={preview.asOf} />
            </CardDescription>
          </div>
          <Status value={preview.recommendedAction} />
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <Notice title="Preview only">
          This result does not authorize or execute deletion. No hard-delete, archive, or
          deactivation command is exposed until an authoritative Engine-aware operation exists.
        </Notice>
        <FactGrid
          facts={[
            { label: "Hard-delete candidate", value: preview.hardDeleteAllowed ? "Yes" : "No" },
            { label: "Open trading state", value: preview.openTradingState ? "Present" : "None" },
            { label: "Trading history", value: preview.tradingHistory ? "Present" : "None" },
            { label: "Financial history", value: preview.financialHistory ? "Present" : "None" },
            { label: "Audit history", value: preview.auditHistory ? "Present" : "None" },
            {
              label: "Required typed confirmation",
              value: (
                <span className="font-mono">{preview.executionRequirements.typedConfirmation}</span>
              ),
            },
          ]}
        />
        <div>
          <h3 className="text-sm font-semibold">Blocking dependencies</h3>
          {preview.blockingDependencies.length ? (
            <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
              {preview.blockingDependencies.map((dependency) => (
                <li
                  key={dependency.key}
                  className="flex flex-wrap justify-between gap-3 p-3 text-sm"
                >
                  <span>
                    <span className="font-medium">{dependency.label}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {dependency.category.replaceAll("_", " ")}
                    </span>
                  </span>
                  <span className="font-mono tabular-nums">{dependency.count}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              No blocking dependency rows were found at preview time.
            </p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export function AccountDetailRoute() {
  const { id = "" } = useParams();
  const resource = useResource(
    useCallback((signal: AbortSignal) => adminAccountDetail(id, signal), [id]),
  );
  const lifecycle = useDetailedResource(
    useCallback((signal: AbortSignal) => getAdminAccountLifecycle(id, signal), [id]),
  );
  const [releaseNotice, setReleaseNotice] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null);
  const previewButton = useRef<HTMLButtonElement | null>(null);

  async function assessDeletion(reason: string): Promise<boolean> {
    setPreview(await previewAccountDeletion(id, reason));
    return true;
  }

  const [statusAction, setStatusAction] = useState<"lock" | "unlock" | null>(null);
  const statusButton = useRef<HTMLButtonElement | null>(null);
  const command = useRef<{ reason: string; key: string } | null>(null);
  async function changeStatus(reason: string): Promise<boolean> {
    if (!statusAction) return false;
    if (!command.current || command.current.reason !== reason)
      command.current = { reason, key: crypto.randomUUID() };
    await changeAccountStatus(id, statusAction, reason, command.current.key);
    resource.reload();
    return true;
  }
  const detail = resource.data;
  return (
    <>
      <div className="space-y-3">
        <Link
          to="/accounts"
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Account register
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground-secondary">Trading account</p>
            <h1 className="admin-break mt-1 font-mono text-2xl font-semibold tracking-tight sm:text-3xl">
              {detail?.account.publicAccountId ?? "Account detail"}
            </h1>
            <p className="admin-break mt-2 font-mono text-xs text-muted-foreground">{id}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {detail ? <Status value={detail.account.status} /> : null}
            {detail &&
            (detail.account.status === "ACTIVE" ||
              (detail.account.status === "LOCKED" &&
                detail.account.lockReason?.startsWith("ADMIN_LOCK:"))) ? (
              <Button
                ref={statusButton}
                variant="outline"
                onClick={() => {
                  command.current = null;
                  setStatusAction(detail.account.status === "ACTIVE" ? "lock" : "unlock");
                }}
              >
                {detail.account.status === "ACTIVE" ? "Lock account" : "Unlock account"}
              </Button>
            ) : null}
            <Button
              ref={previewButton}
              type="button"
              variant="outline"
              disabled={!detail}
              onClick={() => setPreviewOpen(true)}
            >
              Assess deletion safety
            </Button>
          </div>
        </div>
      </div>

      <Notice title="Account access">
        An Admin lock blocks new orders. Open positions and pending orders remain recorded. Unlock
        requires an eligible Admin lock and an audited reason.
      </Notice>

      {releaseNotice && (
        <Notice title="Boundary-day release" variant="success">
          {releaseNotice}
        </Notice>
      )}

      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {detail ? (
          <div className="space-y-6">
            <section aria-labelledby="account-record-heading" className="space-y-3">
              <h2 id="account-record-heading" className="text-lg font-semibold">
                Account record
              </h2>
              <FactGrid
                facts={[
                  { label: "Purpose", value: detail.account.purpose },
                  { label: "Status", value: <Status value={detail.account.status} /> },
                  {
                    label: "Owner",
                    value: (
                      <Link
                        to={`/traders/${detail.account.owner.id}`}
                        className="underline-offset-4 hover:underline"
                      >
                        {detail.account.owner.email}
                      </Link>
                    ),
                  },
                  {
                    label: "Owner ID",
                    value: <span className="font-mono">{detail.account.owner.id}</span>,
                  },
                  { label: "Lock reason", value: detail.account.lockReason },
                  {
                    label: "Rule snapshot version",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.ruleSnapshotVersion}
                      </span>
                    ),
                  },
                  {
                    label: "Account version",
                    value: <span className="font-mono tabular-nums">{detail.account.version}</span>,
                  },
                  { label: "Created", value: <DateValue value={detail.account.createdAt} /> },
                  { label: "Updated", value: <DateValue value={detail.account.updatedAt} /> },
                  { label: "Activated", value: <DateValue value={detail.account.activatedAt} /> },
                  { label: "Closed", value: <DateValue value={detail.account.closedAt} /> },
                  { label: "Country", value: detail.account.owner.countryCode },
                ]}
              />
            </section>

            <Card className="min-w-0">
              <CardHeader>
                <CardTitle>Purchased rules</CardTitle>
                <CardDescription>Captured product terms for this account.</CardDescription>
              </CardHeader>
              <CardContent>
                <FactGrid
                  facts={[
                    {
                      label: "Account size",
                      value: detail.purchasedRules?.accountSize ?? detail.account.startingBalance,
                    },
                    { label: "Product", value: detail.purchasedRules?.product },
                    { label: "Product version", value: detail.purchasedRules?.productVersion },
                    { label: "Rule version", value: detail.purchasedRules?.ruleVersion },
                    {
                      label: "Profit target",
                      value:
                        detail.purchasedRules?.profitTarget == null
                          ? detail.account.purpose === "FUNDED"
                            ? "Not applicable"
                            : null
                          : `${detail.purchasedRules.profitTarget}%`,
                    },
                    {
                      label: "Daily DD",
                      value:
                        detail.purchasedRules?.dailyDrawdown == null
                          ? null
                          : `${detail.purchasedRules.dailyDrawdown}%`,
                    },
                    {
                      label: "Max DD",
                      value:
                        detail.purchasedRules?.maxDrawdown == null
                          ? null
                          : `${detail.purchasedRules.maxDrawdown}%`,
                    },
                    {
                      label: "Consistency",
                      value:
                        detail.purchasedRules?.consistency == null
                          ? detail.account.purpose === "FUNDED"
                            ? "Not applicable"
                            : null
                          : `${detail.purchasedRules.consistency}%`,
                    },
                  ]}
                />
              </CardContent>
            </Card>
            <section aria-labelledby="durable-snapshot-heading" className="space-y-3">
              <div>
                <h2 id="durable-snapshot-heading" className="text-lg font-semibold">
                  Durable snapshot
                </h2>
                <p className="text-sm text-muted-foreground">
                  Persisted values as of <DateValue value={detail.account.updatedAt} />; not a
                  synthetic live quote.
                </p>
              </div>
              <FactGrid
                facts={[
                  {
                    label: "Starting balance",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.currency} {detail.account.startingBalance}
                      </span>
                    ),
                  },
                  {
                    label: "Balance",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.currency} {detail.account.balance}
                      </span>
                    ),
                  },
                  {
                    label: "Equity",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.currency} {detail.account.equitySnapshot}
                      </span>
                    ),
                  },
                  {
                    label: "Floating P&L",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.currency} {detail.account.floatingPnlSnapshot}
                      </span>
                    ),
                  },
                  {
                    label: "Realized P&L",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.currency} {detail.account.realizedPnlSnapshot}
                      </span>
                    ),
                  },
                  {
                    label: "Used margin",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.account.currency} {detail.account.usedMarginSnapshot}
                      </span>
                    ),
                  },
                ]}
              />
            </section>

            <section aria-labelledby="risk-state-heading" className="space-y-3">
              <h2 id="risk-state-heading" className="text-lg font-semibold">
                Persisted risk state
              </h2>
              <FactGrid
                facts={[
                  { label: "Broker trading day", value: detail.risk.daily?.brokerTradingDay },
                  {
                    label: "Daily floor",
                    value: detail.risk.daily ? (
                      <span className="font-mono tabular-nums">{detail.risk.daily.dailyFloor}</span>
                    ) : null,
                  },
                  {
                    label: "Daily reference",
                    value: detail.risk.daily ? (
                      <span className="font-mono tabular-nums">
                        {detail.risk.daily.dailyReference}
                      </span>
                    ) : null,
                  },
                  {
                    label: "Daily state captured",
                    value: <DateValue value={detail.risk.daily?.capturedAt ?? null} />,
                  },
                  { label: "Drawdown model", value: detail.risk.drawdown?.type },
                  {
                    label: "Overall floor",
                    value: detail.risk.drawdown ? (
                      <span className="font-mono tabular-nums">
                        {detail.risk.drawdown.currentFloor}
                      </span>
                    ) : null,
                  },
                  {
                    label: "Drawdown rule",
                    value: detail.risk.drawdown ? (
                      <span className="font-mono tabular-nums">
                        {detail.risk.drawdown.rulePercent}%
                      </span>
                    ) : null,
                  },
                  {
                    label: "Drawdown updated",
                    value: <DateValue value={detail.risk.drawdown?.updatedAt ?? null} />,
                  },
                  {
                    label: "Risk breaches",
                    value: (
                      <span className="font-mono tabular-nums">{detail.counts.risk_breaches}</span>
                    ),
                  },
                  {
                    label: "Risk warnings",
                    value: (
                      <span className="font-mono tabular-nums">{detail.counts.risk_warnings}</span>
                    ),
                  },
                  {
                    label: "News events",
                    value: (
                      <span className="font-mono tabular-nums">{detail.counts.news_events}</span>
                    ),
                  },
                  {
                    label: "Daily risk states",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.counts.daily_risk_states}
                      </span>
                    ),
                  },
                ]}
              />
            </section>

            <section aria-labelledby="lifecycle-heading" className="space-y-3">
              <h2 id="lifecycle-heading" className="text-lg font-semibold">
                Lifecycle links
              </h2>
              <FactGrid
                facts={[
                  {
                    label: "Challenge",
                    value: detail.relations.challenge
                      ? `${detail.relations.challenge.challengeStatus} · phase ${detail.relations.challenge.phaseNumber} · attempt ${detail.relations.challenge.attemptNumber}`
                      : null,
                  },
                  {
                    label: "Challenge ID",
                    value: detail.relations.challenge ? (
                      <span className="font-mono">{detail.relations.challenge.challengeId}</span>
                    ) : null,
                  },
                  {
                    label: "Funded",
                    value: detail.relations.funded
                      ? `${detail.relations.funded.publicFundedAccountId} · ${detail.relations.funded.fundedStatus}`
                      : null,
                  },
                  { label: "Funded mode", value: detail.relations.funded?.mode },
                  {
                    label: "Competition entries",
                    value: (
                      <span className="font-mono tabular-nums">
                        {detail.relations.competitions.length}
                      </span>
                    ),
                  },
                  {
                    label: "Account events",
                    value: (
                      <span className="font-mono tabular-nums">{detail.counts.account_events}</span>
                    ),
                  },
                ]}
              />
            </section>

            <section aria-labelledby="evidence-heading" className="space-y-3">
              <h2 id="evidence-heading" className="text-lg font-semibold">
                Evaluation evidence (review only)
              </h2>
              <p className="text-sm text-muted-foreground">
                Read-only navigation to the exact lineage of this account. Decisions and
                qualification resolution are made on the attempt&apos;s review, never from here, and
                nothing here unlocks a terminal account.
              </p>
              <ul className="space-y-1 text-sm">
                {detail.relations.challenge ? (
                  <li>
                    <Link
                      className="underline-offset-4 hover:underline"
                      to={`/traders/${detail.account.owner.id}/evaluations/${detail.relations.challenge.challengeId}`}
                    >
                      Evaluation journey (phase {detail.relations.challenge.phaseNumber}, attempt{" "}
                      {detail.relations.challenge.attemptNumber})
                    </Link>
                  </li>
                ) : (
                  <li className="text-muted-foreground">This account has no evaluation lineage.</li>
                )}
                <li>
                  <Link
                    className="underline-offset-4 hover:underline"
                    to={`/traders/${detail.account.owner.id}/trades?accountId=${detail.account.id}`}
                  >
                    Trade history of this account
                  </Link>
                </li>
                <li>
                  <Link
                    className="underline-offset-4 hover:underline"
                    to="/operations/break-glass/balance"
                  >
                    Reviewed balance adjustment (governance approval required; no principal or clock
                    change)
                  </Link>
                </li>
              </ul>
            </section>

            <BoundaryReleaseCard
              accountId={id}
              lifecycle={lifecycle.data}
              lifecycleError={lifecycle.loading ? null : lifecycle.error}
              onReleased={(released) => {
                setReleaseNotice(
                  `Boundary day ${released.brokerTradingDay} released (release ${released.releaseId}, audit ${released.auditEventId}). Account record refreshed.`,
                );
                resource.reload();
                lifecycle.refresh();
              }}
            />

            <div className="grid gap-6 xl:grid-cols-2">
              <PositionsTable positions={detail.positions} />
              <OrdersTable orders={detail.orders} />
            </div>
            <ExecutionsTable executions={detail.executions} />

            <div className="grid gap-6 xl:grid-cols-2">
              <RecordCard
                title="Account events"
                description="Payloads are omitted from this read surface."
                empty={detail.events.length === 0}
              >
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {detail.events.map((event) => (
                    <li key={event.id} className="flex flex-wrap justify-between gap-3 p-3 text-sm">
                      <span>
                        <span className="font-medium">{event.type.replaceAll("_", " ")}</span>
                        <span className="ml-2 font-mono text-xs text-muted-foreground">
                          #{event.sequence}
                        </span>
                      </span>
                      <DateValue value={event.occurredAt} />
                    </li>
                  ))}
                </ul>
              </RecordCard>
              <RecordCard
                title="Admin audit"
                description="Immutable Admin events targeting this account."
                empty={detail.audit.length === 0}
              >
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {detail.audit.map((event) => (
                    <li key={event.id} className="space-y-1 p-3 text-sm">
                      <div className="flex flex-wrap justify-between gap-3">
                        <span className="font-medium">{event.eventType.replaceAll("_", " ")}</span>
                        <DateValue value={event.createdAt} />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {event.actor.name ?? event.actor.email ?? event.actor.id ?? "Unknown actor"}
                        {event.reason ? ` · ${event.reason}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </RecordCard>
            </div>

            {preview ? <DeletionPreviewPanel preview={preview} /> : null}
          </div>
        ) : null}
      </ResourcePanel>

      <ReasonDialog
        open={statusAction !== null}
        onOpenChange={(open) => {
          if (!open) setStatusAction(null);
        }}
        title={statusAction === "unlock" ? "Unlock account" : "Lock account"}
        description={
          statusAction === "unlock"
            ? "Restore new-order access for this eligible Admin lock. Record your reason."
            : "Block new orders for this account. Open positions remain intact. Record your reason."
        }
        actionLabel={statusAction === "unlock" ? "Confirm unlock" : "Confirm lock"}
        onConfirm={changeStatus}
        minReasonLength={3}
        returnFocusRef={statusButton}
      />
      <ReasonDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title="Assess account deletion safety"
        description="This audited request reads server-authoritative dependencies. It cannot delete, archive, deactivate, or mutate Engine state."
        actionLabel="Run safety preview"
        onConfirm={assessDeletion}
        returnFocusRef={previewButton}
      />
    </>
  );
}
