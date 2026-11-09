import { useCallback, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { traderAction, traderDetail, traderSessions, type TraderSession } from "../lib/admin-api";
import { traderJourney } from "../lib/insights-api";
import { DateValue, FactGrid, Notice, ReasonDialog, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";

function SessionDetails({ session }: { session: TraderSession }) {
  return (
    <details className="min-w-0 rounded-lg border border-border bg-card p-4">
      <summary className="admin-break cursor-pointer text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring">
        {session.deviceId ?? "Unknown device"} ·{" "}
        <span className="font-mono text-xs">{session.id}</span>
      </summary>
      <div className="mt-4">
        <FactGrid
          facts={[
            { label: "Created IP", value: session.createdIp },
            { label: "Last IP", value: session.lastIp },
            { label: "User agent", value: session.userAgent },
            { label: "Approximate country", value: session.approxCountry },
            { label: "Approximate region", value: session.approxRegion },
            { label: "Created", value: <DateValue value={session.createdAt} /> },
            { label: "Last active", value: <DateValue value={session.lastActiveAt} /> },
            { label: "Last refresh", value: <DateValue value={session.lastRefreshAt} /> },
            { label: "Expires", value: <DateValue value={session.expiresAt} /> },
            { label: "Idle expires", value: <DateValue value={session.idleExpiresAt} /> },
            { label: "Revoked", value: <DateValue value={session.revokedAt} /> },
            { label: "Revoke reason", value: session.revokeReason },
          ]}
        />
      </div>
    </details>
  );
}

function JourneySection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 space-y-3" aria-label={title}>
      <h3 className="text-base font-semibold">
        {title}{" "}
        <span className="font-mono text-xs font-normal text-muted-foreground">{count} shown</span>
      </h3>
      {count ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {children}
        </ul>
      ) : (
        <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
          No records.
        </p>
      )}
    </section>
  );
}

