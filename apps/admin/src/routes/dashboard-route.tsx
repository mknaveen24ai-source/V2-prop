import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { paymentReviews, sessions, traders } from "../lib/admin-api";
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
            Live queues and recent records from the admin API.
          </p>
        </div>
        <Link
          className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-foreground underline-offset-4 hover:underline"
          to="/security"
        >
          Session security <ArrowUpRight size={16} />
        </Link>
      </div>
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
                            {item.mismatchReason ?? "Reason unavailable"}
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
