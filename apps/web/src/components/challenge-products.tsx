import { useEffect, useState } from "react";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { Link } from "react-router-dom";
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
import { ToggleGroup, ToggleGroupItem } from "@propfirm/ui/components/toggle-group";
import { ApiClientError } from "../lib/api-client";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import { requestErrorMessage } from "../lib/form-utils";
import { listChallengeProducts, type ChallengeProduct } from "../lib/public-api";

type ChallengeProductsState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; products: readonly ChallengeProduct[] }>
  | Readonly<{ status: "error"; message: string }>;

type StepFilter = "ALL" | ChallengeProduct["model"];
type SizeFilter = "ALL" | "10000" | "25000" | "50000" | "100000" | "200000";

const STEP_FILTERS = [
  { value: "ALL", label: "One-step only" },
  { value: "ONE_STEP", label: "1 step" },
] as const satisfies readonly Readonly<{ value: StepFilter; label: string }>[];

const SIZE_FILTERS = [
  { value: "ALL", label: "All sizes" },
  { value: "10000", label: "$10K" },
  { value: "25000", label: "$25K" },
  { value: "50000", label: "$50K" },
  { value: "100000", label: "$100K" },
  { value: "200000", label: "$200K" },
] as const satisfies readonly Readonly<{ value: SizeFilter; label: string }>[];

function stepLabel(model: ChallengeProduct["model"]): string {
  if (model === "ONE_STEP") return "1 step";
  return "Historical evaluation";
}

function wholeAccountSize(value: string): string | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (match === null || (match[2] !== undefined && /[1-9]/.test(match[2]))) return null;
  return (match[1] ?? "0").replace(/^0+(?=\d)/, "");
}

function matchesSize(product: ChallengeProduct, filter: SizeFilter): boolean {
  return filter === "ALL" || wholeAccountSize(product.accountSize) === filter;
}

type AvailabilityPresentation = Readonly<{
  label: string;
  variant: "success" | "warning" | "danger" | "info" | "outline";
  unavailable: boolean;
}>;

function availabilityPresentation(
  inventory: ChallengeProduct["inventory"],
): AvailabilityPresentation {
  if (inventory.mode === "CONFIGURATION_ERROR") {
    return { label: "Temporarily unavailable", variant: "danger", unavailable: true };
  }
  if (inventory.mode === "UNAVAILABLE") {
    return { label: "Unavailable", variant: "outline", unavailable: true };
  }
  if (inventory.soldOut) {
    return { label: "Sold out", variant: "danger", unavailable: true };
  }
  if (inventory.mode === "UNLIMITED") {
    return { label: "Accounts available", variant: "success", unavailable: false };
  }
  if (inventory.availableQuantity === null) {
    return { label: "Unavailable", variant: "danger", unavailable: true };
  }
  if (inventory.availableQuantity <= 0) {
    return { label: "Sold out", variant: "danger", unavailable: true };
  }
  if (inventory.lowStock) {
    return {
      label: `Only ${inventory.availableQuantity} left`,
      variant: "warning",
      unavailable: false,
    };
  }
  return { label: "Limited availability", variant: "info", unavailable: false };
}

function dayCount(value: number): string {
  return `${value} ${value === 1 ? "day" : "days"}`;
}

function phaseTime(product: ChallengeProduct): string {
  return product.phaseDurationDays === null ? "Open" : dayCount(product.phaseDurationDays);
}

function consistencyRule(product: ChallengeProduct): string {
  if (product.consistencyPercent !== undefined && product.consistencyPercent !== null) {
    return `≤ ${formatPercentDecimal(product.consistencyPercent)}`;
  }
  if (product.qualification?.specialRuleType === "PRECISION_SCORE") return "Score based";
  return product.consistencyPercent === null ? "Not required" : "Not provided";
}