export function TraderDetailRoute() {
  const { id = "" } = useParams();
  const [action, setAction] = useState<"suspend" | "reactivate" | "logout-all" | null>(null);
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const detail = useResource(useCallback((signal: AbortSignal) => traderDetail(id, signal), [id]));
  const sessions = useResource(
    useCallback((signal: AbortSignal) => traderSessions(id, signal), [id]),
  );
  const journey = useResource(
    useCallback((signal: AbortSignal) => traderJourney(id, signal), [id]),
  );
  async function submit(reason: string): Promise<boolean> {
    if (action === null) return false;
    await traderAction(id, action, reason);
    setNotice(
      action === "logout-all"
        ? "Trader sessions revoked. Refreshing authoritative records."
        : "Status action completed. Refreshing trader record.",
    );
    detail.reload();
    if (action === "logout-all") sessions.reload();
    return true;
  }
  return (
    <>
      <div className="space-y-3">
        <Link
          to="/traders"
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Trader directory
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground-secondary">Trader record</p>
            <h1 className="admin-break mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
              {detail.data?.email ?? "Trader detail"}
            </h1>
            <p className="admin-break mt-2 font-mono text-xs text-muted-foreground">{id}</p>
          </div>
          {detail.data && <Status value={detail.data.status} />}
        </div>
      </div>
      {notice && (
        <Notice title="Action completed" variant="success">
          {notice}
        </Notice>
      )}
      <ResourcePanel loading={detail.loading} error={detail.error} onRetry={detail.reload}>
        {detail.data && (
          <>
            <section aria-labelledby="trader-record-heading" className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 id="trader-record-heading" className="text-lg font-semibold">
                  Record
                </h2>
                <div className="flex flex-wrap gap-2">
                  {detail.data.status === "ACTIVE" && (
                    <Button
                      variant="destructive"
                      onClick={(event) => {
                        focusReturn.current = event.currentTarget;
                        setAction("suspend");
                      }}
                    >
                      Suspend trader
                    </Button>
                  )}
                  {detail.data.status === "SUSPENDED" && (
                    <Button
                      variant="outline"
                      onClick={(event) => {
                        focusReturn.current = event.currentTarget;
                        setAction("reactivate");
                      }}
                    >
                      Reactivate trader
                    </Button>
                  )}
                  <Button
                    variant="outline"
                    onClick={(event) => {
                      focusReturn.current = event.currentTarget;
                      setAction("logout-all");
                    }}
                  >
                    Sign out all trader sessions
                  </Button>
                </div>
              </div>
              <FactGrid
                facts={[
                  {
                    label: "Display ID",
                    value: <span className="font-mono">#{detail.data.displayNumber}</span>,
                  },
                  {
                    label: "Trader ID",
                    value: <span className="font-mono">{detail.data.id}</span>,
                  },
                  { label: "Email", value: detail.data.email },
                  {
                    label: "Email verified",
                    value: <DateValue value={detail.data.emailVerifiedAt} />,
                  },
                  { label: "Status", value: <Status value={detail.data.status} /> },
                  { label: "First name", value: detail.data.profile?.firstName },
                  { label: "Last name", value: detail.data.profile?.lastName },
                  { label: "Country", value: detail.data.profile?.countryCode },
                  {
                    label: "Marketing consent",
                    value:
                      detail.data.profile?.marketingConsent === null || !detail.data.profile
                        ? "Not available"
                        : detail.data.profile.marketingConsent
                          ? "Yes"
                          : "No",
                  },
                  { label: "Created", value: <DateValue value={detail.data.createdAt} /> },
                  { label: "Updated", value: <DateValue value={detail.data.updatedAt} /> },
                ]}
              />
            </section>
            <section aria-labelledby="counts-heading" className="space-y-3">
              <h2 id="counts-heading" className="text-lg font-semibold">
                Record counts
              </h2>
              <FactGrid
                facts={Object.entries(detail.data.counts).map(([key, value]) => ({
                  label: key
                    .replace(/([A-Z])/g, " $1")
                    .replace(/^./, (letter) => letter.toUpperCase()),
                  value: <span className="font-mono tabular-nums">{value}</span>,
                }))}
              />
            </section>
          </>
        )}
      </ResourcePanel>
      <section aria-labelledby="journey-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="journey-heading" className="text-lg font-semibold">
              Trader 360
            </h2>
            <p className="text-sm text-muted-foreground">
              Recent lifecycle records and stored risk snapshots. Each section shows up to 20
              records.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link to={`/traders/${id}/trades`}>Trade history</Link>
            </Button>
            <Button variant="outline" onClick={journey.reload} disabled={journey.loading}>
              Refresh activity
            </Button>
          </div>
        </div>
        <ResourcePanel loading={journey.loading} error={journey.error} onRetry={journey.reload}>
          {journey.data && (
            <div className="grid min-w-0 gap-6 xl:grid-cols-2">
              <JourneySection title="Challenges" count={journey.data.challenges.length}>
                {journey.data.challenges.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <span className="block font-medium">
                        {item.modelName ?? "Legacy challenge"} · {item.accountSize} USD
                      </span>
                      <Link
                        to={`/traders/${id}/evaluations/${item.id}`}
                        className="mt-1 block text-xs underline-offset-4 hover:underline"
                      >
                        Open evaluation journey
                      </Link>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Phase {item.phase} · <DateValue value={item.createdAt} />
                      </span>
                    </span>
                    <Status value={item.status} />
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="Trading accounts" count={journey.data.accounts.length}>
                {journey.data.accounts.map((item) => (
                  <li key={item.id} className="space-y-2 p-4 text-sm">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-mono font-medium">{item.publicAccountId}</span>
                      <Status value={item.status} />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {item.purpose} · {item.openPositions} open positions
                    </p>
                    <p className="font-mono text-xs tabular-nums">
                      Balance {item.balance} · Equity {item.equity} · Realized P&amp;L{" "}
                      {item.realizedPnl} USD
                    </p>
                    <p className="font-mono text-xs tabular-nums">
                      Daily floor {item.dailyFloor ?? "—"} · Overall floor{" "}
                      {item.overallFloor ?? "—"}
                    </p>
                    {item.riskCapturedAt && (
                      <p className="text-xs text-muted-foreground">
                        Daily floor captured <DateValue value={item.riskCapturedAt} />
                      </p>
                    )}
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="Challenge orders" count={journey.data.orders.length}>
                {journey.data.orders.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <span className="block font-mono font-medium">{item.publicOrderId}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {item.quantity} account{item.quantity === 1 ? "" : "s"} ·{" "}
                        <DateValue value={item.createdAt} />
                      </span>
                    </span>
                    <span className="text-right">
                      <Status value={item.status} />
                      <span className="mt-1 block font-mono text-xs">
                        {item.currency} {item.finalAmount}
                      </span>
                    </span>
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="KYC cases" count={journey.data.kyc.length}>
                {journey.data.kyc.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <Link
                        to={`/kyc/${item.id}`}
                        className="font-mono font-medium underline-offset-4 hover:underline"
                      >
                        {item.id}
                      </Link>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {item.triggerType} · <DateValue value={item.createdAt} />
                      </span>
                    </span>
                    <Status value={item.status} />
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="Funded accounts" count={journey.data.funded.length}>
                {journey.data.funded.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <span className="block font-mono font-medium">{item.publicAccountId}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Size {item.size} USD · Activated <DateValue value={item.activatedAt} />
                      </span>
                      {item.inactivityDeadlineAt && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          Legacy inactivity deadline (history){" "}
                          <DateValue value={item.inactivityDeadlineAt} />
                        </span>
                      )}
                    </span>
                    <Status value={item.status} />
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="Payout requests" count={journey.data.payouts.length}>
                {journey.data.payouts.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <span className="block font-mono font-medium">{item.publicPayoutId}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        Requested <DateValue value={item.requestedAt} />
                      </span>
                    </span>
                    <span className="text-right">
                      <Status value={item.status} />
                      <span className="mt-1 block font-mono text-xs">
                        Gross {item.requestedGross} · Net {item.traderNet ?? "—"} USD
                      </span>
                    </span>
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="Payments" count={journey.data.payments.length}>
                {journey.data.payments.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <span className="block font-mono font-medium">{item.publicPaymentId}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {item.purpose.replaceAll("_", " ")} · {item.asset} ·{" "}
                        <DateValue value={item.createdAt} />
                      </span>
                    </span>
                    <Status value={item.status} />
                  </li>
                ))}
              </JourneySection>
              <JourneySection title="Risk breaches" count={journey.data.breaches.length}>
                {journey.data.breaches.map((item) => (
                  <li key={item.id} className="flex flex-wrap justify-between gap-3 p-4 text-sm">
                    <span>
                      <span className="block font-medium">
                        {item.ruleType.replaceAll("_", " ")}
                      </span>
                      <span className="mt-1 block font-mono text-xs text-muted-foreground">
                        {item.publicAccountId} · Equity {item.observedEquity} USD
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        <DateValue value={item.detectedAt} />
                      </span>
                    </span>
                    <Status value={item.status} />
                  </li>
                ))}
              </JourneySection>
            </div>
          )}
        </ResourcePanel>
      </section>
      <section aria-labelledby="sessions-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="sessions-heading" className="text-lg font-semibold">
            Trader security sessions
          </h2>
          <Button variant="outline" onClick={sessions.reload} disabled={sessions.loading}>
            Refresh sessions
          </Button>
        </div>
        <ResourcePanel loading={sessions.loading} error={sessions.error} onRetry={sessions.reload}>
          {sessions.data?.length ? (
            <div className="grid gap-3">
              {sessions.data.map((session) => (
                <SessionDetails key={session.id} session={session} />
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
              No trader sessions returned.
            </p>
          )}
        </ResourcePanel>
      </section>
      <ReasonDialog
        returnFocusRef={focusReturn}
        open={action !== null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
        title={
          action === "suspend"
            ? "Suspend trader"
            : action === "reactivate"
              ? "Reactivate trader"
              : "Sign out all trader sessions"
        }
        description={
          <span>
            Trader <span className="admin-break font-mono">{id}</span>. This action is recorded with
            your reason.
          </span>
        }
        actionLabel={
          action === "suspend"
            ? "Suspend trader"
            : action === "reactivate"
              ? "Reactivate trader"
              : "Sign out all sessions"
        }
        destructive={action !== "reactivate"}
        onConfirm={submit}
      />
    </>
  );
}
