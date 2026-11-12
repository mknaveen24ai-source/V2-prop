import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CircleGaugeIcon,
  CircleUserRoundIcon,
  FlagIcon,
  HeadphonesIcon,
  Layers3Icon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TargetIcon,
  TrophyIcon,
} from "lucide-react";
import { Link } from "react-router-dom";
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
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Separator } from "@propfirm/ui/components/separator";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import type { ApiClientError } from "../lib/api-client";
import { formatDecimalForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import type {
  CurrentTrader,
  TraderChallengeDetail,
  TraderChallengeSummary,
} from "../lib/trader-api";
import { AccountLifecyclePanel } from "./account-lifecycle-panel";
import { ContentContainer } from "./content-container";
import { PageHeader } from "./page-header";
import { ChallengeTargetGauge } from "./challenge-target-gauge";

export type DashboardResource<T> =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; data: T }>
  | Readonly<{ status: "error"; error: ApiClientError }>;

type BadgeVariant = "default" | "secondary" | "outline" | "success" | "danger" | "warning";

const DATE_FORMATTER = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeZone: "UTC",
});

function statusLabel(status: string): string {
  return status
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function statusVariant(status: string): BadgeVariant {
  if (["ACTIVE", "PASSED", "APPROVE"].includes(status)) return "success";
  if (["FAILED", "EXPIRED", "REJECT"].includes(status)) return "danger";
  if (
    ["PENDING_ACTIVATION", "PENDING", "PENDING_ADMIN_REVIEW", "HELD", "RESET_PENDING"].includes(
      status,
    )
  ) {
    return "warning";
  }
  return "outline";
}

function dateLabel(value: string | null): string {
  if (value === null) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Not available" : DATE_FORMATTER.format(date);
}

function publicAccountLabel(challenge: TraderChallengeSummary): string {
  return challenge.displayId ?? "Pending account assignment";
}

function StatusBadge({ status }: { readonly status: string }) {
  return <Badge variant={statusVariant(status)}>{statusLabel(status)}</Badge>;
}

function SummaryMetric({ label, value }: { readonly label: string; readonly value: number }) {
  return (
    <div className="workspace-kpi flex min-w-0 flex-col gap-2 rounded-xl border border-border/60 bg-card p-5">
      <span className="text-caption text-muted-foreground">{label}</span>
      <data value={value} className="numeric text-3xl font-semibold tracking-[-0.045em]">
        {value}
      </data>
    </div>
  );
}

function Metric({
  label,
  value,
  detail,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-background-secondary p-4">
      <span className="text-caption font-medium text-muted-foreground">{label}</span>
      <span className="numeric overflow-wrap-anywhere text-lg font-semibold tracking-[-0.025em]">
        {value}
      </span>
      {detail === undefined ? null : (
        <span className="text-caption text-foreground-secondary">{detail}</span>
      )}
    </div>
  );
}

function LoadingCard({
  id,
  label,
  rows = 3,
}: {
  readonly id?: string;
  readonly label: string;
  readonly rows?: number;
}) {
  return (
    <Card id={id} aria-label={label} aria-busy="true" className="scroll-mt-28">
      <CardHeader>
        <Skeleton className="h-5 w-36" />
        <Skeleton className="h-4 w-2/3" />
      </CardHeader>
      <CardContent className="grid gap-3">
        {Array.from({ length: rows }, (_, index) => (
          <Skeleton key={index} className="h-16 w-full" />
        ))}
      </CardContent>
    </Card>
  );
}

function ErrorCard({
  id,
  title,
  error,
  onRetry,
}: {
  readonly id?: string;
  readonly title: string;
  readonly error: ApiClientError;
  readonly onRetry: () => void;
}) {
  const unauthorized = error.status === 401;
  return (
    <Card id={id} className="scroll-mt-28">
      <CardHeader>
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
        <CardDescription>
          {unauthorized
            ? "Your authenticated session could not access this dashboard data."
            : error.status === 0
              ? "Prop Venturas could not reach the dashboard service."
              : "This dashboard data is temporarily unavailable."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Alert>
          <AlertTriangleIcon aria-hidden="true" />
          <AlertTitle>{unauthorized ? "Sign-in required" : "Data not loaded"}</AlertTitle>
          <AlertDescription>
            {unauthorized
              ? "Sign in again to restore access, or retry if the session was just refreshed."
              : "No account values were substituted. Retry when the service is available."}
          </AlertDescription>
        </Alert>
      </CardContent>
      <CardFooter className="flex-wrap">
        <Button type="button" variant="outline" onClick={onRetry}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
          Retry
        </Button>
        {unauthorized ? (
          <Button asChild>
            <Link to="/login">Return to sign in</Link>
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  );
}

export function DashboardSkeleton() {
  return (
    <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
      <div className="flex flex-col gap-3" aria-label="Loading trader dashboard" aria-busy="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-5 w-full max-w-xl" />
      </div>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
        <LoadingCard label="Loading challenge overview" rows={4} />
        <LoadingCard label="Loading account overview" rows={4} />
      </div>
      <LoadingCard label="Loading risk summary" rows={2} />
    </ContentContainer>
  );
}

export function SessionErrorState({
  error,
  onRetry,
}: {
  readonly error: ApiClientError;
  readonly onRetry: () => void;
}) {
  return (
    <ContentContainer className="py-8 sm:py-12">
      <div className="mx-auto max-w-2xl">
        <ErrorCard title="Dashboard unavailable" error={error} onRetry={onRetry} />
      </div>
    </ContentContainer>
  );
}

function ChallengeOverview({ challenge }: { readonly challenge: TraderChallengeDetail }) {
  const progress = challenge.progressSummary;
  return (
    <Card
      id="challenge-overview"
      className="workspace-feature-card scroll-mt-28 border-border-strong"
    >
      <CardHeader>
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-background-secondary text-metallic">
            <TrophyIcon aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <CardTitle asChild>
              <h2>One-step challenge</h2>
            </CardTitle>
            <CardDescription>
              Phase {challenge.currentPhase} · Product version {challenge.productVersion}
            </CardDescription>
          </div>
        </div>
        <CardAction>
          <StatusBadge status={challenge.status} />
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="dashboard-context-band">
          <div className="min-w-0">
            <p className="text-caption font-medium text-muted-foreground">Public account ID</p>
            <p
              className="numeric mt-1 truncate text-xl font-semibold"
              title={publicAccountLabel(challenge)}
            >
              <bdi>{publicAccountLabel(challenge)}</bdi>
            </p>
          </div>
          <div className="shrink-0 text-right">
            <p className="text-caption font-medium text-muted-foreground">Account size</p>
            <p className="numeric mt-1 text-lg font-semibold">
              {formatDecimalForDisplay(challenge.accountSize)}
            </p>
          </div>
        </div>

        {progress === null ? (
          <Empty className="min-h-48">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <TargetIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No current challenge progress</EmptyTitle>
              <EmptyDescription>
                This challenge does not yet expose a current attempt or progress summary.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="grid items-stretch gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,0.9fr)]">
            <div className="grid gap-3">
              <Metric
                label="Current equity"
                value={formatDecimalForDisplay(progress.target.currentEquity)}
                detail={
                  progress.target.reached
                    ? "Profit target reached"
                    : "Working toward your profit target"
                }
              />
              <Metric
                label="Target equity"
                value={formatDecimalForDisplay(progress.target.targetEquity)}
                detail={`${formatPercentDecimal(progress.target.requiredPercent)} target · Realized net profit ${formatDecimalForDisplay(progress.target.currentNetProfit)}`}
              />
            </div>
            <ChallengeTargetGauge
              currentNetProfit={progress.target.currentNetProfit}
              requiredNetProfit={progress.target.requiredNetProfit}
              reached={progress.target.reached}
            />
          </div>
        )}

        <div>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-sm font-semibold">Challenge phases</h3>
            <span className="text-caption text-muted-foreground">
              {challenge.phases.length} {challenge.phases.length === 1 ? "phase" : "phases"}
            </span>
          </div>
          <ol className="grid gap-2">
            {challenge.phases.map((phase) => (
              <li
                key={phase.id}
                className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-3 rounded-md border border-border bg-background-secondary p-3"
              >
                <span
                  aria-hidden="true"
                  className="numeric flex size-9 items-center justify-center rounded-md border border-border-strong text-sm font-semibold text-foreground-secondary"
                >
                  {phase.phase}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">Phase {phase.phase}</span>
                  <span className="block truncate text-caption text-muted-foreground">
                    {formatPercentDecimal(phase.profitTargetPercent)} profit target
                  </span>
                </span>
                <StatusBadge status={phase.status} />
              </li>
            ))}
          </ol>
        </div>
      </CardContent>
      <Separator />
      <CardFooter className="flex-wrap justify-between">
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">Review: {statusLabel(challenge.reviewStatus.status)}</Badge>
          {challenge.resetAvailability.activeOrderStatus === null ? null : (
            <Badge variant="warning">
              Reset: {statusLabel(challenge.resetAvailability.activeOrderStatus)}
            </Badge>
          )}
        </div>
        <span className="text-caption text-muted-foreground">
          Created {dateLabel(challenge.createdAt)}
        </span>
      </CardFooter>
    </Card>
  );
}

function AccountOverview({ challenge }: { readonly challenge: TraderChallengeDetail }) {
  const progress = challenge.progressSummary;
  const equity = progress?.target.currentEquity;
  return (
    <Card id="accounts" className="workspace-chart-card scroll-mt-28">
      <CardHeader>
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-background-secondary text-metallic">
            <CircleUserRoundIcon aria-hidden="true" />
          </span>
          <div>
            <CardTitle asChild>
              <h2>Account overview</h2>
            </CardTitle>
            <CardDescription>Your selected challenge account</CardDescription>
          </div>
        </div>
        {progress === null ? null : (
          <CardAction>
            <StatusBadge status={progress.status} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {progress === null ? (
          <Empty className="min-h-64">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CircleGaugeIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No current account metrics</EmptyTitle>
              <EmptyDescription>
                Account metrics appear when the selected challenge has a current attempt.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <div>
              <p className="text-caption font-medium text-muted-foreground">Public account ID</p>
              <p className="numeric mt-1 overflow-wrap-anywhere text-2xl font-semibold tracking-[-0.035em]">
                <bdi>{progress.displayId}</bdi>
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
              <Metric label="Account size" value={formatDecimalForDisplay(challenge.accountSize)} />
              {equity === undefined ? null : (
                <Metric label="Equity" value={formatDecimalForDisplay(equity)} />
              )}
              <Metric label="Started" value={dateLabel(progress.startedAt)} />
              {progress.evaluationDurationUnlimited === true ? (
                <>
                  <Metric label="Evaluation Duration" value="No maximum" />
                  <p className="text-caption text-muted-foreground">
                    No maximum time limit. Keep your weekly subscription active to continue trading.
                  </p>
                </>
              ) : (
                <Metric label="Deadline" value={dateLabel(progress.deadlineAt)} />
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** Dashboard strip: both account clocks for the selected challenge's account. */
function LifecycleStrip({ challenge }: { readonly challenge: TraderChallengeDetail }) {
  const progress = challenge.progressSummary;
  if (progress === null) return null;
  return <AccountLifecyclePanel publicAccountId={progress.displayId} variant="compact" />;
}

function RiskFact({
  label,
  value,
  detail,
  icon: Icon,
}: {
  readonly label: string;
  readonly value: string;
  readonly detail: string;
  readonly icon: typeof ShieldCheckIcon;
}) {
  return (
    <div className="risk-fact">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground-secondary">
        <Icon aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="block text-caption font-medium text-muted-foreground">{label}</span>
        <span className="numeric mt-1 block overflow-wrap-anywhere text-base font-semibold">
          {value}
        </span>
        <span className="mt-1 block text-caption text-foreground-secondary">{detail}</span>
      </span>
    </div>
  );
}

function RiskSummary({ challenge }: { readonly challenge: TraderChallengeDetail }) {
  const progress = challenge.progressSummary;
  if (progress === null) {
    return (
      <Card id="risk-summary" className="scroll-mt-28">
        <CardHeader>
          <CardTitle asChild>
            <h2>Risk summary</h2>
          </CardTitle>
          <CardDescription>No current risk metrics are exposed for this challenge.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card id="risk-summary" className="risk-envelope scroll-mt-28">
      <CardHeader>
        <div className="flex items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-background-secondary text-metallic">
            <ShieldCheckIcon aria-hidden="true" />
          </span>
          <div>
            <CardTitle asChild>
              <h2>Risk envelope</h2>
            </CardTitle>
            <CardDescription>
              Current risk rules and remaining buffers for this account.
            </CardDescription>
          </div>
        </div>
        <CardAction>
          <Badge variant={progress.completion.eligibleForAdminReview ? "success" : "outline"}>
            {progress.completion.eligibleForAdminReview ? "Review eligible" : "In progress"}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {progress.dailyLoss === null ? null : (
          <RiskFact
            icon={ShieldCheckIcon}
            label="Daily loss buffer"
            value={formatDecimalForDisplay(progress.dailyLoss.remainingBuffer)}
            detail={`Floor ${formatDecimalForDisplay(
              progress.dailyLoss.floor,
            )} · Reference ${formatDecimalForDisplay(progress.dailyLoss.reference)} · ${
              progress.dailyLoss.brokerDay === null
                ? "Trading day not available"
                : `${progress.qualification === null ? "Broker day" : "UTC day"} ${progress.dailyLoss.brokerDay}`
            }`}
          />
        )}
        {progress.maximumDrawdown === null ? null : (
          <RiskFact
            icon={Layers3Icon}
            label="Maximum drawdown buffer"
            value={formatDecimalForDisplay(progress.maximumDrawdown.remainingBuffer)}
            detail={`Floor ${formatDecimalForDisplay(
              progress.maximumDrawdown.floor,
            )} · Reference ${formatDecimalForDisplay(progress.maximumDrawdown.reference)} · ${
              progress.maximumDrawdown.type === null
                ? "Drawdown type not available"
                : statusLabel(progress.maximumDrawdown.type)
            }`}
          />
        )}
        <RiskFact
          icon={TargetIcon}
          label="Consistency"
          value={
            progress.consistency.currentPercent === null
              ? "Not available"
              : formatPercentDecimal(progress.consistency.currentPercent)
          }
          detail={`${progress.consistency.requiredMaximumPercent === null ? "No consistency cap" : `Maximum ${formatPercentDecimal(progress.consistency.requiredMaximumPercent)}`} · ${
            progress.consistency.compliant === null
              ? "Status unavailable"
              : progress.consistency.compliant
                ? "Compliant"
                : "Above limit"
          }`}
        />
        {progress.qualification === null ? (
          <RiskFact
            icon={FlagIcon}
            label="Scalping contribution"
            value={
              progress.scalping.currentPercent === null
                ? "Not available"
                : formatPercentDecimal(progress.scalping.currentPercent)
            }
            detail={`Maximum ${formatPercentDecimal(
              progress.scalping.requiredMaximumPercent,
            )} · ${progress.scalping.completionHold ? "Completion hold" : "No completion hold"}`}
          />
        ) : null}
      </CardContent>
      <Separator />
      <CardFooter className="flex-wrap justify-between">
        <span className="text-sm text-foreground-secondary">
          Risk warnings: <strong className="numeric text-foreground">{progress.warnings}</strong>
        </span>
        {progress.completion.holdReasons.length === 0 ? (
          <span className="text-caption text-muted-foreground">No completion holds reported</span>
        ) : (
          <span className="text-caption text-warning-text">
            {progress.completion.holdReasons.map(statusLabel).join(", ")}
          </span>
        )}
      </CardFooter>
    </Card>
  );
}

function QualificationSummary({ challenge }: { readonly challenge: TraderChallengeDetail }) {
  const qualification = challenge.progressSummary?.qualification;
  if (qualification === null || qualification === undefined) return null;
  const items = [
    ["Trading days", qualification.tradingDays, qualification.minimumTradingDays],
    ["Profitable days", qualification.profitableDays, qualification.requiredProfitableDays],
    ["Green days", qualification.greenDays, qualification.requiredGreenDays],
    ["Profitable weeks", qualification.profitableWeeks, qualification.requiredProfitableWeeks],
    ["Journey days", qualification.journeyTradingDays, qualification.journeyMinimumTradingDays],
  ] as const;
  return (
    <Card id="qualification" className="scroll-mt-28">
      <CardHeader>
        <CardTitle asChild>
          <h2>Qualification progress</h2>
        </CardTitle>
        <CardDescription>
          Current closed-trade metrics against the purchased model rule.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map(([label, actual, required]) => (
          <Metric
            key={label}
            label={label}
            value={`${actual} / ${required}`}
            detail={actual >= required ? "Requirement met" : "More progress required"}
          />
        ))}
        {qualification.precisionScore === null ? null : (
          <Metric
            label="Precision score"
            value={`${qualification.precisionScore} / 100`}
            detail="All 100 points are required"
          />
        )}
      </CardContent>
    </Card>
  );
}

function ChallengeCollection({
  challenges,
  selectedChallengeId,
  onSelect,
}: {
  readonly challenges: readonly TraderChallengeSummary[];
  readonly selectedChallengeId: string;
  readonly onSelect: (challengeId: string) => void;
}) {
  return (
    <Card id="challenges" className="scroll-mt-28">
      <CardHeader>
        <CardTitle asChild>
          <h2>Challenge overview</h2>
        </CardTitle>
        <CardDescription>
          Select a challenge to update the account and risk context displayed above.
        </CardDescription>
        <CardAction>
          <Badge variant="outline">
            {challenges.length} {challenges.length === 1 ? "challenge" : "challenges"}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <ul className="grid gap-3 lg:grid-cols-2">
          {challenges.map((challenge) => {
            const selected = challenge.id === selectedChallengeId;
            return (
              <li
                key={challenge.id}
                className="flex min-w-0 flex-col gap-4 rounded-md border border-border bg-background-secondary p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">One-step</span>
                    <StatusBadge status={challenge.status} />
                  </div>
                  <p className="numeric mt-2 truncate text-sm text-foreground-secondary">
                    <bdi>{publicAccountLabel(challenge)}</bdi>
                  </p>
                  <p className="mt-1 text-caption text-muted-foreground">
                    Phase {challenge.currentPhase} ·{" "}
                    {formatDecimalForDisplay(challenge.accountSize)}
                  </p>
                </div>
                {selected ? (
                  <Badge variant="secondary">Current context</Badge>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 sm:min-h-10"
                    onClick={() => onSelect(challenge.id)}
                  >
                    View context
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

function EmptyDashboard({ tradingAccountCount }: { readonly tradingAccountCount: number }) {
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card id="challenges" className="scroll-mt-28">
        <CardContent>
          <Empty className="min-h-72">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <TrophyIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No challenges yet</EmptyTitle>
              <EmptyDescription>
                Explore the current challenge catalog when you are ready to begin.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button asChild>
                <Link to="/app/challenges">
                  Explore challenges
                  <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
              </Button>
            </EmptyContent>
          </Empty>
        </CardContent>
      </Card>
      <Card id="accounts" className="scroll-mt-28">
        <CardContent>
          <Empty className="min-h-72">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <CircleUserRoundIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>
                {tradingAccountCount === 0
                  ? "No trading accounts"
                  : "No challenge-linked account details"}
              </EmptyTitle>
              <EmptyDescription>
                {tradingAccountCount === 0
                  ? "Account details will appear after a challenge creates an account context."
                  : "Choose a challenge to see its linked account details when they become available."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </CardContent>
      </Card>
    </div>
  );
}

function DashboardActions() {
  return (
    <div className="flex flex-wrap gap-2" aria-label="Dashboard quick actions">
      <Button asChild variant="secondary" size="sm" className="min-h-11 sm:min-h-10">
        <a href="#challenges">
          <TrophyIcon data-icon="inline-start" aria-hidden="true" />
          View challenges
        </a>
      </Button>
      <Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-10">
        <a href="#accounts">
          <CircleGaugeIcon data-icon="inline-start" aria-hidden="true" />
          View account
        </a>
      </Button>
      <Button asChild variant="ghost" size="sm" className="min-h-11 sm:min-h-10">
        <Link to="/app/support">
          <HeadphonesIcon data-icon="inline-start" aria-hidden="true" />
          Support
        </Link>
      </Button>
    </div>
  );
}

export function TraderDashboard({
  trader,
  challenges,
  detail,
  selectedChallengeId,
  onSelectChallenge,
  onRetryChallenges,
  onRetryDetail,
}: {
  readonly trader: CurrentTrader;
  readonly challenges: DashboardResource<readonly TraderChallengeSummary[]>;
  readonly detail: DashboardResource<TraderChallengeDetail>;
  readonly selectedChallengeId: string | null;
  readonly onSelectChallenge: (challengeId: string) => void;
  readonly onRetryChallenges: () => void;
  readonly onRetryDetail: () => void;
}) {
  const traderName = trader.profile?.firstName ?? null;
  return (
    <ContentContainer className="dashboard-canvas flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
      <div className="workspace-page-header">
        <PageHeader
          title="Trader dashboard"
          description={
            traderName === null
              ? "Your next milestone starts here. Review your accounts and trading objectives."
              : `Welcome back, ${traderName}. Keep your next milestone in sight.`
          }
          aside={<StatusBadge status={trader.status} />}
        />
      </div>

      <section aria-label="Trader summary" className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
          <SummaryMetric label="Trading accounts" value={trader.accountSummary.tradingAccounts} />
          <SummaryMetric label="Active challenges" value={trader.accountSummary.activeChallenges} />
          <SummaryMetric label="Funded accounts" value={trader.accountSummary.fundedAccounts} />
          <SummaryMetric label="Open support" value={trader.accountSummary.openSupportTickets} />
        </div>
        <div className="flex justify-end">
          <DashboardActions />
        </div>
      </section>

      {challenges.status === "loading" ? (
        <>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
            <LoadingCard id="challenges" label="Loading challenge overview" rows={4} />
            <LoadingCard id="accounts" label="Loading account overview" rows={4} />
          </div>
          <LoadingCard label="Loading risk summary" rows={2} />
        </>
      ) : challenges.status === "error" ? (
        <div className="grid gap-5 lg:grid-cols-2">
          <ErrorCard
            id="challenges"
            title="Challenge data unavailable"
            error={challenges.error}
            onRetry={onRetryChallenges}
          />
          <ErrorCard
            id="accounts"
            title="Account data unavailable"
            error={challenges.error}
            onRetry={onRetryChallenges}
          />
        </div>
      ) : challenges.data.length === 0 ? (
        <EmptyDashboard tradingAccountCount={trader.accountSummary.tradingAccounts} />
      ) : detail.status === "loading" || selectedChallengeId === null ? (
        <>
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
            <LoadingCard label="Loading challenge overview" rows={4} />
            <LoadingCard id="accounts" label="Loading account overview" rows={4} />
          </div>
          <LoadingCard label="Loading risk summary" rows={2} />
          <ChallengeCollection
            challenges={challenges.data}
            selectedChallengeId={selectedChallengeId ?? ""}
            onSelect={onSelectChallenge}
          />
        </>
      ) : detail.status === "error" ? (
        <>
          <div className="grid gap-5 lg:grid-cols-2">
            <ErrorCard
              title="Challenge details unavailable"
              error={detail.error}
              onRetry={onRetryDetail}
            />
            <ErrorCard
              id="accounts"
              title="Account details unavailable"
              error={detail.error}
              onRetry={onRetryDetail}
            />
          </div>
          <ChallengeCollection
            challenges={challenges.data}
            selectedChallengeId={selectedChallengeId}
            onSelect={onSelectChallenge}
          />
        </>
      ) : (
        <>
          <div className="dashboard-enter grid gap-5 xl:grid-cols-[minmax(0,1.35fr)_minmax(20rem,0.65fr)]">
            <ChallengeOverview challenge={detail.data} />
            <AccountOverview challenge={detail.data} />
          </div>
          <LifecycleStrip challenge={detail.data} />
          <RiskSummary challenge={detail.data} />
          <QualificationSummary challenge={detail.data} />
          <ChallengeCollection
            challenges={challenges.data}
            selectedChallengeId={selectedChallengeId}
            onSelect={onSelectChallenge}
          />
        </>
      )}
    </ContentContainer>
  );
}
