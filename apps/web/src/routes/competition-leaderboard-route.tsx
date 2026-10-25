import * as React from "react";
import { ArrowLeftIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import {
  CompetitionFact,
  CompetitionStatus,
  Money,
  Percent,
  competitionDate,
} from "../components/competition-ui";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getCompetition,
  getCompetitionAroundMe,
  getCompetitionEntry,
  getCompetitionLeaderboard,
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

export function CompetitionLeaderboardRoute() {
  const { competitionId = "" } = useParams();
  const [state, setState] = React.useState<State>({ status: "loading" });
  const [query, setQuery] = React.useState("");
  const [afterRank, setAfterRank] = React.useState(0);
  const [previousPages, setPreviousPages] = React.useState<readonly number[]>([]);
  const [version, refresh] = React.useReducer((value: number) => value + 1, 0);
  useDocumentMeta(
    "Competition leaderboard — Prop Venturas",
    "Official server-calculated competition rankings.",
  );
  React.useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      getCompetition(competitionId, controller.signal),
      getCompetitionEntry(competitionId, controller.signal),
      getCompetitionLeaderboard(competitionId, controller.signal, undefined, afterRank),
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
            message: failure instanceof Error ? failure.message : "Leaderboard unavailable.",
          });
      });
    return () => controller.abort();
  }, [competitionId, afterRank, version]);
  React.useEffect(() => {
    if (state.status !== "ready" || state.leaderboard.final) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [state]);
  if (state.status !== "ready") {
    return (
      <CommerceShell sectionLabel="Official leaderboard">
        <ContentContainer className="py-8">
          {state.status === "loading" ? (
            <div className="flex min-h-64 items-center justify-center" role="status">
              <Spinner />
              <span className="sr-only">Loading leaderboard</span>
            </div>
          ) : (
            <Alert variant="destructive">
              <RefreshCwIcon aria-hidden="true" />
              <AlertTitle>Leaderboard unavailable</AlertTitle>
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
          )}
        </ContentContainer>
      </CommerceShell>
    );
  }
  const normalized = query.trim().toLocaleLowerCase();
  const rows =
    normalized.length === 0
      ? state.leaderboard.entries
      : state.leaderboard.entries.filter(
          (row) =>
            row.publicAlias.toLocaleLowerCase().includes(normalized) ||
            row.publicEntryId.toLocaleLowerCase().includes(normalized),
        );
  const own =
    state.entry === null
      ? undefined
      : state.around.entries.find((row) => row.publicEntryId === state.entry?.publicEntryId);
  const lastRank = state.leaderboard.entries.at(-1)?.rank;

  function nextPage() {
    if (
      lastRank === undefined ||
      state.status !== "ready" ||
      state.leaderboard.entries.length < 100
    )
      return;
    setPreviousPages((pages) => [...pages, afterRank]);
    setAfterRank(lastRank);
    setQuery("");
  }

  function previousPage() {
    const previous = previousPages.at(-1);
    if (previous === undefined) return;
    setPreviousPages((pages) => pages.slice(0, -1));
    setAfterRank(previous);
    setQuery("");
  }
  return (
    <CommerceShell sectionLabel="Official leaderboard">
      <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <Link
          to={`/app/competitions/${state.competition.id}`}
          className="inline-flex w-fit items-center gap-2 text-sm font-semibold text-foreground-secondary hover:text-foreground"
        >
          <ArrowLeftIcon size={16} aria-hidden="true" />
          Competition overview
        </Link>
        <PageHeader
          title={`${state.competition.title} leaderboard`}
          description="The server-calculated projection is durable truth. Refresh events never calculate rank in the browser."
          aside={
            <div className="flex items-center gap-2">
              <Badge variant={state.leaderboard.final ? "success" : "outline"}>
                {state.leaderboard.final ? "FINAL" : "LIVE"}
              </Badge>
              <CompetitionStatus value={state.competition.status} />
            </div>
          }
        />
        <section className="grid gap-3 sm:grid-cols-3" aria-label="Leaderboard authority">
          <CompetitionFact label="Rank version">
            <span className="font-mono">{state.leaderboard.rankVersion}</span>
          </CompetitionFact>
          <CompetitionFact label="Last calculated">
            {state.leaderboard.freshness === null
              ? "No projection"
              : competitionDate(state.leaderboard.freshness)}
          </CompetitionFact>
          <CompetitionFact label="Entries shown">
            <span className="font-mono tabular-nums">{state.leaderboard.entries.length}</span>
          </CompetitionFact>
        </section>
        {own === undefined ? null : (
          <Card className="sticky top-20 z-20 border-[var(--prop-venturas-brand)] bg-background shadow-sm">
            <CardHeader className="pb-3">
              <CardTitle className="text-base">
                Your {state.leaderboard.final ? "final" : "live"} position
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-4">
              <CompetitionFact label="Rank">#{own.rank}</CompetitionFact>
              <CompetitionFact label="Profit">
                <Percent value={own.profitPercent} />
              </CompetitionFact>
              <CompetitionFact label="Net P&amp;L">
                <Money value={own.netPnl} />
              </CompetitionFact>
              <CompetitionFact label="Drawdown">
                <Percent value={own.maximumDrawdownPercent} />
              </CompetitionFact>
            </CardContent>
          </Card>
        )}
        {own && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Around your position</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="grid gap-1 text-sm">
                {state.around.entries.map((row) => (
                  <li
                    key={row.publicEntryId}
                    className={`flex justify-between gap-4 rounded-md px-3 py-2 ${row.publicEntryId === own.publicEntryId ? "bg-accent font-semibold" : "bg-background-secondary"}`}
                  >
                    <span>
                      #{row.rank} · {row.publicAlias}
                    </span>
                    <Percent value={row.profitPercent} />
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        )}
        <Card className="min-w-0">
          <CardHeader>
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <CardTitle>Official standings</CardTitle>
                <p className="mt-1 text-sm text-muted-foreground">
                  REAL entries only. Disqualified entries remain visible but cannot receive a prize
                  rank.
                </p>
              </div>
              <label className="relative block w-full sm:w-72">
                <span className="sr-only">Search current page</span>
                <SearchIcon
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  size={16}
                  aria-hidden="true"
                />
                <Input
                  className="pl-9"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search this page"
                />
              </label>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[52rem] text-left text-sm">
                <thead className="border-y border-border bg-background-secondary text-caption text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3">Rank</th>
                    <th className="px-4 py-3">Trader</th>
                    <th className="px-4 py-3 text-right">Score</th>
                    <th className="px-4 py-3 text-right">Profit</th>
                    <th className="px-4 py-3 text-right">Net P&amp;L</th>
                    <th className="px-4 py-3 text-right">Drawdown</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Prize</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.publicEntryId}
                      className={`border-b border-border ${row.publicEntryId === state.entry?.publicEntryId ? "bg-accent" : row.rank <= 3 ? "bg-background-secondary" : ""}`}
                    >
                      <td className="px-4 py-3">
                        <span className="font-mono text-base font-bold">#{row.rank}</span>
                        {row.rank <= 3 ? (
                          <span className="ml-2 text-[0.65rem] font-bold uppercase tracking-wide text-muted-foreground">
                            {state.leaderboard.final ? "Final place" : "Live rank"}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold">{row.publicAlias}</p>
                        <p className="font-mono text-caption text-muted-foreground">
                          {row.publicEntryId}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{row.score}</td>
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
                      <td className="px-4 py-3">
                        {row.prizeEligible && row.prizeRank !== null
                          ? `#${row.prizeRank}`
                          : "Not eligible"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">
                No authorized row matches that search.
              </p>
            ) : null}
            <div className="flex items-center justify-between gap-3 p-4">
              <Button
                variant="outline"
                disabled={previousPages.length === 0}
                onClick={previousPage}
              >
                Previous page
              </Button>
              <span className="text-caption text-muted-foreground">
                {state.leaderboard.entries.length} entries on this page
              </span>
              <Button
                variant="outline"
                disabled={state.leaderboard.entries.length < 100}
                onClick={nextPage}
              >
                Next page
              </Button>
            </div>
          </CardContent>
        </Card>
      </ContentContainer>
    </CommerceShell>
  );
}
