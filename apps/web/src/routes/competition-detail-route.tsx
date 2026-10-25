import * as React from "react";
import { ArrowLeftIcon, ArrowRightIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Separator } from "@propfirm/ui/components/separator";
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import {
  CompetitionFact,
  CompetitionStatus,
  Money,
  Percent,
  competitionDate,
  durationLabel,
  rewardDescription,
} from "../components/competition-ui";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getCompetition,
  getCompetitionAroundMe,
  getCompetitionEntry,
  getCompetitionLeaderboard,
  joinCompetition,
  type CompetitionDetail,
  type CompetitionAroundMe,
  type CompetitionEntry,
  type CompetitionLeaderboard,
} from "../lib/competition-api";

type State =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "error"; message: string }>
  | Readonly<{
      status: "ready";
      competition: CompetitionDetail;
      entry: CompetitionEntry | null;
      leaderboard: CompetitionLeaderboard;
      around: CompetitionAroundMe;
    }>;

function object(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, fallback = "Not configured"): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : [];
}

export function CompetitionDetailRoute() {
  const { competitionId = "" } = useParams();
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<State>({ status: "loading" });
  const [joining, setJoining] = React.useState(false);
  const [joinError, setJoinError] = React.useState<string | null>(null);
  const joinGuard = React.useRef(false);
  const joinKey = React.useRef<string | null>(null);
  useDocumentMeta(
    state.status === "ready"
      ? `${state.competition.title} — Prop Venturas`
      : "Competition — Prop Venturas",
    "Competition rules, entry state, and authoritative ranking.",
  );
  React.useEffect(() => {
    const controller = new AbortController();
    setState((current) => (current.status === "ready" ? current : { status: "loading" }));
    if (competitionId.length === 0) {
      setState({ status: "error", message: "Competition reference is missing." });
      return () => controller.abort();
    }
    void Promise.all([
      getCompetition(competitionId, controller.signal),
      getCompetitionEntry(competitionId, controller.signal),
      getCompetitionLeaderboard(competitionId, controller.signal),
      getCompetitionAroundMe(competitionId, controller.signal),
    ])
      .then(([competition, entry, leaderboard, around]) => {
        if (!controller.signal.aborted)
          setState({ status: "ready", competition, entry, leaderboard, around });
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setState({
            status: "error",
            message:
              failure instanceof Error ? failure.message : "Competition data is unavailable.",
          });
      });
    return () => controller.abort();
  }, [competitionId, version]);
  React.useEffect(() => {
    if (
      state.status !== "ready" ||
      !["ACTIVE", "WAITING_FOR_START", "FINALIZING"].includes(state.competition.status)
    )
      return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [state]);

  async function join() {
    if (joinGuard.current || competitionId.length === 0) return;
    joinGuard.current = true;
    setJoining(true);
    setJoinError(null);
    try {
      joinKey.current ??= crypto.randomUUID();
      await joinCompetition(competitionId, joinKey.current);
      joinKey.current = null;
      reload();
    } catch (failure) {
      setJoinError(
        failure instanceof Error ? failure.message : "Registration could not be completed.",
      );
    } finally {
      joinGuard.current = false;
      setJoining(false);
    }
  }

  if (state.status !== "ready") {
    return (
      <CommerceShell sectionLabel="Competition race control">
        <ContentContainer className="py-8">
          {state.status === "loading" ? (
            <div className="flex min-h-64 items-center justify-center" role="status">
              <Spinner />
              <span className="sr-only">Loading competition</span>
            </div>
          ) : (
            <Alert variant="destructive">
              <RefreshCwIcon aria-hidden="true" />
              <AlertTitle>Competition unavailable</AlertTitle>
              <AlertDescription className="flex items-center justify-between gap-3">
                {state.message}
                <Button variant="outline" onClick={reload}>
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          )}
        </ContentContainer>
      </CommerceShell>
    );
  }

  const { competition, entry, leaderboard } = state;
  const snapshot = competition.rules.snapshot;
  const ranking = object(snapshot["ranking"]);
  const risk = object(snapshot["risk"]);
  const endPolicy = object(snapshot["endPolicy"]);
  const leverage = object(snapshot["leverageByAssetClass"]);
  const symbols = stringList(snapshot["allowedSymbols"]);
  const tieBreakers = stringList(ranking["tieBreakers"]);
  const ownRank =
    entry === null
      ? undefined
      : state.around.entries.find((row) => row.publicEntryId === entry.publicEntryId);
  const registrationOpen =
    competition.status === "REGISTRATION_OPEN" &&
    Date.now() < new Date(competition.registrationClosesAt).getTime();
  return (
    <CommerceShell sectionLabel="Competition race control">
      <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <Link
          to="/app/competitions"
          className="inline-flex w-fit items-center gap-2 text-sm font-semibold text-foreground-secondary hover:text-foreground"
        >
          <ArrowLeftIcon size={16} aria-hidden="true" />
          All competitions
        </Link>
        <PageHeader
          title={competition.title}
          description={competition.description}
          aside={
            <div className="flex items-center gap-2">
              <CompetitionStatus value={competition.status} />
              <Badge variant="outline">{leaderboard.final ? "FINAL RANK" : "LIVE RANK"}</Badge>
            </div>
          }
        />
        {joinError === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>Registration not completed</AlertTitle>
            <AlertDescription>{joinError}</AlertDescription>
          </Alert>
        )}
        <section
          className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
          aria-label="Competition authority summary"
        >
          <CompetitionFact label="Competition ID">
            <span className="font-mono">{competition.publicCompetitionId}</span>
          </CompetitionFact>
          <CompetitionFact label="Start">
            {competitionDate(competition.startsAt ?? competition.scheduledStartAt)}
          </CompetitionFact>
          <CompetitionFact label="Duration">
            {durationLabel(competition.durationSeconds)}
          </CompetitionFact>
          <CompetitionFact label="Real participants">
            <span className="font-mono tabular-nums">
              {competition.capacity.registered} / {competition.capacity.maximum ?? "Unlimited"}
            </span>
          </CompetitionFact>
        </section>
        {entry === null ? (
          <Card className="border-border-strong">
            <CardHeader>
              <CardTitle>Free isolated entry</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col items-start gap-4">
              <p className="max-w-3xl text-sm text-foreground-secondary">
                Server-side eligibility, capacity, email verification, country, account age, and any
                configured KYC requirement are checked atomically. A competition account is created
                only after success.
              </p>
              <Button onClick={() => void join()} disabled={!registrationOpen || joining}>
                {joining
                  ? "Registering…"
                  : registrationOpen
                    ? "Join competition"
                    : "Registration unavailable"}
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card className="border-[var(--prop-venturas-brand)]/40">
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-caption font-semibold text-muted-foreground">
                    MY COMPETITION ENTRY
                  </p>
                  <CardTitle className="mt-1">{entry.publicAlias}</CardTitle>
                </div>
                <CompetitionStatus value={entry.status} />
              </div>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <CompetitionFact label="Entry">
                <span className="font-mono">{entry.publicEntryId}</span>
              </CompetitionFact>
              <CompetitionFact label="Competition account">
                <span className="font-mono">{entry.publicAccountId ?? "Pending activation"}</span>
              </CompetitionFact>
              <CompetitionFact label="Official rank">
                {ownRank === undefined ? "Awaiting projection" : `#${ownRank.rank}`}
              </CompetitionFact>
              <CompetitionFact label="Maximum drawdown">
                <Percent value={entry.maximumDrawdownPercent} />
              </CompetitionFact>
              <div className="sm:col-span-2 lg:col-span-4">
                <Button asChild variant="outline">
                  <Link to={`/app/trading?accountId=${encodeURIComponent(entry.tradingAccountId)}`}>
                    Open normal trading terminal
                    <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
          <Card className="min-w-0">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <CardTitle>Authoritative leaderboard</CardTitle>
                <div className="text-right text-caption text-muted-foreground">
                  <p>Rank version {leaderboard.rankVersion}</p>
                  <p>
                    {leaderboard.freshness === null
                      ? "No projection yet"
                      : `Updated ${competitionDate(leaderboard.freshness)}`}
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-0">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[44rem] text-left text-sm">
                  <thead className="border-y border-border bg-background-secondary text-caption text-muted-foreground">
                    <tr>
                      <th className="px-4 py-3">Rank</th>
                      <th className="px-4 py-3">Trader</th>
                      <th className="px-4 py-3 text-right">Profit</th>
                      <th className="px-4 py-3 text-right">Net P&amp;L</th>
                      <th className="px-4 py-3 text-right">Drawdown</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.entries.slice(0, 10).map((row) => (
                      <tr
                        key={row.publicEntryId}
                        className={`border-b border-border ${row.publicEntryId === entry?.publicEntryId ? "bg-accent" : ""}`}
                      >
                        <td className="px-4 py-3 font-mono font-semibold">#{row.rank}</td>
                        <td className="px-4 py-3">
                          <p className="font-semibold">{row.publicAlias}</p>
                          <p className="text-caption font-mono text-muted-foreground">
                            {row.publicEntryId}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Percent value={row.profitPercent} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Money value={row.netPnl} />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <Percent value={row.maximumDrawdownPercent} />
                        </td>
                        <td className="px-4 py-3">
                          <CompetitionStatus value={row.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {leaderboard.entries.length === 0 ? (
                <p className="p-6 text-sm text-muted-foreground">
                  No authoritative rank projection is available yet.
                </p>
              ) : null}
              <div className="p-4">
                <Button asChild variant="outline">
                  <Link to={`/app/competitions/${competition.id}/leaderboard`}>
                    Open full leaderboard
                    <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Reward map</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {competition.rewards.length === 0 ? (
                <p className="text-sm text-muted-foreground">No configured rewards.</p>
              ) : (
                competition.rewards.map((reward, index) => (
                  <div
                    key={`${reward.rewardType}-${reward.placementFrom}-${index}`}
                    className="rounded-md border border-border p-3"
                  >
                    <p className="text-caption font-semibold text-muted-foreground">
                      {reward.placementFrom === reward.placementTo
                        ? `PLACE ${reward.placementFrom}`
                        : `PLACES ${reward.placementFrom}–${reward.placementTo}`}
                    </p>
                    <p className="mt-1 font-semibold">
                      {rewardDescription(reward.rewardType, reward.config)}
                    </p>
                    <p className="mt-1 text-caption text-muted-foreground">
                      REAL, prize-eligible final entries only
                    </p>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
        <section className="space-y-4" aria-labelledby="competition-rules-title">
          <div>
            <h2 id="competition-rules-title" className="text-xl font-semibold">
              Rules and ranking authority
            </h2>
            <p className="mt-1 text-sm text-foreground-secondary">
              Rule snapshot v{competition.rules.version}. Active rules cannot be silently changed.
            </p>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Trading rules</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <dl className="grid gap-3 sm:grid-cols-2">
                  <CompetitionFact label="Starting balance">
                    <Money value={text(snapshot["startingBalance"], "0")} />
                  </CompetitionFact>
                  <CompetitionFact label="Maximum lot">
                    <span className="font-mono">{text(snapshot["maxLotSize"])}</span>
                  </CompetitionFact>
                  <CompetitionFact label="Open positions">
                    <span className="font-mono">
                      {typeof snapshot["maxOpenPositions"] === "number"
                        ? snapshot["maxOpenPositions"]
                        : "Not configured"}
                    </span>
                  </CompetitionFact>
                  <CompetitionFact label="Hedging">
                    {snapshot["hedgingAllowed"] === true ? "Allowed" : "Not allowed"}
                  </CompetitionFact>
                </dl>
                <Separator />
                <div>
                  <h3 className="text-sm font-semibold">Markets</h3>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {symbols.map((symbol) => (
                      <Badge key={symbol} variant="outline">
                        {symbol}
                      </Badge>
                    ))}
                  </div>
                </div>
                <div>
                  <h3 className="text-sm font-semibold">Leverage by asset class</h3>
                  <dl className="mt-2 grid gap-2 sm:grid-cols-2">
                    {Object.entries(leverage).map(([asset, value]) => (
                      <div
                        key={asset}
                        className="flex justify-between gap-3 rounded border border-border px-3 py-2 text-sm"
                      >
                        <dt>{asset}</dt>
                        <dd className="font-mono">1:{text(value)}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Risk, ranking, and end policy</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <dl className="grid gap-3 sm:grid-cols-2">
                  <CompetitionFact label="Ranking method">
                    {text(ranking["method"]).replaceAll("_", " ")}
                  </CompetitionFact>
                  <CompetitionFact label="Live basis">
                    {text(ranking["liveBasis"]).replaceAll("_", " ")}
                  </CompetitionFact>
                  <CompetitionFact label="Daily loss limit">
                    {risk["maxDailyLossPercent"] === null ? (
                      "Not configured"
                    ) : (
                      <Percent value={text(risk["maxDailyLossPercent"], "0")} />
                    )}
                  </CompetitionFact>
                  <CompetitionFact label="Maximum drawdown">
                    {risk["maxDrawdownPercent"] === null ? (
                      "Not configured"
                    ) : (
                      <Percent value={text(risk["maxDrawdownPercent"], "0")} />
                    )}
                  </CompetitionFact>
                </dl>
                <Alert>
                  <ShieldAlertIcon aria-hidden="true" />
                  <AlertTitle>Breach consequence: disqualification</AlertTitle>
                  <AlertDescription>
                    Daily loss uses broker-day starting balance. Maximum drawdown uses starting
                    balance. Competition risk is independent from challenge and funded rules.
                  </AlertDescription>
                </Alert>
                <div>
                  <h3 className="text-sm font-semibold">Deterministic tie-break order</h3>
                  <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-foreground-secondary">
                    {tieBreakers.map((item) => (
                      <li key={item}>{item.replaceAll("_", " ")}</li>
                    ))}
                  </ol>
                </div>
                <div>
                  <h3 className="text-sm font-semibold">End policy</h3>
                  <p className="mt-1 text-sm text-foreground-secondary">
                    {text(endPolicy["positionHandling"]).replaceAll("_", " ")}; stale prices{" "}
                    {text(endPolicy["stalePricePolicy"]).replaceAll("_", " ").toLowerCase()}.
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>
        </section>
      </ContentContainer>
    </CommerceShell>
  );
}