function phaseDayRequirement(phase: ChallengeProduct["phases"][number]): string | null | undefined {
  const requirements: string[] = [];

  if (phase.requiredGreenDays !== undefined && phase.requiredGreenDays > 0) {
    requirements.push(
      `${phase.requiredGreenDays} green days${
        phase.qualifyingDayPercent === undefined || phase.qualifyingDayPercent === null
          ? ""
          : ` at ≥ ${formatPercentDecimal(phase.qualifyingDayPercent)}`
      }`,
    );
  }

  if (phase.requiredProfitableDays !== undefined && phase.requiredProfitableDays > 0) {
    const qualifying =
      phase.requiredGreenDays === 0 &&
      phase.qualifyingDayPercent !== undefined &&
      phase.qualifyingDayPercent !== null;
    requirements.push(
      qualifying
        ? `${phase.requiredProfitableDays} qualifying days at ≥ ${formatPercentDecimal(
            phase.qualifyingDayPercent,
          )}`
        : `${phase.requiredProfitableDays} profitable days`,
    );
  }

  if (phase.requiredProfitableWeeks !== undefined && phase.requiredProfitableWeeks > 0) {
    requirements.push(
      `${phase.requiredProfitableWeeks} profitable weeks${
        phase.qualifyingWeekPercent === undefined || phase.qualifyingWeekPercent === null
          ? ""
          : ` at ≥ ${formatPercentDecimal(phase.qualifyingWeekPercent)}`
      }`,
    );
  }

  if (requirements.length > 0) return requirements.join(" · ");
  const hasBackendDayRules =
    phase.requiredGreenDays !== undefined &&
    phase.requiredProfitableDays !== undefined &&
    phase.requiredProfitableWeeks !== undefined;
  return hasBackendDayRules ? null : undefined;
}

function specialQualificationRules(product: ChallengeProduct): readonly string[] {
  const qualification = product.qualification;
  if (qualification === undefined || qualification.specialRuleType === "NONE") return [];

  if (qualification.specialRuleType === "AXIS_IDEA_RISK") {
    return qualification.axisMaxCombinedPlannedRiskPercent === null
      ? []
      : [
          `Combined planned risk per idea ≤ ${formatPercentDecimal(
            qualification.axisMaxCombinedPlannedRiskPercent,
          )}`,
        ];
  }

  return [
    qualification.precisionRequiredScore === null
      ? null
      : `${qualification.precisionRequiredScore}/100 qualification score`,
    qualification.precisionAveragePlannedRiskPercent === null
      ? null
      : `Average planned risk ≤ ${formatPercentDecimal(
          qualification.precisionAveragePlannedRiskPercent,
        )}`,
    qualification.precisionMaxBestDayPercent === null
      ? null
      : `Best day ≤ ${formatPercentDecimal(qualification.precisionMaxBestDayPercent)} of profit`,
    qualification.precisionMaxSingleDayLossPercent === null
      ? null
      : `Single-day loss cap ${formatPercentDecimal(
          qualification.precisionMaxSingleDayLossPercent,
        )}`,
  ].filter((rule): rule is string => rule !== null);
}

function TradingConditions({ product }: { readonly product: ChallengeProduct }) {
  const specialRules = specialQualificationRules(product);
  const permissionEntries =
    product.permissions === undefined
      ? []
      : ([
          ["EA / bots", product.permissions.eaBotsAllowed],
          ["Scalping", product.permissions.scalpingAllowed],
          ["Swing trading", product.permissions.swingAllowed],
          ["Overnight holding", product.permissions.overnightAllowed],
          ["Weekend trading", false],
          ["Copy trading", product.permissions.copyTradingAllowed],
        ] satisfies readonly (readonly [string, boolean])[]);
  const allowed = permissionEntries.filter(([, permitted]) => permitted).map(([label]) => label);
  const restricted = permissionEntries
    .filter(([, permitted]) => !permitted)
    .map(([label]) => label);

  if (
    product.permissions === undefined &&
    product.news === undefined &&
    product.qualification === undefined
  ) {
    return null;
  }

  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 text-caption font-semibold text-foreground-secondary [&::-webkit-details-marker]:hidden">
        All trading conditions
        <ChevronDownIcon className="size-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="mt-3 flex flex-col gap-3 text-caption text-muted-foreground">
        {product.permissions === undefined ? null : (
          <div className="flex flex-col gap-1.5">
            <p>
              <span className="font-semibold text-foreground-secondary">Allowed: </span>
              {allowed.length > 0 ? allowed.join(", ") : "None"}
            </p>
            {restricted.length > 0 ? (
              <p>
                <span className="font-semibold text-foreground-secondary">Not allowed: </span>
                {restricted.join(", ")}
              </p>
            ) : null}
            <p>
              <span className="font-semibold text-foreground-secondary">Open positions: </span>
              {product.permissions.maximumOpenPositions === null
                ? "No fixed limit"
                : `${product.permissions.maximumOpenPositions} maximum`}
            </p>
          </div>
        )}

        {product.news === undefined ? null : (
          <p>
            <span className="font-semibold text-foreground-secondary">High-impact news: </span>
            {product.news.windowMinutes} min before/after via Forex Factory; breach after{" "}
            {product.news.strikeLimit} {product.news.strikeLimit === 1 ? "strike" : "strikes"}.
          </p>
        )}

        {product.qualification === undefined ? null : specialRules.length > 0 ? (
          <div>
            <p className="font-semibold text-foreground-secondary">Special qualification</p>
            <ul className="mt-1 list-disc pl-4">
              {specialRules.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p>
            <span className="font-semibold text-foreground-secondary">Special qualification: </span>
            No additional score or planned-risk gate.
          </p>
        )}
      </div>
    </details>
  );
}

