import * as React from "react";
import { MinusIcon, PlusIcon, RefreshCwIcon, ShoppingBasketIcon } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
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
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { createChallengeOrder, createCommerceIdempotencyKey } from "../lib/commerce-api";
import { formatCurrencyForDisplay, sumDecimalLineItems } from "../lib/decimal-display";
import { listChallengeProducts, type ChallengeProduct } from "../lib/public-api";

type State =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; products: readonly ChallengeProduct[] }>
  | Readonly<{ status: "error" }>;

export function BundleBuilderRoute() {
  useDocumentMeta(
    "Bundle Builder — PIPZORA",
    "Create one PIPZORA checkout containing up to ten mixed challenge accounts.",
  );
  const navigate = useNavigate();
  const [version, retry] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<State>({ status: "loading" });
  const [quantities, setQuantities] = React.useState<Readonly<Record<string, number>>>({});
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submitGuard = React.useRef(false);
  const operation = React.useRef<string | null>(null);

  React.useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void listChallengeProducts()
      .then((products) => {
        if (active) setState({ status: "ready", products });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [version]);

  const selectedCount = Object.values(quantities).reduce((sum, quantity) => sum + quantity, 0);
  const items = Object.entries(quantities)
    .filter(([, quantity]) => quantity > 0)
    .map(([challengeProductId, quantity]) => ({ challengeProductId, quantity }));
  const productsById = new Map(
    state.status === "ready" ? state.products.map((product) => [product.id, product] as const) : [],
  );
  const unavailableSelection = items.some((item) => {
    const product = productsById.get(item.challengeProductId);
    return (
      product === undefined ||
      product.inventory.soldOut ||
      product.inventory.mode === "CONFIGURATION_ERROR" ||
      (product.inventory.availableQuantity !== null &&
        item.quantity > product.inventory.availableQuantity)
    );
  });
  const estimatedBaseTotal =
    state.status === "ready"
      ? sumDecimalLineItems(
          items.map((item) => ({
            amount: productsById.get(item.challengeProductId)?.basePrice ?? "0",
            quantity: item.quantity,
          })),
        )
      : null;

  function adjust(product: ChallengeProduct, delta: number) {
    setQuantities((current) => {
      const existing = current[product.id] ?? 0;
      const totalWithout = Object.entries(current).reduce(
        (sum, [id, quantity]) => sum + (id === product.id ? 0 : quantity),
        0,
      );
      const available = product.inventory.availableQuantity ?? 10;
      const next = Math.max(0, Math.min(existing + delta, 10 - totalWithout, available));
      return { ...current, [product.id]: next };
    });
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      submitGuard.current ||
      state.status !== "ready" ||
      items.length === 0 ||
      selectedCount > 10 ||
      unavailableSelection
    )
      return;
    submitGuard.current = true;
    setSubmitting(true);
    setError(null);
    try {
      operation.current ??= createCommerceIdempotencyKey("order");
      const checkout = await createChallengeOrder({ items }, operation.current);
      void navigate(`/app/checkouts/${encodeURIComponent(checkout.publicCheckoutId)}`);
    } catch {
      setError(
        "The bundle could not be reserved. Inventory may have changed; review the quantities and retry.",
      );
      operation.current = null;
    } finally {
      submitGuard.current = false;
      setSubmitting(false);
    }
  }

  return (
    <CommerceShell sectionLabel="Bundle builder">
      <ContentContainer className="commerce-canvas flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <PageHeader
          title="Build one mixed challenge bundle"
          description="Choose up to ten accounts across available PIPZORA models. One submission creates one checkout and one payment."
          aside={
            <Badge variant={selectedCount === 10 ? "warning" : "outline"}>
              {selectedCount} / 10 accounts
            </Badge>
          }
        />

        {state.status === "loading" ? (
          <div className="flex min-h-64 items-center justify-center" role="status">
            <Spinner />
            <span className="sr-only">Loading products</span>
          </div>
        ) : null}

        {state.status === "error" ? (
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Products unavailable</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              No bundle values were substituted.
              <Button type="button" variant="outline" onClick={retry}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {state.status === "ready" && state.products.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ShoppingBasketIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No bundle inventory is available</EmptyTitle>
              <EmptyDescription>
                Return to the catalog later for current availability.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}

        {state.status === "ready" && state.products.length > 0 ? (
          <form
            onSubmit={(event) => void submit(event)}
            className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]"
          >
            <div className="flex flex-col gap-3">
              {state.products.map((product) => {
                const quantity = quantities[product.id] ?? 0;
                const unavailable =
                  product.inventory.soldOut || product.inventory.mode === "CONFIGURATION_ERROR";
                return (
                  <Card
                    key={product.id}
                    className={quantity > 0 ? "border-border-strong" : undefined}
                  >
                    <CardHeader>
                      <div className="min-w-0">
                        <CardTitle asChild>
                          <h2>{product.modelName}</h2>
                        </CardTitle>
                        <CardDescription>
                          {formatCurrencyForDisplay(product.accountSize, product.currency)} account
                          · {formatCurrencyForDisplay(product.basePrice, product.currency)}
                        </CardDescription>
                      </div>
                      <Badge
                        variant={
                          unavailable
                            ? "danger"
                            : product.inventory.lowStock
                              ? "warning"
                              : "outline"
                        }
                      >
                        {product.inventory.mode === "UNLIMITED"
                          ? "Available"
                          : product.inventory.availableQuantity === null
                            ? "Unavailable"
                            : `${product.inventory.availableQuantity} left`}
                      </Badge>
                    </CardHeader>
                    <CardContent className="flex items-center justify-between gap-4">
                      <div className="text-caption text-muted-foreground">
                        {product.phases.length} {product.phases.length === 1 ? "phase" : "phases"} ·
                        backend totals remain authoritative
                      </div>
                      <div
                        className="flex items-center gap-2"
                        aria-label={`${product.modelName} quantity`}
                      >
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          onClick={() => adjust(product, -1)}
                          disabled={quantity === 0}
                          aria-label={`Remove one ${product.modelName}`}
                        >
                          <MinusIcon aria-hidden="true" />
                        </Button>
                        <output
                          className="numeric min-w-8 text-center text-lg font-semibold"
                          aria-live="polite"
                        >
                          {quantity}
                        </output>
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          onClick={() => adjust(product, 1)}
                          disabled={
                            unavailable ||
                            selectedCount >= 10 ||
                            (product.inventory.availableQuantity !== null &&
                              quantity >= product.inventory.availableQuantity)
                          }
                          aria-label={`Add one ${product.modelName}`}
                        >
                          <PlusIcon aria-hidden="true" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>

            <Card className="h-fit border-border-strong xl:sticky xl:top-24">
              <CardHeader>
                <CardTitle>Bundle checkout</CardTitle>
                <CardDescription>One reservation, one checkout, one payment.</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {items.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Add at least one available product.
                  </p>
                ) : (
                  items.map((item) => {
                    const product = productsById.get(item.challengeProductId);
                    return (
                      <div
                        key={item.challengeProductId}
                        className="flex justify-between gap-3 text-sm"
                      >
                        <span className="min-w-0 truncate text-foreground-secondary">
                          {product?.modelName ?? "Challenge"} × {item.quantity}
                        </span>
                        <strong className="numeric shrink-0">
                          {product === undefined
                            ? "—"
                            : formatCurrencyForDisplay(
                                sumDecimalLineItems([
                                  { amount: product.basePrice, quantity: item.quantity },
                                ]),
                                product.currency,
                              )}
                        </strong>
                      </div>
                    );
                  })
                )}
                {items.length > 0 && estimatedBaseTotal !== null ? (
                  <div className="flex items-baseline justify-between gap-3 border-t border-border pt-3">
                    <span className="text-sm font-medium">Estimated base total</span>
                    <strong className="numeric text-xl">
                      {formatCurrencyForDisplay(estimatedBaseTotal, "USD")}
                    </strong>
                  </div>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  The checkout confirms the authoritative total after availability and any promotion
                  are validated.
                </p>
              </CardContent>
              <CardFooter className="flex-col items-stretch gap-2">
                {error === null ? null : (
                  <p className="text-sm text-destructive" role="alert">
                    {error}
                  </p>
                )}
                {unavailableSelection ? (
                  <p className="text-sm text-destructive" role="alert">
                    A selected product is no longer available in that quantity. Adjust the bundle
                    before reserving.
                  </p>
                ) : null}
                <Button
                  type="submit"
                  disabled={
                    submitting || selectedCount < 1 || selectedCount > 10 || unavailableSelection
                  }
                >
                  {submitting ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <ShoppingBasketIcon data-icon="inline-start" aria-hidden="true" />
                  )}
                  Reserve bundle
                </Button>
                <Button asChild variant="ghost">
                  <Link to="/app/challenges">Back to catalog</Link>
                </Button>
              </CardFooter>
            </Card>
          </form>
        ) : null}
      </ContentContainer>
    </CommerceShell>
  );
}
