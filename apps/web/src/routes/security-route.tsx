import {
  AlertTriangleIcon,
  KeyRoundIcon,
  LogOutIcon,
  MonitorSmartphoneIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import * as React from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@propfirm/ui/components/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Spinner } from "@propfirm/ui/components/spinner";
import { AccountArea } from "../components/account-area";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getTraderSecurityOverview,
  listTraderSessions,
  logoutAllTraderSessions,
  revokeTraderSession,
  type TraderSecurityOverview,
  type TraderSession,
} from "../lib/trader-settings-api";
import {
  Day42AppShell,
  formatDateTime,
  resourceErrorMessage,
  titleCaseContractValue,
  type RouteResource,
  useSessionAwareError,
  useTraderSession,
} from "./day42-route-utils";

function SecuritySkeleton() {
  return (
    <AccountArea
      title="Security"
      description="Review backend-confirmed sessions and security activity."
    >
      <div aria-label="Loading security overview" aria-busy="true" className="flex flex-col gap-5">
        <Skeleton className="h-36 w-full rounded-lg" />
        <Skeleton className="h-72 w-full rounded-lg" />
        <Skeleton className="h-52 w-full rounded-lg" />
      </div>
    </AccountArea>
  );
}

function ResourceErrorCard({
  title,
  message,
  onRetry,
}: {
  readonly title: string;
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          No security values were inferred in place of the response.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Alert variant="destructive">
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      </CardContent>
      <CardFooter>
        <Button type="button" variant="outline" onClick={onRetry}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
          Retry
        </Button>
      </CardFooter>
    </Card>
  );
}

function SessionMetadata({ session }: { readonly session: TraderSession }) {
  const device = session.deviceId?.trim() || "Not provided";
  const userAgent = session.userAgent?.trim() || "Not provided";
  const network = session.lastIp?.trim() || session.createdIp?.trim() || "Not provided";

  return (
    <dl className="grid min-w-0 gap-x-5 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
      <div className="min-w-0">
        <dt className="text-caption font-medium text-muted-foreground">Device label</dt>
        <dd className="mt-1 overflow-wrap-anywhere text-foreground-secondary">{device}</dd>
      </div>
      <div className="min-w-0">
        <dt className="text-caption font-medium text-muted-foreground">User agent</dt>
        <dd className="mt-1 overflow-wrap-anywhere text-foreground-secondary">{userAgent}</dd>
      </div>
      <div>
        <dt className="text-caption font-medium text-muted-foreground">Last network</dt>
        <dd className="mt-1 text-foreground-secondary">
          <bdi>{network}</bdi>
        </dd>
      </div>
      <div>
        <dt className="text-caption font-medium text-muted-foreground">Last active</dt>
        <dd className="mt-1 text-foreground-secondary">{formatDateTime(session.lastActiveAt)}</dd>
      </div>
    </dl>
  );
}

