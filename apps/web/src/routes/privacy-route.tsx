import { AlertTriangleIcon, DownloadIcon, RefreshCwIcon } from "lucide-react";
import * as React from "react";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Spinner } from "@propfirm/ui/components/spinner";
import { Textarea } from "@propfirm/ui/components/textarea";
import { AccountArea } from "../components/account-area";
import type { ApiClientError } from "../lib/api-client";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  dataExportDownloadUrl,
  getErasureStatus,
  listDataExports,
  requestDataExport,
  requestErasure,
  type DataExport,
  type ErasureStatus,
} from "../lib/privacy-api";
import {
  Day42AppShell,
  formatDateTime,
  resourceErrorMessage,
  titleCaseContractValue,
  useSessionAwareError,
  useTraderSession,
  type RouteResource,
} from "./day42-route-utils";

function formValue(values: FormData, name: string): string {
  const value = values.get(name);
  return typeof value === "string" ? value : "";
}

/** Stable API codes first; anything else gets the generic wording for the status. */
function privacyErrorMessage(error: ApiClientError, resource: string): string {
  if (error.code === "PRIVACY_PASSWORD_REENTRY_REQUIRED")
    return "The password was not correct. Check it and try again.";
  if (error.code === "DATA_EXPORT_ALREADY_READY")
    return "You already have an export ready. Download it below, or wait until it expires.";
  if (error.code === "PRIVACY_ACCOUNT_ALREADY_ERASED")
    return "This account has already been erased.";
  if (error.status === 429 || error.code === "RATE_LIMITED")
    return "Too many requests. Try again shortly.";
  return resourceErrorMessage(error, resource);
}