function ChallengeProductCard({ product }: { readonly product: ChallengeProduct }) {
  const availability = availabilityPresentation(product.inventory);
  const phaseRules = product.phases.map((phase) => ({
    phase,
    dayRequirement: phaseDayRequirement(phase),
  }));
  const firstDayRequirement = phaseRules[0]?.dayRequirement;
  const hasSharedDayRequirement =
    firstDayRequirement !== undefined &&
    phaseRules.every(({ dayRequirement }) => dayRequirement === firstDayRequirement);
  const modelReference =
    product.modelNumber > 0
      ? `Model ${String(product.modelNumber).padStart(2, "0")}`
      : "Challenge model";

  return (
    <Card className="h-full gap-3 overflow-hidden py-4">
      <CardHeader className="gap-1.5 px-4">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <CardDescription className="flex min-w-0 items-center gap-2 text-caption leading-none">
            <span>{modelReference}</span>
            <Badge variant="outline">{stepLabel(product.model)}</Badge>
          </CardDescription>
          <Badge variant={availability.variant}>{availability.label}</Badge>
        </div>
        <CardTitle asChild>
          <h3>{product.modelName}</h3>
        </CardTitle>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-3 px-4">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 rounded-md bg-background-secondary p-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-caption font-medium text-muted-foreground">Account size</span>
            <strong className="numeric overflow-wrap-anywhere text-xl tracking-[-0.03em]">
              {formatCurrencyForDisplay(product.accountSize, product.currency)}
            </strong>
          </div>
          <div className="flex flex-col items-end gap-0.5 text-right">
            <span className="text-caption text-muted-foreground">Weekly fee</span>
            <strong className="numeric text-sm">
              {formatCurrencyForDisplay(product.basePrice, product.currency)}
            </strong>
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-caption text-muted-foreground">Daily loss</dt>
            <dd className="numeric shrink-0 text-sm font-semibold">
              {formatPercentDecimal(product.dailyLossPercent)}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-caption text-muted-foreground">Max drawdown</dt>
            <dd className="numeric shrink-0 text-sm font-semibold">
              {formatPercentDecimal(product.maxDrawdownPercent)} trailing · no lock
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-caption text-muted-foreground">Consistency</dt>
            <dd className="numeric shrink-0 text-sm font-semibold">{consistencyRule(product)}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt className="text-caption text-muted-foreground">Evaluation deadline</dt>
            <dd className="numeric shrink-0 text-sm font-semibold">{phaseTime(product)}</dd>
          </div>
        </dl>

        <Separator />

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-4">
            <p className="text-caption font-semibold text-foreground-secondary">Evaluation rules</p>
            <span className="text-caption text-muted-foreground">One evaluation</span>
          </div>
          <ol
            className="divide-y divide-border rounded-md border border-border"
            aria-label={`${product.modelName} evaluation rules`}
          >
            {phaseRules.map(({ phase, dayRequirement }) => (
              <li key={phase.phase} className="p-2.5">
                <div className="grid grid-cols-4 gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-caption text-muted-foreground">Evaluation</span>
                    <strong className="numeric text-sm">{phase.phase}</strong>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-caption text-muted-foreground">Target</span>
                    <strong className="numeric text-sm">
                      {formatPercentDecimal(phase.profitTargetPercent)}
                    </strong>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-caption text-muted-foreground">Max time</span>
                    <strong className="numeric text-sm">{phaseTime(product)}</strong>
                  </div>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-caption text-muted-foreground">Min days</span>
                    <strong className="numeric text-sm">
                      {phase.minimumTradingDays === undefined
                        ? "—"
                        : phase.minimumTradingDays === 0
                          ? "None"
                          : phase.minimumTradingDays}
                    </strong>
                  </div>
                </div>
                {!hasSharedDayRequirement && typeof dayRequirement === "string" ? (
                  <p className="mt-2 text-caption text-muted-foreground">{dayRequirement}</p>
                ) : !hasSharedDayRequirement && dayRequirement === null ? (
                  <p className="mt-2 text-caption text-muted-foreground">No day-count gate</p>
                ) : null}
              </li>
            ))}
          </ol>
          <dl className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-caption text-muted-foreground">
            {hasSharedDayRequirement ? (
              <div className="flex items-baseline gap-2">
                <dt>Day-count gate</dt>
                <dd className="font-semibold text-foreground-secondary">
                  {firstDayRequirement === null
                    ? "None"
                    : `${firstDayRequirement}${product.phases.length > 1 ? " / phase" : ""}`}
                </dd>
              </div>
            ) : null}
            <div className="flex items-baseline gap-2">
              <dt>Journey minimum</dt>
              <dd className="numeric font-semibold text-foreground-secondary">
                {product.journeyMinimumTradingDays === undefined
                  ? "Not provided"
                  : product.journeyMinimumTradingDays === 0
                    ? "None"
                    : dayCount(product.journeyMinimumTradingDays)}
              </dd>
            </div>
          </dl>
        </div>

        <p className="text-caption text-muted-foreground">Daily reference resets at 00:00 UTC.</p>
        <Separator />
        <TradingConditions product={product} />
      </CardContent>

      <CardFooter className="mt-auto flex-col items-stretch gap-2 px-4">
        {product.inventory.reservationDurationMinutes !== null && !availability.unavailable ? (
          <p className="text-caption text-muted-foreground">
            {product.inventory.reservationDurationMinutes}-minute checkout hold.
          </p>
        ) : null}
        {availability.unavailable ? (
          <Button type="button" size="sm" className="min-h-11 sm:min-h-10" disabled>
            Not available
          </Button>
        ) : (
          <Button asChild size="sm" className="min-h-11 sm:min-h-10">
            <Link
              to="/register"
              aria-label={`Create trader account for ${product.modelName}, ${formatCurrencyForDisplay(product.accountSize, product.currency)}`}
            >
              Start this challenge
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

function CatalogSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <Card key={index} className="min-h-[24rem] gap-3 py-4">
          <CardHeader className="px-4">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-6 w-40" />
          </CardHeader>
          <CardContent className="flex flex-col gap-3 px-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-px w-full" />
            <Skeleton className="h-24 w-full" />
          </CardContent>
          <CardFooter className="px-4">
            <Skeleton className="h-10 w-full" />
          </CardFooter>
        </Card>
      ))}
    </div>
  );
}

