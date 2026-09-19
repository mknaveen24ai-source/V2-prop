import { useCallback, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { traderAction, traderDetail, traderSessions, type TraderSession } from "../lib/admin-api";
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

export function TraderDetailRoute() {
  const { id = "" } = useParams();
  const [action, setAction] = useState<"suspend" | "reactivate" | "logout-all" | null>(null);
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const detail = useResource(useCallback((signal: AbortSignal) => traderDetail(id, signal), [id]));
  const sessions = useResource(
    useCallback((signal: AbortSignal) => traderSessions(id, signal), [id]),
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
