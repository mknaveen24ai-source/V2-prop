import * as React from "react";
import { useNavigate } from "react-router-dom";
import { ApiClientError } from "../lib/api-client";
import {
  getCurrentTrader,
  getTraderChallenge,
  listTraderChallenges,
  type CurrentTrader,
  type TraderChallengeDetail,
  type TraderChallengeSummary,
} from "../lib/trader-api";
import { AccountSelector } from "../components/account-selector";
import { AppShell } from "../components/app-shell";
import {
  DashboardSkeleton,
  SessionErrorState,
  TraderDashboard,
  type DashboardResource,
} from "../components/trader-dashboard";
import { useDocumentMeta } from "../hooks/use-document-meta";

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
    : `${trader.profile.firstName} ${trader.profile.lastName}`;
}

export function TraderShellRoute() {
  useDocumentMeta(
    "Trader Dashboard — Prop Venturas",
    "Review your authenticated Prop Venturas challenge, account, and risk context.",
  );

  const navigate = useNavigate();
  const [sessionVersion, retrySession] = React.useReducer((value: number) => value + 1, 0);
  const [challengeVersion, retryChallenges] = React.useReducer((value: number) => value + 1, 0);
  const [detailVersion, retryDetail] = React.useReducer((value: number) => value + 1, 0);
  const [session, setSession] = React.useState<DashboardResource<CurrentTrader>>({
    status: "loading",
  });
  const [challenges, setChallenges] = React.useState<
    DashboardResource<readonly TraderChallengeSummary[]>
  >({ status: "loading" });
  const [detail, setDetail] = React.useState<DashboardResource<TraderChallengeDetail>>({
    status: "loading",
  });
  const [selectedChallengeId, setSelectedChallengeId] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    setSession({ status: "loading" });

    void getCurrentTrader()
      .then((trader) => {
        if (active) setSession({ status: "ready", data: trader });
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
  }, [navigate, sessionVersion]);

  React.useEffect(() => {
    let active = true;
    setChallenges({ status: "loading" });

    void listTraderChallenges()
      .then((items) => {
        if (!active) return;
        setChallenges({ status: "ready", data: items });
        setSelectedChallengeId((current) => {
          if (current !== null && items.some((item) => item.id === current)) return current;
          return items[0]?.id ?? null;
        });
      })
      .catch((error: unknown) => {
        if (active) setChallenges({ status: "error", error: safeApiError(error) });
      });

    return () => {
      active = false;
    };
  }, [challengeVersion]);

  React.useEffect(() => {
    if (session.status !== "ready" || selectedChallengeId === null) {
      setDetail({ status: "loading" });
      return;
    }

    let active = true;
    setDetail({ status: "loading" });
    void getTraderChallenge(selectedChallengeId)
      .then((challenge) => {
        if (active) setDetail({ status: "ready", data: challenge });
      })
      .catch((error: unknown) => {
        if (active) setDetail({ status: "error", error: safeApiError(error) });
      });

    return () => {
      active = false;
    };
  }, [detailVersion, selectedChallengeId, session.status]);

  if (session.status === "loading") {
    return (
      <AppShell>
        <DashboardSkeleton />
      </AppShell>
    );
  }

  if (session.status === "error") {
    return (
      <AppShell>
        <SessionErrorState error={session.error} onRetry={retrySession} />
      </AppShell>
    );
  }

  const shellTrader = {
    displayNumber: session.data.displayNumber,
    email: session.data.email,
    name: traderName(session.data),
    status: session.data.status,
  };
  const accountContext =
    challenges.status === "ready" && challenges.data.length > 0 && selectedChallengeId !== null ? (
      <AccountSelector
        challenges={challenges.data}
        selectedChallengeId={selectedChallengeId}
        onSelect={setSelectedChallengeId}
      />
    ) : undefined;

  return (
    <AppShell trader={shellTrader} accountContext={accountContext}>
      <TraderDashboard
        trader={session.data}
        challenges={challenges}
        detail={detail}
        selectedChallengeId={selectedChallengeId}
        onSelectChallenge={setSelectedChallengeId}
        onRetryChallenges={retryChallenges}
        onRetryDetail={retryDetail}
      />
    </AppShell>
  );
}
