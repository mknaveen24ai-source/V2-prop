import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { logoutAll, revokeSession, sessions } from "../lib/admin-api";
import {
  ConfirmDialog,
  DateValue,
  FactGrid,
  Notice,
  ResourcePanel,
  Status,
} from "../components/ui";
import { useResource } from "../hooks/use-resource";

export function SecurityRoute() {
  const navigate = useNavigate();
  const [revokeId, setRevokeId] = useState<string | null>(null);
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const [allOpen, setAllOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const resource = useResource(useCallback((signal: AbortSignal) => sessions(signal), []));
  async function revoke() {
    if (revokeId === null) return;
    await revokeSession(revokeId);
    setNotice("Session revoked. Refreshing the session list.");
    resource.reload();
  }
  async function signOutAll() {
    await logoutAll();
    void navigate("/login", { replace: true });
  }
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Access control</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Admin security</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Sessions returned by the admin authentication service.
          </p>
        </div>
        <Button
          variant="destructive"
          onClick={(event) => {
            focusReturn.current = event.currentTarget;
            setAllOpen(true);
          }}
        >
          Sign out all admin sessions
        </Button>
      </div>
      {notice && (
        <Notice title="Session action" variant="success">
          {notice}
        </Notice>
      )}
      <div className="flex justify-end">
        <Button variant="outline" onClick={resource.reload} disabled={resource.loading}>
          Refresh sessions
        </Button>
      </div>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data?.length ? (
          <div className="grid gap-3">
            {resource.data.map((session) => (
              <section
                key={session.id}
                className="min-w-0 space-y-4 rounded-lg border border-border bg-card p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="admin-break font-mono text-sm font-semibold">{session.id}</h2>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {session.deviceId ?? "Unknown device"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Status value={session.revokedAt ? "REVOKED" : "ACTIVE"} />
                    {!session.revokedAt && (
                      <Button
                        variant="outline"
                        onClick={(event) => {
                          focusReturn.current = event.currentTarget;
                          setRevokeId(session.id);
                        }}
                      >
                        Revoke session
                      </Button>
                    )}
                  </div>
                </div>
                <FactGrid
                  facts={[
                    { label: "Device", value: session.deviceId },
                    { label: "Created IP", value: session.createdIp },
                    { label: "Last IP", value: session.lastIp },
                    { label: "User agent", value: session.userAgent },
                    { label: "Created", value: <DateValue value={session.createdAt} /> },
                    { label: "Last active", value: <DateValue value={session.lastActiveAt} /> },
                    { label: "Expires", value: <DateValue value={session.expiresAt} /> },
                    { label: "Idle expires", value: <DateValue value={session.idleExpiresAt} /> },
                    { label: "Revoked", value: <DateValue value={session.revokedAt} /> },
                  ]}
                />
              </section>
            ))}
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            No admin sessions returned.
          </p>
        )}
      </ResourcePanel>
      <p className="text-xs text-muted-foreground">
        The session API does not identify the current session or provide a location field.
      </p>
      <ConfirmDialog
        returnFocusRef={focusReturn}
        open={revokeId !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeId(null);
        }}
        title="Revoke admin session"
        description={
          <span>
            Revoke session <span className="admin-break font-mono">{revokeId}</span>? If this is
            your current session, you will need to sign in again.
          </span>
        }
        actionLabel="Revoke session"
        onConfirm={revoke}
      />
      <ConfirmDialog
        returnFocusRef={focusReturn}
        open={allOpen}
        onOpenChange={setAllOpen}
        title="Sign out all admin sessions"
        description="This signs out every active session for your Super Admin identity, including this browser."
        actionLabel="Sign out all sessions"
        onConfirm={signOutAll}
      />
    </>
  );
}