function ExportRow({ item }: { readonly item: DataExport }) {
  return (
    <li className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-border p-3">
      <div className="min-w-0">
        <p className="text-sm font-medium">Requested {formatDateTime(item.requestedAt)}</p>
        <p className="mt-1 text-caption text-muted-foreground">
          {item.status === "READY" && item.expiresAt !== null
            ? `Ready. The link works until ${formatDateTime(item.expiresAt)}.`
            : item.status === "EXPIRED"
              ? "The link has expired and the file was deleted. Request a new export."
              : item.status === "FAILED"
                ? "The export could not be built. You can request it again."
                : "Being prepared. This page shows when it is ready."}
        </p>
      </div>
      <div className="flex items-center gap-3">
        <Badge
          variant={
            item.status === "READY" ? "success" : item.status === "FAILED" ? "danger" : "outline"
          }
        >
          {titleCaseContractValue(item.status)}
        </Badge>
        {item.status === "READY" ? (
          <Button asChild variant="outline">
            <a href={dataExportDownloadUrl(item.id)}>
              <DownloadIcon data-icon="inline-start" aria-hidden="true" />
              Download ZIP
            </a>
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function ExportCard({
  exports,
  onRequested,
}: {
  readonly exports: readonly DataExport[];
  readonly onRequested: () => void;
}) {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const normalizeError = useSessionAwareError();

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = formValue(new FormData(form), "password");
    setPending(true);
    setError(null);
    setMessage(null);
    try {
      await requestDataExport(password);
      form.reset();
      setMessage("Export requested. It is built in the background and appears below when ready.");
      onRequested();
    } catch (failure: unknown) {
      const apiError = normalizeError(failure);
      if (apiError !== null) setError(privacyErrorMessage(apiError, "export"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Download your data</CardTitle>
        <CardDescription>
          A ZIP of the personal data held about you: profile, identity verification, orders,
          accounts, trades, payouts, support tickets, accepted documents and sign-in activity. It is
          encrypted while stored and the link is available only to you, for 7 days.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {message === null ? null : (
          <Alert role="status">
            <AlertTitle>Requested</AlertTitle>
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        )}
        {error === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>Export not requested</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {exports.length === 0 ? (
          <p className="text-sm text-muted-foreground">You have not requested an export yet.</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label="Your data exports">
            {exports.map((item) => (
              <ExportRow key={item.id} item={item} />
            ))}
          </ul>
        )}
      </CardContent>
      <CardFooter>
        <form
          className="flex w-full flex-wrap items-end gap-3"
          onSubmit={(event) => void submit(event)}
        >
          <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
            Password to confirm the export
            <Input name="password" type="password" required autoComplete="current-password" />
          </label>
          <Button type="submit" disabled={pending}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Requesting…" : "Request export"}
          </Button>
        </form>
      </CardFooter>
    </Card>
  );
}

function ErasureCard({
  status,
  onRequested,
}: {
  readonly status: ErasureStatus | null;
  readonly onRequested: () => void;
}) {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const normalizeError = useSessionAwareError();
  const open = status?.status === "REQUESTED" || status?.status === "APPROVED";

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const password = formValue(values, "password");
    const note = formValue(values, "note").trim();
    setPending(true);
    setError(null);
    try {
      await requestErasure(note === "" ? { password } : { password, note });
      onRequested();
    } catch (failure: unknown) {
      const apiError = normalizeError(failure);
      if (apiError !== null) setError(privacyErrorMessage(apiError, "erasure request"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Delete your personal data</CardTitle>
        <CardDescription>
          An administrator reviews every request. If approved, your name, e-mail address, sign-in
          details and support text are removed and your account is closed for good. Financial
          records (trades, payments, payouts and the ledger) are kept, without your identity, for
          the period the platform must keep them, and identity-verification documents are kept for
          their own retention period before they are deleted. This cannot be undone.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {status === null ? null : (
          <p className="text-sm" role="status">
            Your last request ({formatDateTime(status.requestedAt)}):{" "}
            <strong>{titleCaseContractValue(status.status)}</strong>
            {status.completedAt === null ? "" : `, completed ${formatDateTime(status.completedAt)}`}
            .
          </p>
        )}
        {error === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>Request not sent</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </CardContent>
      {open ? (
        <CardFooter>
          <p className="text-sm text-muted-foreground">
            Your request is waiting for an administrator. You do not need to send it again.
          </p>
        </CardFooter>
      ) : (
        <CardFooter>
          <form className="flex w-full flex-col gap-3" onSubmit={(event) => void submit(event)}>
            <label className="flex flex-col gap-1 text-sm">
              Anything we should know (optional)
              <Textarea name="note" maxLength={2000} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Password to confirm the deletion
              <Input name="password" type="password" required autoComplete="current-password" />
            </label>
            <div>
              <Button type="submit" variant="destructive" disabled={pending}>
                {pending ? <Spinner data-icon="inline-start" /> : null}
                {pending ? "Sending…" : "Request deletion"}
              </Button>
            </div>
          </form>
        </CardFooter>
      )}
    </Card>
  );
}

export function PrivacyRoute() {
  useDocumentMeta(
    "Your data — Prop Venturas",
    "Download the personal data Prop Venturas holds about you or ask for it to be deleted.",
  );
  const { retry: retrySession, session } = useTraderSession();
  const normalizeError = useSessionAwareError();
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [exports, setExports] = React.useState<RouteResource<readonly DataExport[]>>({
    status: "loading",
  });
  const [erasure, setErasure] = React.useState<RouteResource<ErasureStatus | null>>({
    status: "loading",
  });

  React.useEffect(() => {
    let active = true;
    void listDataExports()
      .then((data) => {
        if (active) setExports({ status: "ready", data });
      })
      .catch((error: unknown) => {
        const apiError = normalizeError(error);
        if (active && apiError !== null) setExports({ status: "error", error: apiError });
      });
    void getErasureStatus()
      .then((data) => {
        if (active) setErasure({ status: "ready", data });
      })
      .catch((error: unknown) => {
        const apiError = normalizeError(error);
        if (active && apiError !== null) setErasure({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [normalizeError, version]);

  const loadError =
    exports.status === "error" ? exports.error : erasure.status === "error" ? erasure.error : null;
  const failed = loadError !== null;
  const loading = exports.status === "loading" || erasure.status === "loading";

  return (
    <Day42AppShell sectionLabel="Your data" session={session} onRetrySession={retrySession}>
      <AccountArea
        title="Your data"
        description="Download the personal data held about you, or ask for it to be deleted."
      >
        {loading && !failed ? (
          <div aria-label="Loading your data" aria-busy="true" className="flex flex-col gap-5">
            <Skeleton className="h-64 w-full rounded-lg" />
            <Skeleton className="h-64 w-full rounded-lg" />
          </div>
        ) : failed ? (
          <Alert variant="destructive" role="alert">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>Your data requests could not be loaded</AlertTitle>
            <AlertDescription>
              <p>{resourceErrorMessage(loadError, "privacy")}</p>
              <Button type="button" variant="outline" className="mt-3" onClick={reload}>
                <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <div className="flex flex-col gap-5">
            <ExportCard
              exports={exports.status === "ready" ? exports.data : []}
              onRequested={reload}
            />
            <ErasureCard
              status={erasure.status === "ready" ? erasure.data : null}
              onRequested={reload}
            />
          </div>
        )}
      </AccountArea>
    </Day42AppShell>
  );
}
