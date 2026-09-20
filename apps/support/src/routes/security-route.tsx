import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@propfirm/ui/components/alert-dialog";
import { logoutAll, revokeSession, sessions, type Session } from "../lib/support-api";
import { SupportApiError } from "../lib/api-client";
import { useResource } from "../hooks/use-resource";
import { DateValue, Notice, PageTitle, ResourcePanel, StatusBadge } from "../components/ui";

export function SecurityRoute() {
  const navigate = useNavigate();
  const load = useCallback((signal: AbortSignal) => sessions(signal), []);
  const resource = useResource(load);
  const [target, setTarget] = useState<Session | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  function openDialog(value: Session | "all") {
    dialogTrigger.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTarget(value);
  }
  async function confirm() {
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    setUncertain(false);
    try {
      if (target === "all") {
        await logoutAll();
        setTarget(null);
        void navigate("/login", { replace: true });
      } else {
        await revokeSession(target.id);
        setTarget(null);
        resource.reload();
      }
    } catch (failure) {
      if (failure instanceof SupportApiError && failure.status === 0) {
        setUncertain(true);
        setError(
          "The request outcome is uncertain. Sessions will be refreshed before you take another action.",
        );
        resource.reload();
      } else setError(failure instanceof Error ? failure.message : "Session action failed.");
      setTarget(null);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageTitle
        title="Security"
        description="Review and revoke your support sessions."
        actions={
          <Button variant="outline" onClick={resource.reload}>
            Refresh sessions
          </Button>
        }
      />
      {error && (
        <Notice
          title={uncertain ? "Outcome uncertain" : "Session action failed"}
          variant="destructive"
        >
          {error}
        </Notice>
      )}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <section
          className="overflow-hidden rounded-xl border border-border bg-card"
          aria-labelledby="sessions-title"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4 sm:p-5">
            <div>
              <h2 id="sessions-title" className="text-lg font-semibold">
                Sessions
              </h2>
              <p className="text-xs text-foreground-secondary">
                {resource.data?.length ?? 0} listed
              </p>
            </div>
            <Button variant="destructive" onClick={() => openDialog("all")}>
              Sign out all sessions
            </Button>
          </div>
          {resource.data?.length === 0 ? (
            <p className="p-6 text-sm text-foreground-secondary">No sessions returned.</p>
          ) : (
            <ul className="divide-y divide-border">
              {resource.data?.map((session) => (
                <li
                  key={session.id}
                  className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-5"
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="support-break font-medium">{session.id}</span>
                      {session.current && <StatusBadge value="CURRENT" />}
                      {session.revokedAt && <StatusBadge value="REVOKED" />}
                    </div>
                    <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 xl:grid-cols-3">
                      <Fact label="Device ID" value={session.deviceId} />
                      <Fact label="User agent" value={session.userAgent} />
                      <Fact label="Created" value={<DateValue value={session.createdAt} />} />
                      <Fact
                        label="Last active"
                        value={<DateValue value={session.lastActiveAt} />}
                      />
                      <Fact label="Expires" value={<DateValue value={session.expiresAt} />} />
                      <Fact label="Revoked" value={<DateValue value={session.revokedAt} />} />
                    </dl>
                  </div>
                  {!session.revokedAt && (
                    <Button
                      variant="outline"
                      className="shrink-0"
                      onClick={() => openDialog(session)}
                    >
                      Revoke session
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </ResourcePanel>
      <AlertDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setTarget(null);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = dialogTrigger.current;
            if (trigger?.isConnected) trigger.focus();
            else document.querySelector<HTMLElement>("main button:not([disabled])")?.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              {target === "all" ? "Sign out all sessions?" : "Revoke session?"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {target === "all"
                ? "This signs out every support session, including this one. You will need to sign in again."
                : "This session will lose access. If this is your current session, you may need to sign in again."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
              {busy ? "Working…" : target === "all" ? "Sign out all" : "Revoke session"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="font-medium text-muted-foreground">{label}</dt>
      <dd className="support-break mt-1">{value ?? "Not available"}</dd>
    </div>
  );
}
