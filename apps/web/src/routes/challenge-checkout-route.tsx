import * as React from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TicketPercentIcon,
  UserRoundCheckIcon,
} from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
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
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Separator } from "@propfirm/ui/components/separator";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { ApiClientError } from "../lib/api-client";
import {
  createChallengeOrder,
  createCommerceIdempotencyKey,
  validateAffiliate,
  validateCoupon,
  type AffiliateValidation,
  type CouponValidation,
} from "../lib/commerce-api";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import { getChallengeProduct, type ChallengeProduct } from "../lib/public-api";

type ProductState =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; product: ChallengeProduct }>
  | Readonly<{ status: "error" }>;

type ValidationState<T> =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "validating" }>
  | Readonly<{ status: "valid"; data: T }>
  | Readonly<{ status: "invalid"; message: string }>
  | Readonly<{ status: "error"; message: string }>;

function modelLabel(model: ChallengeProduct["model"]): string {
  if (model === "ONE_STEP") return "One-step";
  if (model === "TWO_STEP") return "Two-step";
  return "Three-step";
}

function isPromotionInvalid(error: unknown, prefix: "COUPON_" | "AFFILIATE_"): boolean {
  return (
    error instanceof ApiClientError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.code?.startsWith(prefix) === true
  );
}

function ProductLoading() {
  return (
    <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8" aria-busy="true">
      <Skeleton className="h-8 w-52" />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Skeleton className="h-[34rem] w-full rounded-lg" />
        <Skeleton className="h-80 w-full rounded-lg" />
      </div>
    </ContentContainer>
  );
}

function PromotionFeedback<T>({
  id,
  state,
  validMessage,
}: {
  readonly id: string;
  readonly state: ValidationState<T>;
  readonly validMessage: string;
}) {
  if (state.status === "validating") {
    return (
      <FieldDescription id={id} role="status" aria-live="polite">
        Validating with PIPZORA…
      </FieldDescription>
    );
  }
  if (state.status === "valid") {
    return (
      <p
        id={id}
        className="flex items-center gap-1.5 text-caption font-medium text-foreground-secondary"
        role="status"
        aria-live="polite"
      >
        <CheckCircle2Icon className="size-3.5 text-success" aria-hidden="true" />
        {validMessage}
      </p>
    );
  }
  if (state.status === "invalid" || state.status === "error") {
    return <FieldError id={id}>{state.message}</FieldError>;
  }
  return (
    <FieldDescription id={id}>
      Optional. Enter only a code you received from PIPZORA or a referrer.
    </FieldDescription>
  );
}

