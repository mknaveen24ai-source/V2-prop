import * as React from "react";
import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { ApiClientError } from "../lib/api-client";
import { getCurrentTrader, type CurrentTrader } from "../lib/trader-api";
import { AppShell } from "./app-shell";
import { ContentContainer } from "./content-container";

type SessionState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; trader: CurrentTrader }>
  | Readonly<{ status: "error"; error: ApiClientError }>;

function safeApiError(error: unknown): ApiClientError {
  if (error instanceof ApiClientError) return error;
  return new ApiClientError({
    status: 0,
    code: "NETWORK_ERROR",
    message: "Unable to reach the service.",
    validation: undefined,
  });
}

function traderName(trader: CurrentTrader): string | null {
  if (trader.profile === null) return null;
  return trader.profile.lastName === null
    ? trader.profile.firstName
    : [trader.profile.firstName, trader.profile.lastName].join(" ");
}

function CommerceShellSkeleton() {
  return (
    <ContentContainer
      className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8"
      aria-label="Loading authenticated workspace"
      aria-busy="true"
    >
      <div className="flex flex-col gap-3">
        <Skeleton className="h-8 w-52" />
        <Skeleton className="h-5 w-full max-w-xl" />
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Skeleton className="h-80 w-full rounded-lg" />
        <Skeleton className="h-80 w-full rounded-lg" />
      </div>
    </ContentContainer>
  );
}

function CommerceShellError({ error, onRetry }: { error: ApiClientError; onRetry: () => void }) {
  return (
    <ContentContainer className="py-8 sm:py-12">
      <Card className="mx-auto max-w-2xl">
        <CardHeader>
          <CardTitle asChild>
            <h1>Workspace unavailable</h1>
          </CardTitle>
          <CardDescription>
            {error.status === 0
              ? "Prop Venturas could not reach the authenticated workspace."
              : "The authenticated workspace is temporarily unavailable."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <AlertTriangleIcon aria-hidden="true" />
            <AlertTitle>No commerce data loaded</AlertTitle>
            <AlertDescription>
              No product, order, or payment values were substituted. Retry when the service is
              available.
            </AlertDescription>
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

export function CommerceShell({
  children,
  sectionLabel,
}: {
  readonly children: React.ReactNode;
  readonly sectionLabel: string;
}) {
  const navigate = useNavigate();
  const [version, retry] = React.useReducer((value: number) => value + 1, 0);
  const [session, setSession] = React.useState<SessionState>({ status: "loading" });

  React.useEffect(() => {
    let active = true;
    setSession({ status: "loading" });

    void getCurrentTrader()
      .then((trader) => {
        if (active) setSession({ status: "ready", trader });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = safeApiError(error);
        if (apiError.status === 401) {
          void navigate("/login", { replace: true });
          return;
        }
        setSession({ status: "error", error: apiError });
      });

    return () => {
      active = false;
    };
  }, [navigate, version]);

  if (session.status === "loading") {
    return (
      <AppShell sectionLabel={sectionLabel}>
        <CommerceShellSkeleton />
      </AppShell>
    );
  }

  if (session.status === "error") {
    return (
      <AppShell sectionLabel={sectionLabel}>
        <CommerceShellError error={session.error} onRetry={retry} />
      </AppShell>
    );
  }

  return (
    <AppShell
      sectionLabel={sectionLabel}
      trader={{
        displayNumber: session.trader.displayNumber,
        email: session.trader.email,
        name: traderName(session.trader),
        status: session.trader.status,
      }}
    >
      {children}
    </AppShell>
  );
}
