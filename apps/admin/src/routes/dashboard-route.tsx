import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { paymentReviews, sessions, traders } from "../lib/admin-api";
import { adminOverview } from "../lib/insights-api";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";

export function DashboardRoute() {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const payments = useResource(
    useCallback((signal: AbortSignal) => paymentReviews(5, 0, signal), []),
  );
  const people = useResource(
    useCallback((signal: AbortSignal) => traders({ limit: 5 }, signal), []),
  );
  const security = useResource(useCallback((signal: AbortSignal) => sessions(signal), []));
  const overview = useResource(useCallback((signal: AbortSignal) => adminOverview(signal), []));
  function submit(event: FormEvent) {
    event.preventDefault();
    void navigate(`/traders?q=${encodeURIComponent(search.trim())}`);
  }
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Operations overview</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Admin dashboard
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Live queues and operational counts from the admin API.
          </p>
        </div>
        <Link
          className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-foreground underline-offset-4 hover:underline"
          to="/security"
        >
          Session security <ArrowUpRight size={16} />
        </Link>
      </div>
      <section aria-labelledby="command-center-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="command-center-heading" className="text-lg font-semibold">
              Command center
            </h2>
            <p className="text-sm text-muted-foreground">
              Counts reflect current stored states. Payments and payouts use USD.
            </p>
          </div>
          <Button variant="outline" onClick={overview.reload} disabled={overview.loading}>
            Refresh counts
          </Button>
        </div>
        <ResourcePanel loading={overview.loading} error={overview.error} onRetry={overview.reload}>
          {overview.data && (
            <>
              <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
                {[
                  {
                    label: "Registered traders",
                    value: overview.data.counts.registeredTraders,
                    to: "/traders",
                  },
                  {
                    label: "Active traders",
                    value: overview.data.counts.activeTraders,
                    to: "/traders",
                  },
                  {
                    label: "Active challenges",
                    value: overview.data.counts.activeChallenges,
                  },
                  {
                    label: "Active funded",
                    value: overview.data.counts.activeFunded,
                    to: "/funded",
                  },
                  {
                    label: "Challenge reviews",
                    value: overview.data.counts.pendingChallengeReviews,
                  },
                  { label: "KYC queue", value: overview.data.counts.kycQueue, to: "/kyc" },
                  {
                    label: "Funded activation",
                    value: overview.data.counts.fundedActivationPending,
                    to: "/funded",
                  },
                  {
                    label: "Payout queue",
                    value: overview.data.counts.payoutQueue,
                    to: "/payouts",
                  },
                  {
                    label: "Payment reviews",
                    value: overview.data.counts.manualPaymentReviews,
                    to: "/payment-reviews",
                  },
                  {
                    label: "Payment exceptions",
                    value: overview.data.counts.paymentExceptions,
                  },
                  {
                    label: "Low stock windows",
                    value: overview.data.counts.inventoryLowStock,
                    to: "/inventory",
                  },
                  {
                    label: "Sold out windows",
                    value: overview.data.counts.inventorySoldOut,
                    to: "/inventory",
                  },
                  {
                    label: "Active reservations",
                    value: overview.data.counts.activeReservations,
                    to: "/inventory",
                  },
                  {
                    label: "Expired pending release",
                    value: overview.data.counts.expiredReservationsPendingRelease,
                    to: "/inventory",
                  },
                  { label: "Outbox pending", value: overview.data.counts.outboxPending },
                  { label: "Outbox attempted", value: overview.data.counts.outboxRetrying },
                  { label: "Breaches today UTC", value: overview.data.counts.breachesToday },
                  { label: "Paid orders", value: overview.data.counts.paidOrders },
                ].map((metric) => (
                  <div
                    key={metric.label}
                    className="min-w-0 rounded-lg border border-border bg-card p-3 sm:p-4"
                  >
                    <p className="text-xs font-medium text-muted-foreground">{metric.label}</p>
                    <p className="mt-2 font-mono text-2xl font-semibold tabular-nums">
                      {metric.value.toLocaleString()}
                    </p>
                    {"to" in metric && metric.to && (
                      <Link
                        to={metric.to}
                        className="mt-2 inline-block text-xs font-medium underline-offset-4 hover:underline"
                      >
                        Open records <ArrowUpRight size={12} className="inline" />
                      </Link>
                    )}
                  </div>
                ))}
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  {
                    label: "Gross settled challenge sales",
                    value: overview.data.money.grossSettledSales,
                    definition: overview.data.definitions["grossSettledSales"],
                  },
                  {
                    label: "Payout gross requested",
                    value: overview.data.money.payoutRequestedGross,
                    definition: overview.data.definitions["payoutRequestedGross"],
                  },
                  {
                    label: "Payout net paid",
                    value: overview.data.money.payoutPaidNet,
                    definition: overview.data.definitions["payoutPaidNet"],
                  },
                ].map((metric) => (
                  <div key={metric.label} className="rounded-lg border border-border bg-card p-4">
                    <p className="text-xs font-medium text-muted-foreground">{metric.label}</p>
                    <p className="mt-2 font-mono text-xl font-semibold tabular-nums">
                      USD {metric.value}
                    </p>
                    <p className="mt-2 text-xs text-muted-foreground">{metric.definition}</p>
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                As of <DateValue value={overview.data.generatedAt} />. Active trader:{" "}
                {overview.data.definitions["activeTraders"]}. Outbox attempted is part of outbox
                pending.
              </p>
            </>
          )}
        </ResourcePanel>
      </section>
      <form
        onSubmit={submit}
        className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-end"
      >
        <div className="flex-1 space-y-2">
          <label htmlFor="quick-search" className="text-sm font-medium">
            Find a trader
          </label>
          <Input
            id="quick-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Email, display number, first or last name"
          />
        </div>
        <Button type="submit" disabled={!search.trim()}>
          Search traders
        </Button>
      </form>
      <div className="grid min-w-0 gap-6 xl:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="flex flex-row items-center justify-between gap-3">
            <CardTitle>Payment reviews</CardTitle>
            <Link
              className="text-sm font-medium underline-offset-4 hover:underline"
              to="/payment-reviews"
            >
              Open queue
            </Link>
          </CardHeader>
          <CardContent>
            <ResourcePanel
              loading={payments.loading}
              error={payments.error}
              onRetry={payments.reload}
            >
              {payments.data?.items.length ? (
                <ul className="divide-y divide-border">
                  {payments.data.items.map((item) => (
                    <li key={item.paymentId}>
                      <Link
                        to={`/payment-reviews/${item.paymentId}`}
                        className="flex min-h-16 items-center justify-between gap-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="min-w-0">
                          <span className="admin-break block font-mono text-xs">
                            {item.paymentId}
                          </span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {item.reviewReason ?? "No review reason"}
                          </span>
                        </span>
                        <Status value={item.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">No payment reviews in this preview.</p>
              )}
            </ResourcePanel>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader className="flex flex-row items-center justify-between gap-3">
            <CardTitle>Recent traders</CardTitle>
            <Link className="text-sm font-medium underline-offset-4 hover:underline" to="/traders">
              Open directory
            </Link>
          </CardHeader>
          <CardContent>
            <ResourcePanel loading={people.loading} error={people.error} onRetry={people.reload}>
              {people.data?.length ? (
                <ul className="divide-y divide-border">
                  {people.data.map((person) => (
                    <li key={person.id}>
                      <Link
                        to={`/traders/${person.id}`}
                        className="flex min-h-16 items-center justify-between gap-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="min-w-0">
                          <span className="admin-break block text-sm font-medium">
                            {person.email}
                          </span>
                          <span className="block font-mono text-xs text-muted-foreground">
                            #{person.displayNumber}
                          </span>
                        </span>
                        <Status value={person.status} />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">
                  No traders returned in this preview.
                </p>
              )}
            </ResourcePanel>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Current admin security context</CardTitle>
        </CardHeader>
        <CardContent>
          <ResourcePanel
            loading={security.loading}
            error={security.error}
            onRetry={security.reload}
          >
            {security.data?.length ? (
              <p className="text-sm text-foreground-secondary">
                The admin API returned {security.data.length} session
                {security.data.length === 1 ? "" : "s"}. Most recent activity:{" "}
                <DateValue value={security.data[0]?.lastActiveAt ?? null} />.{" "}
                <Link to="/security" className="font-medium text-foreground underline">
                  Review sessions
                </Link>
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">No session records returned.</p>
            )}
          </ResourcePanel>
        </CardContent>
      </Card>
    </>
  );
}
