import * as React from "react";
import { ArrowRightIcon, RefreshCwIcon, TrophyIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import {
  CompetitionStatus,
  competitionDate,
  durationLabel,
  rewardDescription,
} from "../components/competition-ui";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { PasswordField } from "../components/password-field";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  listCompetitionAwards,
  listCompetitions,
  requestCompetitionPrizePayout,
  type CompetitionAward,
  type CompetitionSummary,
} from "../lib/competition-api";

type State =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "error"; message: string }>
  | Readonly<{
      status: "ready";
      competitions: readonly CompetitionSummary[];
      awards: readonly CompetitionAward[];
    }>;

function formText(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

function CashPrizeClaim({
  award,
  onComplete,
}: {
  award: CompetitionAward;
  onComplete: () => void;
}) {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const guard = React.useRef(false);
  const key = React.useRef<string | null>(null);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (guard.current) return;
    guard.current = true;
    setPending(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      key.current ??= crypto.randomUUID();
      const asset = form.get("asset") === "BTC" ? "BTC" : "USDT";
      await requestCompetitionPrizePayout(
        {
          awardId: award.id,
          password: formText(form, "password"),
          destination: {
            asset,
            network: formText(form, "network"),
            wallet: formText(form, "wallet"),
            confirmWallet: formText(form, "confirmWallet"),
          },
        },
        key.current,
      );
      key.current = null;
      onComplete();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "The prize payout could not be requested.",
      );
    } finally {
      guard.current = false;
      setPending(false);
    }
  }
  return (
    <details className="rounded-md border border-border bg-background-secondary p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        Submit secure payout destination
      </summary>
      <form className="mt-4 grid gap-3 sm:grid-cols-2" onSubmit={(event) => void submit(event)}>
        <label className="grid gap-1 text-sm font-medium">
          Asset
          <select
            name="asset"
            className="min-h-11 rounded-md border border-input bg-background px-3"
            defaultValue="USDT"
          >
            <option value="USDT">USDT</option>
            <option value="BTC">BTC</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Network
          <Input name="network" defaultValue="TRON_TRC20" minLength={1} maxLength={64} required />
        </label>
        <label className="grid gap-1 text-sm font-medium sm:col-span-2">
          Wallet address
          <Input name="wallet" autoComplete="off" minLength={8} maxLength={256} required />
        </label>
        <label className="grid gap-1 text-sm font-medium sm:col-span-2">
          Confirm wallet address
          <Input name="confirmWallet" autoComplete="off" minLength={8} maxLength={256} required />
        </label>
        <div className="sm:col-span-2">
          <PasswordField
            id={`competition-payout-password-${award.id}`}
            name="password"
            label="Confirm account password"
            autoComplete="current-password"
            required
          />
        </div>
        {error === null ? null : (
          <p role="alert" className="text-sm text-danger sm:col-span-2">
            {error}
          </p>
        )}
        <div className="sm:col-span-2">
          <Button type="submit" disabled={pending}>
            {pending ? "Submitting…" : "Request manual payout review"}
          </Button>
        </div>
      </form>
    </details>
  );
}

