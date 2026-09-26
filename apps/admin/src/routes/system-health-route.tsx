import { useCallback } from "react";
import { RefreshCw } from "lucide-react";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { DateValue, ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import {
  systemHealth,
  type SystemDependencyCheck,
  type SystemHealthStatus,
} from "../lib/system-health-api";

const variants = {
  HEALTHY: "success",
  DEGRADED: "warning",
  UNAVAILABLE: "danger",
  UNKNOWN: "outline",
} as const;

function HealthStatus({ value }: { value: SystemHealthStatus }) {
  return <Badge variant={variants[value]}>{value}</Badge>;
}

function DependencyLedger({ checks }: { checks: readonly SystemDependencyCheck[] }) {
  return (
    <div className="admin-table-wrap rounded-lg border border-border bg-card">
      <table className="admin-table" aria-label="System dependency health evidence">
        <thead>
          <tr>
            <th scope="col">Dependency</th>
            <th scope="col">State</th>
            <th scope="col">Observed</th>
            <th scope="col">Evidence</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((check) => (
            <tr key={check.id}>
              <td>
                <p className="text-sm font-semibold text-foreground">{check.label}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {check.critical ? "Critical path" : "Supporting signal"}
                </p>
              </td>
              <td>
                <HealthStatus value={check.status} />
                {check.phase && (
                  <p className="admin-break mt-2 font-mono text-xs text-foreground-secondary">
                    {check.phase}
                  </p>
                )}
              </td>
              <td className="text-sm">
                <DateValue value={check.observedAt} />
                <p className="mt-1 font-mono text-xs tabular-nums text-muted-foreground">
                  {check.latencyMilliseconds === null
                    ? "Latency not applicable"
                    : String(check.latencyMilliseconds) + " ms"}
                </p>
              </td>
              <td className="max-w-xl">
                <p className="text-sm text-foreground-secondary">{check.detail}</p>
                <p className="mt-1 text-xs text-muted-foreground">Source: {check.source}</p>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QueueMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 bg-card p-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="admin-break mt-2 font-mono text-xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

export function SystemHealthRoute() {
  const health = useResource(useCallback((signal: AbortSignal) => systemHealth(signal), []));
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Operations evidence</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">System health</h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground text-pretty">
            A point-in-time view of critical readiness and the durable event backlog. Unknown means
            the platform has no trusted observation source—not that a dependency is healthy.
          </p>
        </div>
        <Button variant="outline" onClick={health.reload} disabled={health.loading}>
          <RefreshCw aria-hidden="true" size={16} />
          {health.loading ? "Refreshing…" : "Refresh snapshot"}
        </Button>
      </div>

      <ResourcePanel loading={health.loading} error={health.error} onRetry={health.reload}>
        {health.data && (
          <div className="space-y-8" aria-live="polite">
            <section
              aria-labelledby="readiness-heading"
              className="rounded-lg border border-border bg-card p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Platform status
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-3">
                    <h2 id="readiness-heading" className="text-xl font-semibold tracking-tight">
                      Platform snapshot
                    </h2>
                    <HealthStatus value={health.data.overall.status} />
                  </div>
                  <p className="mt-3 max-w-4xl text-sm leading-6 text-foreground-secondary text-pretty">
                    {health.data.overall.basis}
                  </p>
                </div>
                <p className="text-right text-xs text-muted-foreground">
                  Generated in UTC
                  <span className="mt-1 block text-foreground-secondary">
                    <DateValue value={health.data.generatedAt} />
                  </span>
                </p>
              </div>
            </section>

            <section aria-labelledby="dependency-heading" className="space-y-3">
              <div>
                <h2 id="dependency-heading" className="text-lg font-semibold">
                  Dependency ledger
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Each state includes the direct source, observation time, and probe evidence.
                </p>
              </div>
              <DependencyLedger checks={health.data.dependencies} />
            </section>

            <section aria-labelledby="payment-health-heading" className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 id="payment-health-heading" className="text-lg font-semibold">
                    Plisio payment operations
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Durable provider observations, callback security, and reconciliation evidence.
                  </p>
                </div>
                <Badge
                  variant={health.data.paymentProvider.status === "OBSERVED" ? "info" : "danger"}
                >
                  {health.data.paymentProvider.status}
                </Badge>
              </div>
              {health.data.paymentProvider.status === "UNAVAILABLE" ? (
                <div className="rounded-lg border border-danger/40 bg-danger/10 p-4">
                  <p className="text-sm font-semibold text-danger">
                    Payment-provider evidence unavailable
                  </p>
                  <p className="mt-2 text-sm text-foreground-secondary">
                    {health.data.paymentProvider.detail}
                  </p>
                </div>
              ) : (
                <div className="overflow-hidden rounded-lg border border-border bg-card">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border p-4">
                    <div>
                      <p className="text-sm font-semibold">
                        Active provider: {health.data.paymentProvider.activeProvider}
                      </p>
                      <p className="mt-1 max-w-3xl text-sm text-foreground-secondary">
                        {health.data.paymentProvider.interpretation}
                      </p>
                    </div>
                    <HealthStatus value={health.data.paymentProvider.providerHealth} />
                  </div>
                  <dl className="grid gap-px bg-border sm:grid-cols-2 xl:grid-cols-4">
                    <QueueMetric
                      label="Active payments"
                      value={health.data.paymentProvider.activePaymentCount}
                    />
                    <QueueMetric
                      label="Reconciliation due"
                      value={health.data.paymentProvider.reconciliationBacklogCount}
                    />
                    <QueueMetric
                      label="Reconciliation failures · 24h"
                      value={health.data.paymentProvider.reconciliationFailures24Hours}
                    />
                    <QueueMetric
                      label="Invalid callbacks · 24h"
                      value={health.data.paymentProvider.callbackVerificationFailures24Hours}
                    />
                  </dl>
                  <dl className="grid gap-4 p-4 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">
                        Last successful provider observation
                      </dt>
                      <dd className="mt-1">
                        <DateValue
                          value={health.data.paymentProvider.lastSuccessfulProviderObservationAt}
                        />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">
                        Last invoice created
                      </dt>
                      <dd className="mt-1">
                        <DateValue value={health.data.paymentProvider.lastInvoiceCreatedAt} />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium text-muted-foreground">
                        Last verified callback
                      </dt>
                      <dd className="mt-1">
                        <DateValue value={health.data.paymentProvider.lastVerifiedCallbackAt} />
                      </dd>
                    </div>
                  </dl>
                </div>
              )}
            </section>

            <section aria-labelledby="outbox-heading" className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 id="outbox-heading" className="text-lg font-semibold">
                    Durable outbox
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Current unpublished message evidence from PostgreSQL.
                  </p>
                </div>
                <Badge variant={health.data.outbox.status === "OBSERVED" ? "info" : "danger"}>
                  {health.data.outbox.status}
                </Badge>
              </div>

              {health.data.outbox.status === "UNAVAILABLE" ? (
                <div className="rounded-lg border border-danger/40 bg-danger/10 p-4">
                  <p className="text-sm font-semibold text-danger">Outbox evidence unavailable</p>
                  <p className="mt-2 text-sm text-foreground-secondary">
                    {health.data.outbox.detail}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Observed <DateValue value={health.data.outbox.observedAt} /> · Source:{" "}
                    {health.data.outbox.source}
                  </p>
                </div>
              ) : (
                <>
                  <dl className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 xl:grid-cols-5">
                    <QueueMetric label="Pending" value={health.data.outbox.pendingCount} />
                    <QueueMetric label="Available now" value={health.data.outbox.availableCount} />
                    <QueueMetric label="Retried" value={health.data.outbox.retryingCount} />
                    <QueueMetric label="With last error" value={health.data.outbox.failedCount} />
                    <QueueMetric label="Currently locked" value={health.data.outbox.lockedCount} />
                  </dl>

                  <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,0.7fr)]">
                    <div className="min-w-0 rounded-lg border border-border bg-card">
                      <div className="border-b border-border px-4 py-3">
                        <p className="text-sm font-semibold text-foreground">
                          Top {health.data.outbox.eventBacklogLimit} pending event types
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {health.data.outbox.eventBacklogTruncated
                            ? "Additional pending event types are omitted from this ranked view."
                            : "This ranked view contains every pending event type."}
                        </p>
                      </div>
                      <div className="admin-table-wrap">
                        <table
                          className="admin-table"
                          aria-label={`Top ${health.data.outbox.eventBacklogLimit} pending outbox event types`}
                        >
                          <thead>
                            <tr>
                              <th scope="col">Pending event type</th>
                              <th scope="col">Exact count</th>
                            </tr>
                          </thead>
                          <tbody>
                            {health.data.outbox.eventBacklog.length === 0 ? (
                              <tr>
                                <td colSpan={2} className="text-sm text-muted-foreground">
                                  No unpublished event types were returned.
                                </td>
                              </tr>
                            ) : (
                              health.data.outbox.eventBacklog.map((event) => (
                                <tr key={event.eventType}>
                                  <td className="admin-break font-mono text-xs">
                                    {event.eventType}
                                  </td>
                                  <td className="font-mono text-sm font-semibold tabular-nums">
                                    {event.pendingCount}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <dl className="rounded-lg border border-border bg-card p-4">
                      <div>
                        <dt className="text-xs font-medium text-muted-foreground">
                          Oldest pending message
                        </dt>
                        <dd className="mt-1 text-sm font-medium">
                          <DateValue value={health.data.outbox.oldestPendingAt} />
                        </dd>
                      </div>
                      <div className="mt-4">
                        <dt className="text-xs font-medium text-muted-foreground">
                          Exact age at observation
                        </dt>
                        <dd className="mt-1 font-mono text-sm font-semibold tabular-nums">
                          {health.data.outbox.oldestPendingAgeSeconds === null
                            ? "Not available"
                            : health.data.outbox.oldestPendingAgeSeconds + " seconds"}
                        </dd>
                      </div>
                      <div className="mt-4">
                        <dt className="text-xs font-medium text-muted-foreground">
                          Evidence source
                        </dt>
                        <dd className="mt-1 font-mono text-xs">{health.data.outbox.source}</dd>
                      </div>
                      <p className="mt-4 text-xs leading-5 text-muted-foreground text-pretty">
                        {health.data.outbox.interpretation}
                      </p>
                    </dl>
                  </div>
                </>
              )}
            </section>
          </div>
        )}
      </ResourcePanel>
    </>
  );
}
