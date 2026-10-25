import { challengeModelDisplayName } from "@propfirm/shared/challenge-products";
import * as React from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  ShoppingBasketIcon,
  SlidersHorizontalIcon,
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
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { ApiClientError } from "../lib/api-client";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import { listChallengeProducts, type ChallengeProduct } from "../lib/public-api";

type CatalogState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; products: readonly ChallengeProduct[] }>
  | Readonly<{ status: "error"; network: boolean }>;

function sizeLabel(size: string): string {
  const integerPart = BigInt(size.split(".")[0] ?? "0");
  return integerPart % 1000n === 0n ? `${integerPart / 1000n}K account` : `${size} account`;
}

function CatalogSkeleton() {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <Card key={index} className="min-h-[27rem]">
          <CardHeader>
            <Skeleton className="h-5 w-36" />
            <Skeleton className="h-8 w-52" />
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-px w-full" />
            <Skeleton className="h-28 w-full" />
          </CardContent>
          <CardFooter>
            <Skeleton className="h-11 w-full" />
          </CardFooter>
        </Card>
      ))}
    </div>
  );
}

function ProductCard({ product }: { readonly product: ChallengeProduct }) {
  const unavailable = product.inventory.soldOut || product.inventory.mode === "CONFIGURATION_ERROR";
  return (
    <Card className="commerce-product-card h-full overflow-hidden border-border-strong">
      <CardHeader>
        <div className="min-w-0">
          <CardTitle asChild>
            <h2>{challengeModelDisplayName(product.modelName)}</h2>
          </CardTitle>
          <CardDescription>Product version {product.productVersion}</CardDescription>
        </div>
        <CardAction>
          <div className="flex flex-col items-end gap-2">
            <Badge variant="secondary">One evaluation</Badge>
            <Badge
              variant={
                product.inventory.soldOut
                  ? "danger"
                  : product.inventory.lowStock
                    ? "warning"
                    : "outline"
              }
            >
              {product.inventory.mode === "UNLIMITED"
                ? "Available"
                : product.inventory.soldOut
                  ? "Sold out"
                  : product.inventory.availableQuantity === null
                    ? "Unavailable"
                    : `${product.inventory.availableQuantity} available`}
            </Badge>
          </div>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-5">
        <div className="commerce-account-band">
          <span className="text-caption font-medium text-muted-foreground">Account size</span>
          <strong className="numeric overflow-wrap-anywhere text-2xl tracking-[-0.035em]">
            {formatCurrencyForDisplay(product.accountSize, product.currency)}
          </strong>
          <span className="numeric overflow-wrap-anywhere text-sm font-semibold text-foreground-secondary">
            {formatCurrencyForDisplay(product.basePrice, product.currency)} per week
          </span>
        </div>
        <dl className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-muted-foreground">Daily loss</dt>
            <dd className="numeric text-sm font-semibold">
              {formatPercentDecimal(product.dailyLossPercent)}
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-muted-foreground">Maximum drawdown</dt>
            <dd className="numeric text-sm font-semibold">
              {formatPercentDecimal(product.maxDrawdownPercent)} trailing · no lock
            </dd>
          </div>
          <div className="col-span-2 flex items-center justify-between gap-4">
            <dt className="text-caption text-muted-foreground">Evaluation Duration</dt>
            <dd className="numeric text-sm font-semibold">
              {product.phaseDurationDays === null
                ? "Unlimited"
                : `${product.phaseDurationDays} days`}
            </dd>
          </div>
        </dl>
        {product.phaseDurationDays === null && (
          <p className="text-caption text-muted-foreground">
            No maximum time limit. Keep your weekly subscription active to continue trading.
          </p>
        )}
        <p className="text-caption text-muted-foreground">
          Daily reference resets at 00:00 UTC.
          {product.consistencyPercent !== null && product.consistencyPercent !== undefined && (
            <> Consistency ≤ {formatPercentDecimal(product.consistencyPercent)}.</>
          )}
        </p>
        <Separator />
        <ol className="flex flex-col gap-2" aria-label="One-step evaluation targets">
          {product.phases.map((phase) => (
            <li key={phase.phase} className="flex items-center justify-between gap-4 text-sm">
              <span className="text-foreground-secondary">Evaluation</span>
              <span className="numeric font-semibold">
                {formatPercentDecimal(phase.profitTargetPercent)} target
              </span>
            </li>
          ))}
        </ol>
      </CardContent>
      <CardFooter>
        {unavailable ? (
          <Button className="w-full" disabled>
            Not available
          </Button>
        ) : (
          <Button asChild className="w-full">
            <Link to={"/app/challenges/" + encodeURIComponent(product.id) + "/checkout"}>
              Select this challenge
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
            </Link>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}

function ChallengeCatalog() {
  const [version, retry] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<CatalogState>({ status: "loading" });
  const [selectedSize, setSelectedSize] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void listChallengeProducts()
      .then((products) => {
        if (active)
          setState({
            status: "ready",
            products,
          });
      })
      .catch((error: unknown) => {
        if (active) {
          setState({
            status: "error",
            network: error instanceof ApiClientError && error.status === 0,
          });
        }
      });
    return () => {
      active = false;
    };
  }, [version]);

  const announcement =
    state.status === "loading"
      ? "Loading challenge catalog"
      : state.status === "ready"
        ? String(state.products.length) + " challenge products loaded"
        : "Challenge catalog unavailable";
  const sizes =
    state.status === "ready"
      ? [...new Set(state.products.map((product) => product.accountSize))].sort((a, b) =>
          BigInt(a.split(".")[0] ?? "0") < BigInt(b.split(".")[0] ?? "0") ? -1 : 1,
        )
      : [];
  const activeSize =
    selectedSize !== null && sizes.includes(selectedSize) ? selectedSize : sizes[0];
  const shownProducts =
    state.status === "ready"
      ? state.products.filter((product) => product.accountSize === activeSize)
      : [];
  const groups = ["ONE_STEP"] as const;

  return (
    <ContentContainer className="commerce-canvas flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
      <div>
        <Button asChild variant="ghost">
          <Link to="/app">
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            Dashboard
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Choose your challenge"
        description="Compare the live evaluation rules returned by Prop Venturas, then continue with one exact product configuration."
        aside={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Badge variant="outline">
              <ShieldCheckIcon aria-hidden="true" />
              Authenticated catalog
            </Badge>
            <Button asChild variant="outline">
              <Link to="/app/subscriptions">
                <ShoppingBasketIcon data-icon="inline-start" aria-hidden="true" />
                Manage subscriptions
              </Link>
            </Button>
          </div>
        }
      />

      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>

      {state.status === "loading" ? <CatalogSkeleton /> : null}

      {state.status === "error" ? (
        <Alert>
          <SlidersHorizontalIcon aria-hidden="true" />
          <AlertTitle>Challenge catalog unavailable</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>
              {state.network
                ? "Prop Venturas could not reach the product service."
                : "The product service did not return an available catalog."}{" "}
              No challenge values were substituted.
            </span>
            <Button type="button" variant="outline" onClick={retry}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {state.status === "ready" && state.products.length === 0 ? (
        <Empty className="min-h-80">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <SlidersHorizontalIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle>No challenges are currently available</EmptyTitle>
            <EmptyDescription>
              Return later or refresh to check the authoritative product catalog again.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button type="button" variant="outline" onClick={retry}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Refresh catalog
            </Button>
          </EmptyContent>
        </Empty>
      ) : null}

      {state.status === "ready" && state.products.length > 0 ? (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
            <div>
              <p className="text-sm font-semibold">Account size</p>
              <p className="text-caption text-muted-foreground">
                Switch between the sizes currently returned by Prop Venturas.
              </p>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Account size">
              {sizes.map((size) => (
                <Button
                  key={size}
                  type="button"
                  variant={activeSize === size ? "default" : "outline"}
                  aria-pressed={activeSize === size}
                  onClick={() => setSelectedSize(size)}
                >
                  {sizeLabel(size)}
                </Button>
              ))}
            </div>
          </div>
          {groups.map((group) => {
            const products = shownProducts.filter((product) => product.model === group);
            if (products.length === 0) return null;
            return (
              <section key={group} className="space-y-4" aria-labelledby={`catalog-${group}`}>
                <div className="flex flex-wrap items-end justify-between gap-2 border-b border-border pb-3">
                  <div>
                    <p className="text-caption font-semibold uppercase tracking-[0.16em] text-brand">
                      One-step weekly evaluation
                    </p>
                    <h2 id={`catalog-${group}`} className="mt-1 text-xl font-semibold">
                      Weekly account tier
                    </h2>
                  </div>
                  <Badge variant="outline">{products.length} weekly tier</Badge>
                </div>
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {products.map((product) => (
                    <ProductCard key={product.id} product={product} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      ) : null}
    </ContentContainer>
  );
}

export function ChallengeCatalogRoute() {
  useDocumentMeta(
    "Challenge Catalog — Prop Venturas",
    "Select an authenticated Prop Venturas challenge using current product rules and pricing.",
  );
  return (
    <CommerceShell sectionLabel="Challenge catalog">
      <ChallengeCatalog />
    </CommerceShell>
  );
}