function RevokeSessionDialog({
  session,
  onConfirm,
}: {
  readonly session: TraderSession;
  readonly onConfirm: () => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function confirm(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      setOpen(false);
    } catch (failure: unknown) {
      const message = failure instanceof Error ? failure.message : "The session was not revoked.";
      setError(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (pending) return;
        setOpen(nextOpen);
        if (!nextOpen) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="outline">
          <Trash2Icon data-icon="inline-start" aria-hidden="true" />
          Revoke
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke this session?</AlertDialogTitle>
          <AlertDialogDescription>
            Prop Venturas will revoke session <bdi>{session.id}</bdi>. If this is your current
            browser, your next authenticated request will return you to sign in.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertTitle>Session not revoked</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Keep session</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => void confirm(event)}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Revoking…" : "Revoke session"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LogoutAllDialog({ onConfirm }: { readonly onConfirm: () => Promise<void> }) {
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function confirm(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await onConfirm();
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "Sessions were not logged out.");
      setPending(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (pending) return;
        setOpen(nextOpen);
        if (!nextOpen) setError(null);
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive">
          <LogOutIcon data-icon="inline-start" aria-hidden="true" />
          Log out all devices
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Log out every trader session?</AlertDialogTitle>
          <AlertDialogDescription>
            This includes the browser you are using now. Prop Venturas will return you to sign in
            only after the backend confirms every session has been invalidated.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertTitle>Sessions remain active</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => void confirm(event)}
          >
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Logging out…" : "Log out all devices"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function SecurityOverviewCard({ overview }: { readonly overview: TraderSecurityOverview }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>Security overview</h2>
        </CardTitle>
        <CardDescription>
          Counts and events are shown exactly from the authenticated security service.
        </CardDescription>
        <CardAction>
          <Badge variant="outline" className="numeric">
            {overview.activeSessionCount} active
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        {overview.recentSecurityEvents.length === 0 ? (
          <p className="text-sm text-muted-foreground">No recent security events were returned.</p>
        ) : (
          <ol className="divide-y divide-border" aria-label="Recent security activity">
            {overview.recentSecurityEvents.map((event, index) => (
              <li
                key={`${event.createdAt}-${event.eventType}-${String(index)}`}
                className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="overflow-wrap-anywhere text-sm font-medium">
                    {titleCaseContractValue(event.eventType)}
                  </p>
                  <p className="mt-1 text-caption text-muted-foreground">
                    {formatDateTime(event.createdAt)}
                  </p>
                </div>
                <Badge variant={event.success ? "success" : "danger"}>
                  {event.success ? "Succeeded" : "Failed"}
                </Badge>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}

export function SecurityRoute() {
  useDocumentMeta(
    "Security — Prop Venturas",
    "Review your authenticated Prop Venturas sessions and recent security activity.",
  );

  const navigate = useNavigate();
  const { retry: retrySession, session } = useTraderSession();
  const normalizeError = useSessionAwareError();
  const [overviewVersion, retryOverview] = React.useReducer((value: number) => value + 1, 0);
  const [sessionsVersion, retrySessions] = React.useReducer((value: number) => value + 1, 0);
  const [overview, setOverview] = React.useState<RouteResource<TraderSecurityOverview>>({
    status: "loading",
  });
  const [sessions, setSessions] = React.useState<RouteResource<readonly TraderSession[]>>({
    status: "loading",
  });
  const [announcement, setAnnouncement] = React.useState<string | null>(null);
  const [sessionsRefreshWarning, setSessionsRefreshWarning] = React.useState<string | null>(null);
  const [sessionsRefreshPending, setSessionsRefreshPending] = React.useState(false);
  const confirmedRevokedSessionIds = React.useRef(new Set<string>());

  React.useEffect(() => {
    let active = true;
    setOverview({ status: "loading" });
    void getTraderSecurityOverview()
      .then((result) => {
        if (active) setOverview({ status: "ready", data: result });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeError(error);
        if (apiError !== null) setOverview({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [normalizeError, overviewVersion]);

  React.useEffect(() => {
    let active = true;
    setSessions({ status: "loading" });
    void listTraderSessions()
      .then((result) => {
        if (active) {
          setSessions({
            status: "ready",
            data: result.filter((item) => !confirmedRevokedSessionIds.current.has(item.id)),
          });
          setSessionsRefreshWarning(null);
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeError(error);
        if (apiError !== null) setSessions({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [normalizeError, sessionsVersion]);

  async function refreshSessionsAfterMutation() {
    setSessionsRefreshPending(true);
    try {
      const refreshed = await listTraderSessions();
      setSessions({
        status: "ready",
        data: refreshed.filter((item) => !confirmedRevokedSessionIds.current.has(item.id)),
      });
      setSessionsRefreshWarning(null);
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      setSessionsRefreshWarning("Session revoked, but session list could not be refreshed.");
    } finally {
      setSessionsRefreshPending(false);
    }
  }

  async function revoke(sessionId: string) {
    try {
      await revokeTraderSession(sessionId);
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      throw new Error(resourceErrorMessage(apiError, "session"), { cause: error });
    }

    confirmedRevokedSessionIds.current.add(sessionId);
    setSessions((current) =>
      current.status === "ready"
        ? { status: "ready", data: current.data.filter((item) => item.id !== sessionId) }
        : current,
    );
    setAnnouncement("Session revoked.");
    setSessionsRefreshWarning(null);
    void refreshSessionsAfterMutation();
  }

  async function logoutAll() {
    try {
      await logoutAllTraderSessions();
      void navigate("/login", { replace: true });
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      throw new Error(resourceErrorMessage(apiError, "security"), { cause: error });
    }
  }

  const loading = overview.status === "loading" && sessions.status === "loading";
  const content = loading ? (
    <SecuritySkeleton />
  ) : (
    <AccountArea
      title="Security"
      description="Review session records and backend-confirmed security activity."
      aside={
        overview.status === "ready" ? (
          <Badge variant="outline" className="numeric">
            {overview.data.activeSessionCount} active sessions
          </Badge>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-5">
        <p className="sr-only" role="status" aria-live="polite">
          {announcement}
        </p>

        {sessionsRefreshWarning === null ? null : (
          <Alert role="status" aria-live="polite">
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Session list refresh needed</AlertTitle>
            <AlertDescription>
              <p>{sessionsRefreshWarning}</p>
              <Button
                type="button"
                variant="outline"
                className="mt-3"
                disabled={sessionsRefreshPending}
                onClick={() => void refreshSessionsAfterMutation()}
              >
                {sessionsRefreshPending ? (
                  <Spinner data-icon="inline-start" />
                ) : (
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                )}
                {sessionsRefreshPending ? "Refreshing…" : "Retry session list refresh"}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {overview.status === "loading" ? (
          <Skeleton aria-label="Loading security summary" className="h-48 w-full rounded-lg" />
        ) : overview.status === "error" ? (
          <ResourceErrorCard
            title="Security summary unavailable"
            message={resourceErrorMessage(overview.error, "security")}
            onRetry={retryOverview}
          />
        ) : (
          <SecurityOverviewCard overview={overview.data} />
        )}

        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Sessions</h2>
            </CardTitle>
            <CardDescription>
              The backend does not mark which record belongs to this browser. Device and network
              values are displayed only when the session API provides them.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {sessions.status === "loading" ? (
              <div aria-label="Loading sessions" aria-busy="true" className="flex flex-col gap-3">
                <Skeleton className="h-32 w-full" />
                <Skeleton className="h-32 w-full" />
              </div>
            ) : sessions.status === "error" ? (
              <Alert variant="destructive">
                <AlertTriangleIcon aria-hidden="true" />
                <AlertTitle>Sessions unavailable</AlertTitle>
                <AlertDescription>
                  {resourceErrorMessage(sessions.error, "session")}
                </AlertDescription>
                <Button type="button" variant="outline" className="mt-3" onClick={retrySessions}>
                  <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                  Retry sessions
                </Button>
              </Alert>
            ) : sessions.data.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <MonitorSmartphoneIcon aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>No session records</EmptyTitle>
                  <EmptyDescription>
                    The authenticated session service returned no session metadata.
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ul className="flex flex-col gap-3" aria-label="Trader session records">
                {sessions.data.map((item) => (
                  <li
                    key={item.id}
                    className="rounded-md border border-border bg-background-secondary p-4"
                  >
                    <div className="flex flex-col gap-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold">Session</p>
                            <Badge variant={item.revokedAt === null ? "outline" : "danger"}>
                              {item.revokedAt === null ? "Not revoked" : "Revoked"}
                            </Badge>
                          </div>
                          <p className="mt-1 overflow-wrap-anywhere font-mono text-caption text-muted-foreground">
                            <bdi>{item.id}</bdi>
                          </p>
                        </div>
                        {item.revokedAt === null ? (
                          <RevokeSessionDialog session={item} onConfirm={() => revoke(item.id)} />
                        ) : null}
                      </div>
                      <SessionMetadata session={item} />
                      <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border pt-3 text-caption text-muted-foreground">
                        <span>Created {formatDateTime(item.createdAt)}</span>
                        <span>Expires {formatDateTime(item.expiresAt)}</span>
                        {item.revokedAt === null ? null : (
                          <span>Revoked {formatDateTime(item.revokedAt)}</span>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <div className="grid gap-5 xl:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Password recovery</h2>
              </CardTitle>
              <CardDescription>
                The current backend does not expose an authenticated password-change endpoint.
                Secure recovery remains available.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-start gap-3 rounded-md border border-border bg-background-secondary p-4">
                <KeyRoundIcon aria-hidden="true" className="mt-0.5 shrink-0 text-metallic" />
                <p className="text-sm leading-6 text-foreground-secondary">
                  Recovery sends a reset request through the existing password-reset flow. No
                  password value is stored in this workspace.
                </p>
              </div>
            </CardContent>
            <CardFooter>
              <Button asChild variant="outline">
                <Link to="/forgot-password">Start password recovery</Link>
              </Button>
            </CardFooter>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Sign out everywhere</h2>
              </CardTitle>
              <CardDescription>
                Invalidate every trader session, including this browser, after backend confirmation.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="flex items-start gap-3 rounded-md border border-danger/45 bg-background-secondary p-4">
                <ShieldCheckIcon aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
                <p className="text-sm leading-6 text-foreground-secondary">
                  Use this if you no longer trust a device or session. You will need to sign in
                  again on every device.
                </p>
              </div>
            </CardContent>
            <CardFooter>
              <LogoutAllDialog onConfirm={logoutAll} />
            </CardFooter>
          </Card>
        </div>
      </div>
    </AccountArea>
  );

  return (
    <Day42AppShell
      sectionLabel="Sessions and security activity"
      session={session}
      onRetrySession={retrySession}
    >
      {content}
    </Day42AppShell>
  );
}