function CatalogFilters({
  step,
  size,
  onStepChange,
  onSizeChange,
}: {
  readonly step: StepFilter;
  readonly size: SizeFilter;
  readonly onStepChange: (value: StepFilter) => void;
  readonly onSizeChange: (value: SizeFilter) => void;
}) {
  return (
    <div className="flex flex-col gap-3 border-y border-border py-3 lg:flex-row lg:flex-wrap lg:items-center">
      <p className="text-sm font-semibold lg:mr-auto">Filter programs</p>
      <div className="flex flex-wrap items-center gap-2">
        <p id="landing-step-filter-label" className="text-caption font-semibold">
          Steps
        </p>
        <ToggleGroup
          type="single"
          value={step}
          variant="outline"
          size="sm"
          className="max-w-full flex-wrap"
          aria-labelledby="landing-step-filter-label"
          onValueChange={(value) => {
            if (value !== "") onStepChange(value as StepFilter);
          }}
        >
          {STEP_FILTERS.map((option) => (
            <ToggleGroupItem
              key={option.value}
              value={option.value}
              className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <p id="landing-size-filter-label" className="text-caption font-semibold">
          Size
        </p>
        <ToggleGroup
          type="single"
          value={size}
          variant="outline"
          size="sm"
          className="max-w-full flex-wrap"
          aria-labelledby="landing-size-filter-label"
          onValueChange={(value) => {
            if (value !== "") onSizeChange(value as SizeFilter);
          }}
        >
          {SIZE_FILTERS.map((option) => (
            <ToggleGroupItem
              key={option.value}
              value={option.value}
              className="min-h-11 min-w-11 sm:min-h-9 sm:min-w-9"
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}

export function ChallengeProducts() {
  const [retryKey, setRetryKey] = useState(0);
  const [stepFilter, setStepFilter] = useState<StepFilter>("ALL");
  const [sizeFilter, setSizeFilter] = useState<SizeFilter>("ALL");
  const [state, setState] = useState<ChallengeProductsState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });

    void listChallengeProducts()
      .then((products) => {
        if (active)
          setState({
            status: "success",
            products: products.filter((p) => wholeAccountSize(p.accountSize) !== "5000"),
          });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const message =
          error instanceof ApiClientError && error.status === 0
            ? "Challenge products are temporarily unreachable."
            : requestErrorMessage(error);
        setState({ status: "error", message });
      });

    return () => {
      active = false;
    };
  }, [retryKey]);

  const filteredProducts =
    state.status === "success"
      ? state.products.filter(
          (product) =>
            product.model === "ONE_STEP" &&
            (stepFilter === "ALL" || product.model === stepFilter) &&
            matchesSize(product, sizeFilter),
        )
      : [];

  return (
    <div className="flex flex-col gap-4" aria-busy={state.status === "loading"}>
      <p className="sr-only" role="status" aria-live="polite">
        {state.status === "loading" ? "Loading challenge products" : ""}
      </p>

      {state.status === "loading" ? <CatalogSkeleton /> : null}

      {state.status === "error" ? (
        <Alert variant="destructive">
          <RefreshCwIcon aria-hidden="true" />
          <AlertTitle>Challenge catalog unavailable</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>{state.message} The rest of the platform remains available.</span>
            <Button type="button" variant="outline" onClick={() => setRetryKey((key) => key + 1)}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {state.status === "success" && state.products.length === 0 ? (
        <Empty className="min-h-72">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SlidersHorizontalIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No challenges are currently available</EmptyTitle>
            <EmptyDescription>
              Product availability will appear here when the live catalog is active.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={() => setRetryKey((key) => key + 1)}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Refresh catalog
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}

      {state.status === "success" && state.products.length > 0 ? (
        <>
          <CatalogFilters
            step={stepFilter}
            size={sizeFilter}
            onStepChange={setStepFilter}
            onSizeChange={setSizeFilter}
          />

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p
              className="text-sm font-semibold"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {filteredProducts.length} of {state.products.length} challenge options shown
            </p>
            <p className="text-caption text-muted-foreground">
              Rules and availability are returned by PIPZORA.
            </p>
          </div>

          {filteredProducts.length > 0 ? (
            <div className="grid items-stretch gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredProducts.map((product) => (
                <ChallengeProductCard key={product.id} product={product} />
              ))}
            </div>
          ) : (
            <Empty className="min-h-64">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <SlidersHorizontalIcon aria-hidden="true" />
                </EmptyMedia>
                <EmptyTitle>No matching challenges</EmptyTitle>
                <EmptyDescription>
                  Try another step structure or account size from the live catalog.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setStepFilter("ALL");
                    setSizeFilter("ALL");
                  }}
                >
                  Clear filters
                </Button>
              </EmptyContent>
            </Empty>
          )}
        </>
      ) : null}
    </div>
  );
}
