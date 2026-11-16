import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight, ArrowRight, Activity, Users, Wallet, Layers3, Search } from "lucide-react";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { paymentReviews, sessions, traders } from "../lib/admin-api";
import { adminOverview, type AdminOverview } from "../lib/insights-api";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { EvidenceChart } from "../components/insights-chart";

type OverviewMetric = { label: string; key: keyof AdminOverview["counts"]; to?: string };
const headlineMetrics = [
  { label: "Registered traders", key: "registeredTraders", to: "/traders", icon: Users },
  { label: "Active traders", key: "activeTraders", to: "/traders", icon: Activity },
  { label: "Active challenges", key: "activeChallenges", icon: Layers3 },
  { label: "Active funded", key: "activeFunded", to: "/funded", icon: Wallet },
] as const;
const queueMetrics: OverviewMetric[] = [
  { label: "Challenge reviews", key: "pendingChallengeReviews" },
  { label: "KYC queue", key: "kycQueue", to: "/kyc" },
  { label: "Funded activation", key: "fundedActivationPending", to: "/funded" },
  { label: "Payout queue", key: "payoutQueue", to: "/payouts" },
  { label: "Payment reviews", key: "manualPaymentReviews", to: "/payment-reviews" },
  { label: "Payment exceptions", key: "paymentExceptions" },
];
const operationalGroups: { title: string; description: string; metrics: OverviewMetric[] }[] = [
  {
    title: "Review queues",
    description: "Current work awaiting attention.",
    metrics: queueMetrics,
  },
  {
    title: "Inventory & reservations",
    description: "Availability across account windows.",
    metrics: [
      { label: "Low stock windows", key: "inventoryLowStock", to: "/inventory" },
      { label: "Sold out windows", key: "inventorySoldOut", to: "/inventory" },
      { label: "Active reservations", key: "activeReservations", to: "/inventory" },
      {
        label: "Expired pending release",
        key: "expiredReservationsPendingRelease",
        to: "/inventory",
      },
    ],
  },
  {
    title: "System activity",
    description: "Delivery and account events.",
    metrics: [
      { label: "Outbox pending", key: "outboxPending" },
      { label: "Outbox attempted", key: "outboxRetrying" },
      { label: "Breaches today UTC", key: "breachesToday" },
      { label: "Paid orders", key: "paidOrders" },
    ],
  },
];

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
  const overviewData = overview.data;
  function submit(event: FormEvent) {
    event.preventDefault();
    void navigate(`/traders?q=${encodeURIComponent(search.trim())}`);
  }
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Your operations, in view</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">
            Admin dashboard
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Traders, account activity, and the queues that need attention.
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
          {overviewData && (
            <>
              <div className="grid min-w-0 gap-4 xl:grid-cols-[1.15fr_1fr]">
                <Card className="min-w-0 overflow-hidden border-primary/20 bg-primary/6">
                  <CardContent className="flex h-full flex-col justify-between gap-7 p-5 sm:p-6">
                    <div>
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-sm font-medium text-foreground-secondary">
                          Gross settled challenge sales
                        </p>
                        <span className="rounded-full border border-primary/20 bg-primary/8 p-2 text-primary">
                          <Wallet size={18} aria-hidden="true" />
                        </span>
                      </div>
                      <p className="admin-break mt-4 font-mono text-3xl font-semibold tracking-tight tabular-nums sm:text-4xl">
                        <span className="mr-2 text-lg font-medium text-muted-foreground">USD</span>
                        {overviewData.money.grossSettledSales}
                      </p>
                      <p className="mt-3 max-w-md text-xs leading-relaxed text-muted-foreground">
                        {overviewData.definitions["grossSettledSales"]}
                      </p>
                    </div>
                    <div className="grid gap-4 border-t border-primary/15 pt-5 sm:grid-cols-2">
                      {[
                        {
                          label: "Payout gross requested",
                          value: overviewData.money.payoutRequestedGross,
                          definition: overviewData.definitions["payoutRequestedGross"],
                        },
                        {
                          label: "Payout net paid",
                          value: overviewData.money.payoutPaidNet,
                          definition: overviewData.definitions["payoutPaidNet"],
                        },
                      ].map((metric) => (
                        <div key={metric.label} className="min-w-0">
                          <p className="text-xs font-medium text-muted-foreground">
                            {metric.label}
                          </p>
                          <p className="admin-break mt-2 font-mono text-lg font-semibold tabular-nums">
                            USD {metric.value}
                          </p>
                          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                            {metric.definition}
                          </p>
                        </div>
                      ))}
                    </div>
                    <Link
                      to="/analytics"
                      className="inline-flex min-h-10 w-fit items-center gap-2 text-xs font-semibold text-brand-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Explore business analytics <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                  </CardContent>
                </Card>
                <div className="grid min-w-0 grid-cols-2 gap-3">
                  {headlineMetrics.map((metric) => (
                    <article
                      key={metric.label}
                      className="min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-medium leading-relaxed text-muted-foreground">
                          {metric.label}
                        </p>
                        <metric.icon
                          size={16}
                          className="shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                      </div>
                      <p className="mt-4 font-mono text-3xl font-semibold tracking-tight tabular-nums">
                        {overviewData.counts[metric.key].toLocaleString()}
                      </p>
                      {"to" in metric && metric.to ? (
                        <Link
                          to={metric.to}
                          className="mt-3 inline-flex min-h-8 items-center gap-1 text-xs font-medium text-foreground-secondary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Open records <ArrowUpRight size={12} aria-hidden="true" />
                        </Link>
                      ) : (
                        <p className="mt-3 text-xs text-muted-foreground">Current stored state</p>
                      )}
                    </article>
                  ))}
                </div>
              </div>
              <div className="mt-5 grid min-w-0 gap-5 xl:grid-cols-[1fr_1.35fr]">
                <EvidenceChart
                  title="Account activity"
                  description="Current active traders, challenges, and funded accounts. Each measure uses its own stored state."
                  data={headlineMetrics.slice(1).map((metric) => ({
                    label: metric.label.replace("Active ", ""),
                    exact: String(overviewData.counts[metric.key]),
                    value: overviewData.counts[metric.key],
                  }))}
                  unit="Count"
                />
                <EvidenceChart
                  title="Operational workload"
                  description="Current review and activation queues. These counts do not represent historical activity."
                  data={queueMetrics.map((metric) => ({
                    label: metric.label,
                    exact: String(overviewData.counts[metric.key]),
                    value: overviewData.counts[metric.key],
                  }))}
                  unit="Count"
                  horizontal
                />
              </div>
              <div className="my-5 grid min-w-0 gap-4 lg:grid-cols-3">
                {operationalGroups.map((group) => (
                  <Card key={group.title} className="min-w-0">
                    <CardHeader>
                      <CardTitle>{group.title}</CardTitle>
                      <p className="text-xs text-muted-foreground">{group.description}</p>
                    </CardHeader>
                    <CardContent>
                      <dl className="divide-y divide-border">
                        {group.metrics.map((metric) => (
                          <div
                            key={metric.key}
                            className="flex min-h-12 items-center justify-between gap-3 py-2"
                          >
                            <dt className="text-xs text-foreground-secondary">
                              {metric.to ? (
                                <Link
                                  to={metric.to}
                                  className="inline-flex min-h-9 items-center gap-1 underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  {metric.label}
                                  <ArrowUpRight size={12} aria-hidden="true" />
                                </Link>
                              ) : (
                                metric.label
                              )}
                            </dt>
                            <dd className="font-mono text-sm font-semibold tabular-nums">
                              {overviewData.counts[metric.key].toLocaleString()}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    </CardContent>
                  </Card>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                As of <DateValue value={overviewData.generatedAt} />. Active trader:{" "}
                {overviewData.definitions["activeTraders"]}. Outbox attempted is part of outbox
                pending.
              </p>
            </>
          )}
        </ResourcePanel>
      </section>
      <form
        onSubmit={submit}
        className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5 sm:flex-row sm:items-end"
      >
        <div className="flex-1 space-y-2">
          <label htmlFor="quick-search" className="text-sm font-medium">
            Find a trader
          </label>
          <Input
            id="quick-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Email, display number, exact first or last name"
          />
        </div>
        <Button type="submit" disabled={!search.trim()}>
          <Search size={15} aria-hidden="true" /> Search traders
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