export function CompetitionsRoute() {
  useDocumentMeta(
    "Competitions — Prop Venturas",
    "Join free trading competitions and follow official rankings.",
  );
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [filter, setFilter] = React.useState("ALL");
  const [state, setState] = React.useState<State>({ status: "loading" });
  React.useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    void Promise.all([
      listCompetitions(controller.signal),
      listCompetitionAwards(controller.signal),
    ])
      .then(([competitions, awards]) => setState({ status: "ready", competitions, awards }))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted)
          setState({
            status: "error",
            message: failure instanceof Error ? failure.message : "Competitions are unavailable.",
          });
      });
    return () => controller.abort();
  }, [version]);
  const competitions = state.status === "ready" ? state.competitions : [];
  const visible =
    filter === "ALL" ? competitions : competitions.filter((item) => item.status === filter);
  return (
    <CommerceShell sectionLabel="Competition race control">
      <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <PageHeader
          title="Competitions"
          description="Free-entry, isolated simulated accounts. Rankings and transitions are server-authoritative."
          aside={
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground-secondary">
              <span
                className="size-2 rounded-full bg-[var(--prop-venturas-brand)]"
                aria-hidden="true"
              />
              Official Prop Venturas events
            </span>
          }
        />
        {state.status === "loading" ? (
          <div className="flex min-h-48 items-center justify-center" role="status">
            <Spinner />
            <span className="sr-only">Loading competitions</span>
          </div>
        ) : null}
        {state.status === "error" ? (
          <Alert variant="destructive">
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Competition data unavailable</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              {state.message}
              <Button variant="outline" onClick={reload}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {state.status === "ready" ? (
          <>
            <div
              className="flex flex-wrap items-center gap-2"
              aria-label="Competition status filters"
            >
              {["ALL", "REGISTRATION_OPEN", "WAITING_FOR_START", "ACTIVE", "COMPLETED"].map(
                (value) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={filter === value ? "default" : "outline"}
                    onClick={() => setFilter(value)}
                  >
                    {value === "ALL" ? "All" : value.replaceAll("_", " ")}
                  </Button>
                ),
              )}
            </div>
            {visible.length === 0 ? (
              <Card>
                <CardContent className="flex min-h-48 flex-col items-center justify-center gap-3 text-center">
                  <TrophyIcon className="text-muted-foreground" aria-hidden="true" />
                  <p className="font-semibold">No competitions in this view</p>
                  <p className="text-sm text-muted-foreground">
                    No result was fabricated. Try another status.
                  </p>
                </CardContent>
              </Card>
            ) : (
              <section aria-labelledby="competition-grid-title">
                <h2 id="competition-grid-title" className="sr-only">
                  Competition events
                </h2>
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {visible.map((competition) => (
                    <Card
                      key={competition.id}
                      className="flex min-w-0 flex-col border-border-strong"
                    >
                      <CardHeader className="gap-3">
                        <div className="flex items-start justify-between gap-3">
                          <span className="text-caption font-mono text-muted-foreground">
                            {competition.publicCompetitionId}
                          </span>
                          <CompetitionStatus value={competition.status} />
                        </div>
                        <CardTitle asChild>
                          <h3 className="text-xl">{competition.title}</h3>
                        </CardTitle>
                        <p className="line-clamp-2 text-sm text-foreground-secondary">
                          {competition.description}
                        </p>
                      </CardHeader>
                      <CardContent className="grid flex-1 gap-3 text-sm sm:grid-cols-2">
                        <div>
                          <p className="text-caption text-muted-foreground">Start</p>
                          <p className="mt-1 font-medium">
                            {competitionDate(competition.startsAt ?? competition.scheduledStartAt)}
                          </p>
                        </div>
                        <div>
                          <p className="text-caption text-muted-foreground">Duration</p>
                          <p className="mt-1 font-medium">
                            {durationLabel(competition.durationSeconds)}
                          </p>
                        </div>
                        <div>
                          <p className="text-caption text-muted-foreground">Real entries</p>
                          <p className="mt-1 font-mono font-semibold tabular-nums">
                            {competition.capacity.registered} /{" "}
                            {competition.capacity.maximum ?? "Unlimited"}
                          </p>
                        </div>
                        <div>
                          <p className="text-caption text-muted-foreground">Start mode</p>
                          <p className="mt-1 font-medium">
                            {competition.startMode.replaceAll("_", " ")}
                          </p>
                        </div>
                      </CardContent>
                      <CardFooter>
                        <Button asChild className="w-full">
                          <Link to={`/app/competitions/${competition.id}`}>
                            View competition
                            <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                          </Link>
                        </Button>
                      </CardFooter>
                    </Card>
                  ))}
                </div>
              </section>
            )}
            <section className="space-y-4" aria-labelledby="competition-rewards-title">
              <div>
                <h2 id="competition-rewards-title" className="text-xl font-semibold">
                  My official rewards
                </h2>
                <p className="mt-1 text-sm text-foreground-secondary">
                  Awards appear only after final ranking approval.
                </p>
              </div>
              {state.awards.length === 0 ? (
                <p className="rounded-md border border-dashed border-border p-5 text-sm text-muted-foreground">
                  No finalized competition rewards yet.
                </p>
              ) : (
                <div className="grid gap-4 lg:grid-cols-2">
                  {state.awards.map((award) => (
                    <Card key={award.id}>
                      <CardHeader>
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-caption font-mono text-muted-foreground">
                              {award.publicCompetitionId}
                            </p>
                            <CardTitle className="mt-1 text-lg">{award.competitionTitle}</CardTitle>
                          </div>
                          <CompetitionStatus value={award.status} />
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <p className="text-sm">
                          <span className="text-muted-foreground">Placement</span>{" "}
                          <strong>#{award.placement}</strong>
                        </p>
                        <p className="text-sm">
                          <span className="text-muted-foreground">Reward</span>{" "}
                          <strong>
                            {rewardDescription(award.rewardType, award.configuredValue)}
                          </strong>
                        </p>
                        {award.rewardType === "CASH" && award.status === "KYC_REQUIRED" ? (
                          <Alert>
                            <AlertTitle>Competition KYC required</AlertTitle>
                            <AlertDescription>
                              Complete KYC before submitting a payout destination.{" "}
                              <Link className="font-semibold underline" to="/app/kyc">
                                Open KYC
                              </Link>
                            </AlertDescription>
                          </Alert>
                        ) : null}
                        {award.rewardType === "CASH" && award.status === "READY" ? (
                          <CashPrizeClaim award={award} onComplete={reload} />
                        ) : null}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}
      </ContentContainer>
    </CommerceShell>
  );
}