function OrderSummary({
  product,
  coupon,
  affiliate,
}: {
  readonly product: ChallengeProduct;
  readonly coupon: CouponValidation | null;
  readonly affiliate: AffiliateValidation | null;
}) {
  const baseAmount = coupon?.baseAmount ?? product.basePrice;
  const finalAmount = coupon?.finalAmount ?? product.basePrice;
  return (
    <Card className="h-fit border-border-strong lg:sticky lg:top-24">
      <CardHeader>
        <CardTitle asChild>
          <h2>Order summary</h2>
        </CardTitle>
        <CardDescription>One challenge. Backend totals remain authoritative.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="flex flex-col gap-3 text-sm">
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">Challenge</dt>
            <dd className="text-right font-semibold">{modelLabel(product.model)}</dd>
          </div>
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">Account size</dt>
            <dd className="numeric min-w-0 overflow-wrap-anywhere text-right font-semibold">
              {formatCurrencyForDisplay(product.accountSize, product.currency)}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">Base amount</dt>
            <dd className="numeric min-w-0 overflow-wrap-anywhere text-right font-semibold">
              {formatCurrencyForDisplay(baseAmount, product.currency)}
            </dd>
          </div>
          {coupon === null ? null : (
            <div className="flex items-start justify-between gap-4">
              <dt className="text-muted-foreground">Coupon discount</dt>
              <dd className="numeric min-w-0 overflow-wrap-anywhere text-right font-semibold">
                − {formatCurrencyForDisplay(coupon.discountAmount, product.currency)}
              </dd>
            </div>
          )}
          {affiliate === null ? null : (
            <div className="flex items-start justify-between gap-4">
              <dt className="text-muted-foreground">Referral</dt>
              <dd className="min-w-0 overflow-wrap-anywhere text-right font-semibold">
                {affiliate.code}
              </dd>
            </div>
          )}
        </dl>
        <Separator />
        <div className="flex items-end justify-between gap-4">
          <span className="text-sm font-semibold">
            {affiliate === null ? "Total due" : "Current product price"}
          </span>
          <strong className="numeric min-w-0 overflow-wrap-anywhere text-right text-2xl tracking-[-0.035em]">
            {formatCurrencyForDisplay(finalAmount, product.currency)}
          </strong>
        </div>
        {affiliate === null ? null : (
          <p className="text-caption text-muted-foreground">
            The order service sets the authoritative total after referral validation.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function Checkout({ product }: { readonly product: ChallengeProduct }) {
  const navigate = useNavigate();
  const [couponCode, setCouponCode] = React.useState("");
  const [affiliateCode, setAffiliateCode] = React.useState("");
  const [couponState, setCouponState] = React.useState<ValidationState<CouponValidation>>({
    status: "idle",
  });
  const [affiliateState, setAffiliateState] = React.useState<ValidationState<AffiliateValidation>>({
    status: "idle",
  });
  const [creatingOrder, setCreatingOrder] = React.useState(false);
  const [orderError, setOrderError] = React.useState<string | null>(null);
  const couponRequest = React.useRef(0);
  const affiliateRequest = React.useRef(0);
  const submitGuard = React.useRef(false);
  const operation = React.useRef<Readonly<{ signature: string; key: string }> | null>(null);

  const coupon = couponState.status === "valid" ? couponState.data : null;
  const affiliate = affiliateState.status === "valid" ? affiliateState.data : null;
  const couponEntered = couponCode.trim().length > 0;
  const affiliateEntered = affiliateCode.trim().length > 0;
  const promotionReady =
    (!couponEntered && !affiliateEntered) ||
    (couponEntered && coupon !== null) ||
    (affiliateEntered && affiliate !== null);

  async function handleCoupon(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = couponCode.trim();
    if (code.length === 0) {
      setCouponState({ status: "invalid", message: "Enter a coupon code to validate." });
      return;
    }
    const request = couponRequest.current + 1;
    couponRequest.current = request;
    setCouponState({ status: "validating" });
    try {
      const data = await validateCoupon(product.id, code);
      if (couponRequest.current !== request) return;
      setCouponCode(data.code);
      setCouponState({ status: "valid", data });
    } catch (error: unknown) {
      if (couponRequest.current !== request) return;
      setCouponState(
        isPromotionInvalid(error, "COUPON_")
          ? { status: "invalid", message: "This coupon is not valid for the selected challenge." }
          : { status: "error", message: "Coupon validation is temporarily unavailable." },
      );
    }
  }

  async function handleAffiliate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const code = affiliateCode.trim();
    if (code.length === 0) {
      setAffiliateState({ status: "invalid", message: "Enter a referral code to validate." });
      return;
    }
    const request = affiliateRequest.current + 1;
    affiliateRequest.current = request;
    setAffiliateState({ status: "validating" });
    try {
      const data = await validateAffiliate(product.id, code);
      if (affiliateRequest.current !== request) return;
      setAffiliateCode(data.code);
      setAffiliateState({ status: "valid", data });
    } catch (error: unknown) {
      if (affiliateRequest.current !== request) return;
      setAffiliateState(
        isPromotionInvalid(error, "AFFILIATE_")
          ? { status: "invalid", message: "This referral code is unavailable." }
          : { status: "error", message: "Referral validation is temporarily unavailable." },
      );
    }
  }

  async function handleOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitGuard.current || !promotionReady) return;
    submitGuard.current = true;
    setCreatingOrder(true);
    setOrderError(null);

    try {
      const signature = [product.id, coupon?.code ?? "", affiliate?.code ?? ""].join("|");
      let idempotencyKey =
        operation.current?.signature === signature ? operation.current.key : undefined;
      if (idempotencyKey === undefined) {
        idempotencyKey = createCommerceIdempotencyKey("order");
        operation.current = { signature, key: idempotencyKey };
      }
      const result = await createChallengeOrder(
        {
          challengeProductId: product.id,
          quantity: 1,
          ...(coupon === null ? {} : { couponCode: coupon.code }),
          ...(affiliate === null ? {} : { affiliateCode: affiliate.code }),
        },
        idempotencyKey,
      );
      const firstOrder = result.orders[0];
      if (firstOrder === undefined)
        throw new Error("Order response did not include a child order.");
      const query = new URLSearchParams({ order: firstOrder.publicOrderId });
      const destination =
        "/app/checkouts/" + encodeURIComponent(result.publicCheckoutId) + "?" + query.toString();
      void navigate(destination, { state: { order: result, productId: product.id } });
    } catch (error: unknown) {
      setOrderError(
        error instanceof ApiClientError && error.status === 0
          ? "The order service could not be reached. Retry will safely reuse this request."
          : "The order could not be created. Review the validated code and try again.",
      );
    } finally {
      submitGuard.current = false;
      setCreatingOrder(false);
    }
  }

  return (
    <ContentContainer className="commerce-canvas flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
      <div>
        <Button asChild variant="ghost">
          <Link to="/app/challenges">
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            Challenge catalog
          </Link>
        </Button>
      </div>
      <PageHeader
        title="Configure checkout"
        description="Confirm one live challenge product, validate one optional promotion, and create an authoritative order."
        aside={<Badge variant="outline">Secure checkout</Badge>}
      />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="flex min-w-0 flex-col gap-5">
          <Card className="border-border-strong">
            <CardHeader>
              <CardTitle asChild>
                <h2>Selected challenge</h2>
              </CardTitle>
              <CardDescription>Exact product version {product.productVersion}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-5">
              <div className="commerce-account-band">
                <span className="text-caption font-medium text-muted-foreground">
                  {modelLabel(product.model)} evaluation
                </span>
                <strong className="numeric overflow-wrap-anywhere text-2xl tracking-[-0.035em]">
                  {formatCurrencyForDisplay(product.accountSize, product.currency)}
                </strong>
                <span className="numeric text-sm font-semibold text-foreground-secondary">
                  {formatCurrencyForDisplay(product.basePrice, product.currency)} base price
                </span>
              </div>
              <dl className="grid gap-4 sm:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <dt className="text-caption text-muted-foreground">Daily loss</dt>
                  <dd className="numeric font-semibold">
                    {formatPercentDecimal(product.dailyLossPercent)}
                  </dd>
                </div>
                <div className="flex flex-col gap-1">
                  <dt className="text-caption text-muted-foreground">Maximum drawdown</dt>
                  <dd className="numeric font-semibold">
                    {formatPercentDecimal(product.maxDrawdownPercent)}
                  </dd>
                </div>
                <div className="flex flex-col gap-1">
                  <dt className="text-caption text-muted-foreground">Duration per phase</dt>
                  <dd className="numeric font-semibold">
                    {product.phaseDurationDays === null
                      ? "No fixed limit"
                      : `${product.phaseDurationDays} days`}
                  </dd>
                </div>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Promotion</h2>
              </CardTitle>
              <CardDescription>
                Coupon and referral codes are validated by PIPZORA and cannot be combined.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <form
                  noValidate
                  onSubmit={(event) => void handleCoupon(event)}
                  className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"
                >
                  <Field
                    data-invalid={
                      couponState.status === "invalid" || couponState.status === "error"
                    }
                    data-disabled={affiliateEntered}
                  >
                    <FieldLabel htmlFor="coupon-code">Coupon code</FieldLabel>
                    <Input
                      id="coupon-code"
                      name="couponCode"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={100}
                      value={couponCode}
                      disabled={affiliateEntered}
                      aria-invalid={
                        couponState.status === "invalid" || couponState.status === "error"
                      }
                      aria-describedby="coupon-help"
                      onChange={(event) => {
                        couponRequest.current += 1;
                        setCouponCode(event.target.value);
                        setCouponState({ status: "idle" });
                        setOrderError(null);
                      }}
                    />
                    <PromotionFeedback
                      id="coupon-help"
                      state={couponState}
                      validMessage={
                        coupon === null
                          ? "Coupon validated."
                          : coupon.code + " validated by PIPZORA."
                      }
                    />
                  </Field>
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={
                      affiliateEntered || !couponEntered || couponState.status === "validating"
                    }
                  >
                    {couponState.status === "validating" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <TicketPercentIcon data-icon="inline-start" aria-hidden="true" />
                    )}
                    Validate coupon
                  </Button>
                </form>

                <form
                  noValidate
                  onSubmit={(event) => void handleAffiliate(event)}
                  className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end"
                >
                  <Field
                    data-invalid={
                      affiliateState.status === "invalid" || affiliateState.status === "error"
                    }
                    data-disabled={couponEntered}
                  >
                    <FieldLabel htmlFor="affiliate-code">Referral code</FieldLabel>
                    <Input
                      id="affiliate-code"
                      name="affiliateCode"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      maxLength={100}
                      value={affiliateCode}
                      disabled={couponEntered}
                      aria-invalid={
                        affiliateState.status === "invalid" || affiliateState.status === "error"
                      }
                      aria-describedby="affiliate-help"
                      onChange={(event) => {
                        affiliateRequest.current += 1;
                        setAffiliateCode(event.target.value);
                        setAffiliateState({ status: "idle" });
                        setOrderError(null);
                      }}
                    />
                    <PromotionFeedback
                      id="affiliate-help"
                      state={affiliateState}
                      validMessage={
                        affiliate === null
                          ? "Referral validated."
                          : affiliate.code + " validated by PIPZORA."
                      }
                    />
                  </Field>
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={
                      couponEntered || !affiliateEntered || affiliateState.status === "validating"
                    }
                  >
                    {affiliateState.status === "validating" ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <UserRoundCheckIcon data-icon="inline-start" aria-hidden="true" />
                    )}
                    Validate referral
                  </Button>
                </form>
              </FieldGroup>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Continue to payment</h2>
              </CardTitle>
              <CardDescription>
                PIPZORA creates the order before presenting the secure Plisio hosted invoice.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Alert variant="success" role="note">
                <ShieldCheckIcon aria-hidden="true" />
                <AlertTitle>Backend-authoritative checkout</AlertTitle>
                <AlertDescription>
                  Final totals and payment state come from PIPZORA. The browser does not settle or
                  fulfill this order.
                </AlertDescription>
              </Alert>
              {!promotionReady ? (
                <p className="text-sm font-medium text-foreground" role="status">
                  Validate or clear the entered promotion code before continuing.
                </p>
              ) : null}
              {orderError === null ? null : (
                <Alert>
                  <RefreshCwIcon aria-hidden="true" />
                  <AlertTitle>Order not created</AlertTitle>
                  <AlertDescription>{orderError}</AlertDescription>
                </Alert>
              )}
            </CardContent>
            <CardFooter>
              <form onSubmit={(event) => void handleOrder(event)} className="w-full">
                <Button
                  type="submit"
                  size="lg"
                  className="w-full"
                  disabled={!promotionReady || creatingOrder}
                >
                  {creatingOrder ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <CheckCircle2Icon data-icon="inline-start" aria-hidden="true" />
                  )}
                  {creatingOrder ? "Creating secure order…" : "Continue to payment"}
                  {creatingOrder ? null : (
                    <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                  )}
                </Button>
              </form>
            </CardFooter>
          </Card>
        </div>

        <OrderSummary product={product} coupon={coupon} affiliate={affiliate} />
      </div>
    </ContentContainer>
  );
}

function CheckoutContent({ productId }: { readonly productId: string }) {
  const [version, retry] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<ProductState>({ status: "loading" });

  React.useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void getChallengeProduct(productId)
      .then((product) => {
        if (active) setState({ status: "ready", product });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [productId, version]);

  if (state.status === "loading") return <ProductLoading />;
  if (state.status === "error") {
    return (
      <ContentContainer className="py-8 sm:py-12">
        <Alert>
          <RefreshCwIcon aria-hidden="true" />
          <AlertTitle>Selected challenge unavailable</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>The product service could not return this exact challenge configuration.</span>
            <Button type="button" variant="outline" onClick={retry}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      </ContentContainer>
    );
  }
  return <Checkout product={state.product} />;
}

export function ChallengeCheckoutRoute() {
  const { productId = "" } = useParams();
  useDocumentMeta(
    "Challenge Checkout — PIPZORA",
    "Validate an optional promotion and create an authoritative PIPZORA challenge order.",
  );
  return (
    <CommerceShell sectionLabel="Challenge checkout">
      <CheckoutContent productId={productId} />
    </CommerceShell>
  );
}
