import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react";
import * as React from "react";
import { useNavigate } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { ApiClientError } from "../lib/api-client";
import { getCurrentTrader, type CurrentTrader } from "../lib/trader-api";
import { AppShell } from "../components/app-shell";
import { ContentContainer } from "../components/content-container";

export type RouteResource<Data> =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; data: Data }>
  | Readonly<{ status: "error"; error: ApiClientError }>;

export function asApiError(error: unknown): ApiClientError {
  if (error instanceof ApiClientError) return error;
  return new ApiClientError({
    status: 0,
    code: "NETWORK_ERROR",
    message: "Unable to reach the service.",
    validation: undefined,
  });
}

export function useSessionAwareError() {
  const navigate = useNavigate();
  return React.useCallback(
    (error: unknown): ApiClientError | null => {
      const apiError = asApiError(error);
      if (apiError.status === 401) {
        void navigate("/login", { replace: true });
        return null;
      }
      return apiError;
    },
    [navigate],
  );
}

export function useTraderSession() {
  const normalizeError = useSessionAwareError();
  const [version, retry] = React.useReducer((value: number) => value + 1, 0);
  const [session, setSession] = React.useState<RouteResource<CurrentTrader>>({
    status: "loading",
  });

  React.useEffect(() => {
    let active = true;
    setSession({ status: "loading" });
    void getCurrentTrader()
      .then((trader) => {
        if (active) setSession({ status: "ready", data: trader });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeError(error);
        if (apiError !== null) setSession({ status: "error", error: apiError });
      });

    return () => {
      active = false;
    };
  }, [normalizeError, version]);

  return { retry, session } as const;
}

function traderName(trader: CurrentTrader): string | null {
  if (trader.profile === null) return null;
  return trader.profile.lastName === null
    ? trader.profile.firstName
    : `${trader.profile.firstName} ${trader.profile.lastName}`;
}

function sessionErrorCopy(error: ApiClientError): string {
  if (error.status === 403) return "Your session is valid, but this workspace is not permitted.";
  if (error.status === 0) return "Prop Venturas could not reach the authenticated workspace.";
  return "The authenticated workspace is temporarily unavailable.";
}

function SessionError({ error, onRetry }: { error: ApiClientError; onRetry: () => void }) {
  return (
    <ContentContainer className="py-8 sm:py-12">
      <Card className="mx-auto max-w-2xl">
        <CardHeader>
          <CardTitle asChild>
            <h1>Workspace unavailable</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>Authenticated workspace not loaded</AlertTitle>
            <AlertDescription>{sessionErrorCopy(error)}</AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button type="button" variant="outline" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Retry
          </Button>
        </CardFooter>
      </Card>
    </ContentContainer>
  );
}

export function Day42AppShell({
  children,
  sectionLabel,
  session,
  onRetrySession,
}: {
  readonly children: React.ReactNode;
  readonly sectionLabel: string;
  readonly session: RouteResource<CurrentTrader>;
  readonly onRetrySession: () => void;
}) {
  const trader =
    session.status === "ready"
      ? {
          displayNumber: session.data.displayNumber,
          email: session.data.email,
          name: traderName(session.data),
          status: session.data.status,
        }
      : undefined;

  return (
    <AppShell {...(trader === undefined ? {} : { trader })} sectionLabel={sectionLabel}>
      {session.status === "error" ? (
        <SessionError error={session.error} onRetry={onRetrySession} />
      ) : (
        children
      )}
    </AppShell>
  );
}

export function resourceErrorMessage(error: ApiClientError, resource: string): string {
  if (error.status === 403) return `Your account is not permitted to access this ${resource}.`;
  if (error.status === 404) return `This ${resource} could not be found.`;
  if (error.status === 422 || error.status === 400) {
    return "Review the highlighted information and try again.";
  }
  if (error.status === 0) return `Prop Venturas could not reach the ${resource} service.`;
  return `The ${resource} service is temporarily unavailable.`;
}

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : DATE_TIME_FORMATTER.format(date);
}

export function titleCaseContractValue(value: string): string {
  return value
    .toLowerCase()
    .split("_")
    .map((part) => (part.length === 0 ? part : `${part[0]?.toUpperCase()}${part.slice(1)}`))
    .join(" ");
}
