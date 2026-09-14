import { useEffect, useState } from "react";
import { ArrowRightIcon, RefreshCwIcon, SlidersHorizontalIcon } from "lucide-react";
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
import { ApiClientError } from "../lib/api-client";
import { formatCurrencyDecimal } from "../lib/decimal-display";
import {
  listChallengeProducts,
  type ChallengeProduct,
  type ChallengeProductPhase,
} from "../lib/public-api";
import { requestErrorMessage } from "../lib/form-utils";

type ChallengeProductsState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "success"; products: readonly ChallengeProduct[] }>
  | Readonly<{ status: "error"; message: string }>;

function trimDecimal(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/0+$/, "").replace(/\.$/, "");
}

function modelLabel(model: ChallengeProduct["model"]): string {
  if (model === "ONE_STEP") return "One-step challenge";
  if (model === "TWO_STEP") return "Two-step challenge";
  return "Three-step challenge";
}

function PhaseList({ phases }: { readonly phases: readonly ChallengeProductPhase[] }) {
  return (
    <div className="flex flex-col gap-2" aria-label="Phase targets">
      {phases.map((phase) => (
        <div
          key={phase.phase}
          className="flex items-center justify-between gap-4 text-sm text-foreground-secondary"
        >
          <span>Phase {phase.phase}</span>
          <span className="numeric font-semibold text-foreground">
            {trimDecimal(phase.profitTargetPercent)}% target
          </span>
        </div>
      ))}
    </div>
  );
}

function ChallengeProductCard({ product }: { readonly product: ChallengeProduct }) {
  return (
    <Card className="challenge-product-card overflow-hidden border-border-strong">
      <CardHeader>
        <CardTitle asChild>
          <h3>{modelLabel(product.model)}</h3>
        </CardTitle>
        <CardDescription>
          <span className="numeric text-base font-semibold text-foreground">
            {formatCurrencyDecimal(product.accountSize, product.currency)} account
          </span>
        </CardDescription>
        <CardAction>
          <Badge variant="secondary">Available</Badge>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-1 flex-col gap-5">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-sm text-muted-foreground">Base price</span>
          <span className="numeric text-2xl font-semibold tracking-[-0.035em]">
            {formatCurrencyDecimal(product.basePrice, product.currency)}
          </span>
        </div>
        <Separator />
        <dl className="grid grid-cols-2 gap-x-5 gap-y-4">
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-muted-foreground">Daily loss</dt>
            <dd className="numeric text-sm font-semibold">
              {trimDecimal(product.dailyLossPercent)}%
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-muted-foreground">Max drawdown</dt>
            <dd className="numeric text-sm font-semibold">
              {trimDecimal(product.maxDrawdownPercent)}%
            </dd>
          </div>
          <div className="col-span-2 flex items-center justify-between gap-4">
            <dt className="text-caption text-muted-foreground">Phase duration</dt>
            <dd className="numeric text-sm font-semibold">{product.phaseDurationDays} days</dd>
          </div>
        </dl>
        <Separator />
        <PhaseList phases={product.phases} />
      </CardContent>

      <CardFooter>
        <Button asChild variant="outline" className="w-full">
          <Link to="/register">
            Create trader account
            <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
          </Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

function ChallengeSkeletons() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <Card key={index} className="min-h-[25rem]">
          <CardHeader>
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <Skeleton className="h-8 w-1/3 self-end" />
            <Skeleton className="h-px w-full" />
            <div className="grid grid-cols-2 gap-4">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
            <Skeleton className="h-24 w-full" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export function ChallengeProducts() {
  const [retryKey, setRetryKey] = useState(0);
  const [state, setState] = useState<ChallengeProductsState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });

    void listChallengeProducts()
      .then((products) => {
        if (active) setState({ status: "success", products });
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

  return (
    <div aria-busy={state.status === "loading"}>
      <p className="sr-only" role="status" aria-live="polite">
        {state.status === "loading" ? "Loading challenge products" : ""}
      </p>

      {state.status === "loading" ? <ChallengeSkeletons /> : null}

      {state.status === "error" ? (
        <Alert>
          <SlidersHorizontalIcon aria-hidden="true" />
          <AlertTitle>Challenge catalog unavailable</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>{state.message} The rest of the platform remains available.</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setRetryKey((key) => key + 1)}
            >
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {state.status === "success" && state.products.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SlidersHorizontalIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No challenges are currently available</EmptyTitle>
            <EmptyDescription>
              Product availability will appear here when the catalog is active.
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
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {state.products.map((product) => (
            <ChallengeProductCard key={product.id} product={product} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
