import * as React from "react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  Clock3Icon,
  HeadphonesIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  WalletCardsIcon,
  XCircleIcon,
} from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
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
import { Separator } from "@propfirm/ui/components/separator";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Spinner } from "@propfirm/ui/components/spinner";
import { cn } from "@propfirm/ui/lib/utils";
import { CheckoutPolicyAcceptance } from "../components/checkout-policy-acceptance";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { ApiClientError } from "../lib/api-client";
import {
  createCommerceIdempotencyKey,
  getChallengeOrder,
  getChallengePaymentStatus,
  initiateChallengePayment,
  listChallengeOrders,
  type ChallengeOrder,
  type ChallengePaymentStatus,
  type PaymentInitiation,
  type PaymentStatusValue,
} from "../lib/commerce-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { getChallengeProduct, type ChallengeProduct } from "../lib/public-api";

export const PAYMENT_POLL_INTERVAL_MS = 6_000;

const PAYMENT_EXPIRY_FORMATTER = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

const TERMINAL_PAYMENT_STATES = new Set<PaymentStatusValue>([
  "CONFIRMED",
  "MISMATCH_REVIEW",
  "MANUAL_REVIEW",
  "EXPIRED",
  "FAILED",
  "REFUNDED",
]);

type Resource<T> =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; data: T }>
  | Readonly<{ status: "error"; error: ApiClientError }>;

type PaymentPollState =
  | Readonly<{ status: "checking" }>
  | Readonly<{ status: "not-started" }>
  | Readonly<{
      status: "ready";
      data: ChallengePaymentStatus;
      connectionInterrupted: boolean;
    }>
  | Readonly<{ status: "unavailable"; error: ApiClientError }>;

type StatusVariant = "outline" | "success" | "warning" | "danger" | "info";

function safeApiError(error: unknown): ApiClientError {
  if (error instanceof ApiClientError) return error;
  return new ApiClientError({
    status: 0,
    code: "NETWORK_ERROR",
    message: "Unable to reach the service.",
    validation: undefined,
  });
}

function notFoundError(): ApiClientError {
  return new ApiClientError({
    status: 404,
    code: "CHALLENGE_ORDER_NOT_FOUND",
    message: "The challenge order was not found.",
    validation: undefined,
  });
}

function orderStatusLabel(status: string): string {
  switch (status) {
    case "CREATED":
      return "Order created";
    case "AWAITING_PAYMENT":
      return "Awaiting payment";
    case "PAYMENT_CONFIRMED":
      return "Payment confirmed";
    case "MISMATCH_REVIEW":
      return "Under review";
    case "COMPLETED":
      return "Challenge activated";
    case "CANCELLED":
      return "Order closed";
    case "EXPIRED":
      return "Expired";
    default:
      return "Status unavailable";
  }
}

function asPaymentStatus(payment: PaymentInitiation): ChallengePaymentStatus {
  return Object.freeze({ ...payment, providerStatus: null });
}

function isRetryableStatusError(error: ApiClientError): boolean {
  return error.status === 0 || error.status === 429 || error.status >= 500;
}

function formatPaymentExpiry(value: string | null): string {
  if (value === null) return "Not provided";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : PAYMENT_EXPIRY_FORMATTER.format(date);
}

function useOrder(checkoutId: string, publicOrderId: string | null) {
  const [version, retry] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<Resource<ChallengeOrder>>({ status: "loading" });

  React.useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setState((current) =>
      current.status === "ready" && current.data.publicCheckoutId === checkoutId
        ? current
        : { status: "loading" },
    );

    const request =
      publicOrderId === null
        ? listChallengeOrders({ signal: controller.signal }).then((orders) => {
            const match = orders.find((order) => order.publicCheckoutId === checkoutId);
            if (match === undefined) throw notFoundError();
            return match;
          })
        : getChallengeOrder(publicOrderId, { signal: controller.signal });

    void request
      .then((order) => {
        if (!active) return;
        if (order.publicCheckoutId !== checkoutId) throw notFoundError();
        setState({ status: "ready", data: order });
      })
      .catch((error: unknown) => {
        if (active) setState({ status: "error", error: safeApiError(error) });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [checkoutId, publicOrderId, version]);

  return { state, retry } as const;
}

function useProduct(order: ChallengeOrder | null) {
  const [state, setState] = React.useState<Resource<ChallengeProduct>>({ status: "loading" });

  React.useEffect(() => {
    if (order === null) {
      setState({ status: "loading" });
      return;
    }
    if (order.checkoutKind === "BUNDLE") {
      setState({ status: "loading" });
      return;
    }
    let active = true;
    setState({ status: "loading" });
    void getChallengeProduct(order.challengeProductId)
      .then((product) => {
        if (active) setState({ status: "ready", data: product });
      })
      .catch((error: unknown) => {
        if (active) setState({ status: "error", error: safeApiError(error) });
      });
    return () => {
      active = false;
    };
  }, [order]);

  return state;
}

function ReservationClock({ expiresAt }: { readonly expiresAt: string }) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const remaining = Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000));
  const valid = Number.isFinite(remaining);
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return (
    <div
      className="rounded-md border border-border-strong bg-background-secondary p-3 text-sm"
      role="status"
      aria-live="off"
    >
      <p className="font-semibold">Inventory reservation</p>
      <p className="mt-1 text-muted-foreground">
        {!valid
          ? "Expiry unavailable"
          : remaining > 0
            ? `${minutes}:${String(seconds).padStart(2, "0")} remaining · expires ${formatPaymentExpiry(expiresAt)}`
            : "Reservation time has passed. Refresh the order and payment status for the authoritative outcome."}
      </p>
    </div>
  );
}

function usePaymentPolling(checkoutId: string, enabled: boolean) {
  const [version, restart] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<PaymentPollState>({ status: "checking" });
  const seed = React.useRef<ChallengePaymentStatus | null>(null);

  const acceptInitiation = React.useCallback((payment: PaymentInitiation) => {
    seed.current = asPaymentStatus(payment);
    restart();
  }, []);

  const retry = React.useCallback(() => {
    seed.current = null;
    restart();
  }, []);

  React.useEffect(() => {
    if (!enabled) {
      setState({ status: "checking" });
      return;
    }

    let active = true;
    let timer: number | undefined;
    let lastPayment: ChallengePaymentStatus | undefined;
    const controller = new AbortController();

    const schedule = () => {
      timer = window.setTimeout(() => {
        void load(false);
      }, PAYMENT_POLL_INTERVAL_MS);
    };

    const load = async (initial: boolean) => {
      try {
        const payment = await getChallengePaymentStatus(checkoutId, {
          signal: controller.signal,
        });
        if (!active) return;
        lastPayment = payment;
        setState({ status: "ready", data: payment, connectionInterrupted: false });
        if (!TERMINAL_PAYMENT_STATES.has(payment.status)) schedule();
      } catch (error: unknown) {
        if (!active) return;
        const apiError = safeApiError(error);
        if (initial && apiError.status === 404) {
          setState({ status: "not-started" });
          return;
        }
        if (lastPayment === undefined) {
          setState({ status: "unavailable", error: apiError });
        } else {
          setState({ status: "ready", data: lastPayment, connectionInterrupted: true });
        }
        if (isRetryableStatusError(apiError)) schedule();
      }
    };

    const initialPayment = seed.current;
    seed.current = null;
    if (initialPayment === null) {
      setState({ status: "checking" });
      void load(true);
    } else {
      lastPayment = initialPayment;
      setState({ status: "ready", data: initialPayment, connectionInterrupted: false });
      if (!TERMINAL_PAYMENT_STATES.has(initialPayment.status)) schedule();
    }

    return () => {
      active = false;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [checkoutId, enabled, version]);

  return { state, acceptInitiation, retry } as const;
}

function PaymentPageSkeleton() {
  return (
    <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8" aria-busy="true">
      <Skeleton className="h-8 w-56" />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Skeleton className="h-[30rem] w-full rounded-lg" />
        <Skeleton className="h-80 w-full rounded-lg" />
      </div>
    </ContentContainer>
  );
}

function OrderSummaryCard({
  order,
  product,
}: {
  readonly order: ChallengeOrder;
  readonly product: Resource<ChallengeProduct>;
}) {
  return (
    <Card className="h-fit border-border-strong lg:sticky lg:top-24">
      <CardHeader>
        <CardTitle asChild>
          <h2>Order</h2>
        </CardTitle>
        <CardDescription className="overflow-wrap-anywhere">
          <bdi>{order.publicOrderId}</bdi>
        </CardDescription>
        <CardAction>
          <Badge variant="outline">{orderStatusLabel(order.status)}</Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <dl className="flex flex-col gap-3 text-sm">
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">Challenge</dt>
            <dd className="text-right font-semibold">
              {order.checkoutKind === "BUNDLE"
                ? `${order.quantity} challenge accounts`
                : product.status === "ready"
                  ? "One-step"
                  : product.status === "loading"
                    ? "Loading…"
                    : "Unavailable"}
            </dd>
          </div>
          {order.checkoutKind !== "BUNDLE" && product.status === "ready" ? (
            <div className="flex items-start justify-between gap-4">
              <dt className="text-muted-foreground">Account size</dt>
              <dd className="numeric min-w-0 overflow-wrap-anywhere text-right font-semibold">
                {formatCurrencyForDisplay(product.data.accountSize, product.data.currency)}
              </dd>
            </div>
          ) : null}
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">Base amount</dt>
            <dd className="numeric min-w-0 overflow-wrap-anywhere text-right font-semibold">
              {formatCurrencyForDisplay(order.baseAmount, order.currency)}
            </dd>
          </div>
          <div className="flex items-start justify-between gap-4">
            <dt className="text-muted-foreground">Discount</dt>
            <dd className="numeric min-w-0 overflow-wrap-anywhere text-right font-semibold">
              {formatCurrencyForDisplay(order.discountAmount, order.currency)}
            </dd>
          </div>
        </dl>
        {order.checkoutKind === "BUNDLE" &&
        order.reservationExpiresAt !== null &&
        order.status === "AWAITING_PAYMENT" ? (
          <ReservationClock expiresAt={order.reservationExpiresAt} />
        ) : null}
        <Separator />
        <div className="flex items-end justify-between gap-4">
          <span className="text-sm font-semibold">Amount due</span>
          <strong className="numeric min-w-0 overflow-wrap-anywhere text-right text-2xl tracking-[-0.035em]">
            {formatCurrencyForDisplay(order.finalAmount, order.currency)}
          </strong>
        </div>
        {order.checkoutKind !== "BUNDLE" && product.status === "error" ? (
          <p className="text-caption text-muted-foreground">
            Product details are temporarily unavailable. Order totals are still authoritative.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function ChallengeActivated({ order }: { readonly order: ChallengeOrder }) {
  return (
    <Card className="border-success/45">
      <CardHeader className="gap-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="flex items-start gap-3">
            <span className="payment-state-mark text-success">
              <CheckCircle2Icon aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <CardTitle asChild>
                <h2>Challenge activated</h2>
              </CardTitle>
              <CardDescription>
                Prop Venturas reports this order as completed. No additional payment handoff is
                required.
              </CardDescription>
            </div>
          </div>
          <Badge variant="success" className="w-fit xl:shrink-0">
            Completed
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        <p className="overflow-wrap-anywhere text-sm text-foreground-secondary">
          Order <bdi className="font-semibold text-foreground">{order.publicOrderId}</bdi> is linked
          to your authenticated challenge context.
        </p>
      </CardContent>
      <CardFooter className="flex-wrap">
        <Button asChild>
          <Link to="/app#challenges">View challenge</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/app">View dashboard</Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

function PaymentMethodForm({
  checkoutId,
  onInitiated,
}: {
  readonly checkoutId: string;
  readonly onInitiated: (payment: PaymentInitiation) => void;
}) {
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [accepted, setAccepted] = React.useState(false);
  const [failureCount, setFailureCount] = React.useState(0);
  const submitGuard = React.useRef(false);
  const submitButton = React.useRef<HTMLButtonElement>(null);
  const operation = React.useRef<Readonly<{ signature: string; key: string }> | null>(null);

  // After a failed start the button is disabled while submitting, which drops keyboard focus.
  // Return it to the button (the error alert is announced by its own role) so the retry is one key
  // press away. failureCount stays 0 on first render and on success, so focus is never stolen then.
  React.useEffect(() => {
    if (failureCount > 0 && !submitting) submitButton.current?.focus();
  }, [failureCount, submitting]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitGuard.current || !accepted) return;
    submitGuard.current = true;
    setSubmitting(true);
    setError(null);

    try {
      const signature = checkoutId;
      let idempotencyKey =
        operation.current?.signature === signature ? operation.current.key : undefined;
      if (idempotencyKey === undefined) {
        idempotencyKey = createCommerceIdempotencyKey("payment");
        operation.current = { signature, key: idempotencyKey };
      }
      const payment = await initiateChallengePayment(
        checkoutId,
        idempotencyKey,
        undefined,
        accepted,
      );
      if (
        payment.checkoutId !== checkoutId ||
        (payment.provider !== "NOWPAYMENTS" && payment.provider !== "MOCK")
      ) {
        throw new Error("Payment response did not match the requested checkout.");
      }
      onInitiated(payment);
    } catch (caught: unknown) {
      const apiError = safeApiError(caught);
      setError(
        apiError.status === 0
          ? "The payment service could not be reached. Retry will safely reuse this request."
          : "Payment could not be started. The order remains available for a safe retry.",
      );
      setFailureCount((count) => count + 1);
    } finally {
      submitGuard.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Card className="border-border-strong">
      <CardHeader>
        <CardTitle asChild>
          <h2>Pay with crypto</h2>
        </CardTitle>
        <CardDescription>
          Prop Venturas creates a secure hosted crypto checkout. Choose the supported coin and
          network on the hosted payment page; provider credentials never enter this browser.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form id="payment-method-form" onSubmit={(event) => void handleSubmit(event)}>
          <div className="rounded-md border border-border bg-background-secondary p-4 text-sm">
            <p className="font-semibold">Secure hosted checkout</p>
            <p className="mt-1 text-muted-foreground">
              Your order amount is fixed in USD. The hosted page displays the currently available
              crypto options and payment instructions.
            </p>
          </div>
          <div className="mt-4">
            <CheckoutPolicyAcceptance
              id="accept-checkout-policies"
              checked={accepted}
              disabled={submitting}
              onCheckedChange={setAccepted}
            />
          </div>
        </form>
        {error === null ? null : (
          <Alert>
            <ShieldAlertIcon aria-hidden="true" />
            <AlertTitle>Payment not started</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </CardContent>
      <CardFooter>
        <Button
          ref={submitButton}
          type="submit"
          form="payment-method-form"
          size="lg"
          className="w-full"
          disabled={submitting || !accepted}
        >
          {submitting ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <WalletCardsIcon data-icon="inline-start" aria-hidden="true" />
          )}
          {submitting ? "Opening secure checkout…" : "Pay with crypto"}
        </Button>
      </CardFooter>
    </Card>
  );
}

function statusPresentation(
  status: PaymentStatusValue,
  fulfilled: boolean,
): Readonly<{
  title: string;
  description: string;
  variant: StatusVariant;
  icon: typeof Clock3Icon;
}> {
  switch (status) {
    case "CREATED":
    case "AWAITING_PAYMENT":
      return {
        title: "Awaiting payment",
        description:
          "The invoice is open. Complete payment with the provider, then keep this page available for backend status updates.",
        variant: "info",
        icon: Clock3Icon,
      };
    case "CREATE_UNKNOWN":
      return {
        title: "Confirming your checkout",
        description:
          "The checkout creation result was interrupted. Prop Venturas is confirming it with the payment provider before allowing any retry. Do not pay twice: no new checkout is created while this is checked.",
        variant: "warning",
        icon: RefreshCwIcon,
      };
    case "DETECTED":
      return {
        title: "Payment detected",
        description:
          "Prop Venturas has durable evidence of incoming funds and is waiting for the network and provider to confirm them.",
        variant: "info",
        icon: WalletCardsIcon,
      };
    case "CONFIRMING":
      return {
        title: "Payment processing",
        description:
          "The provider is confirming the payment. Prop Venturas remains the authoritative status source.",
        variant: "info",
        icon: ShieldCheckIcon,
      };
    case "CONFIRMED":
      return {
        title: "Payment confirmed",
        description: fulfilled
          ? "Prop Venturas reports both confirmed payment and completed challenge activation."
          : "Prop Venturas confirms the payment. Challenge activation is still finishing; refresh the order before relying on an account link.",
        variant: "success",
        icon: CheckCircle2Icon,
      };
    case "MISMATCH_REVIEW":
    case "MANUAL_REVIEW":
      return {
        title: "Payment received — under review",
        description:
          "Prop Venturas received payment evidence that requires manual review. No access has been granted yet. Do not submit another payment for this order.",
        variant: "warning",
        icon: ShieldAlertIcon,
      };
    case "EXPIRED":
      return {
        title: "Payment expired",
        description:
          "Prop Venturas reports this invoice as expired. A later provider event will still be evaluated by the backend and is not locally confirmed.",
        variant: "danger",
        icon: Clock3Icon,
      };
    case "FAILED":
      return {
        title: "Payment failed",
        description:
          "Prop Venturas reports an authoritative failed payment state. This order was not fulfilled.",
        variant: "danger",
        icon: XCircleIcon,
      };
    case "REFUNDED":
      return {
        title: "Refunded",
        description:
          "This payment is marked as refunded. Contact support if you need help with this payment.",
        variant: "warning",
        icon: ShieldAlertIcon,
      };
  }
}

function PaymentStatusCard({
  order,
  payment,
  connectionInterrupted,
  onRefreshStatus,
  onRefreshOrder,
}: {
  readonly order: ChallengeOrder;
  readonly payment: ChallengePaymentStatus;
  readonly connectionInterrupted: boolean;
  readonly onRefreshStatus: () => void;
  readonly onRefreshOrder: () => void;
}) {
  const fulfilled = order.status === "COMPLETED";
  const presentation = statusPresentation(payment.status, fulfilled);
  const Icon = presentation.icon;
  const finalState = TERMINAL_PAYMENT_STATES.has(payment.status);

  return (
    <Card className="border-border-strong" aria-live="polite" aria-atomic="true">
      <CardHeader className="gap-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div className="flex items-start gap-3">
            <span
              className={cn(
                "payment-state-mark",
                presentation.variant === "success"
                  ? "text-success"
                  : presentation.variant === "warning"
                    ? "text-warning"
                    : presentation.variant === "danger"
                      ? "text-danger"
                      : "text-info",
              )}
            >
              <Icon aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <CardTitle asChild>
                <h2>{presentation.title}</h2>
              </CardTitle>
              <CardDescription>{presentation.description}</CardDescription>
            </div>
          </div>
          <Badge variant={presentation.variant} className="w-fit xl:shrink-0">
            {presentation.title}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="settlement-rail">
          <dl className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-caption text-muted-foreground">Payment ID</dt>
              <dd className="numeric mt-1 overflow-wrap-anywhere text-sm font-semibold">
                <bdi>{payment.paymentId}</bdi>
              </dd>
            </div>
            <div>
              <dt className="text-caption text-muted-foreground">Checkout</dt>
              <dd className="mt-1 text-sm font-semibold">
                {payment.provider === "NOWPAYMENTS" || payment.provider === "MOCK"
                  ? "Hosted crypto checkout"
                  : `${payment.asset} · historical provider record`}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-muted-foreground">Authoritative amount</dt>
              <dd className="numeric mt-1 text-sm font-semibold">
                {formatCurrencyForDisplay(order.finalAmount, order.currency)}
              </dd>
            </div>
            <div>
              <dt className="text-caption text-muted-foreground">Invoice expiry</dt>
              <dd className="mt-1 text-sm font-semibold">
                {formatPaymentExpiry(payment.expiresAt)}
              </dd>
            </div>
          </dl>
        </div>

        {connectionInterrupted ? (
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Status connection interrupted</AlertTitle>
            <AlertDescription>
              The last backend status remains visible. No failure was inferred from the network
              interruption.
            </AlertDescription>
          </Alert>
        ) : null}

        {payment.status === "MISMATCH_REVIEW" || payment.status === "MANUAL_REVIEW" ? (
          <Alert>
            <HeadphonesIcon aria-hidden="true" />
            <AlertTitle>Support can document the issue</AlertTitle>
            <AlertDescription>
              Support can help trace the order, while durable settlement records remain in control
              of payment state.
            </AlertDescription>
          </Alert>
        ) : null}
      </CardContent>
      <CardFooter className="flex-wrap">
        {!finalState && payment.checkoutLink !== null ? (
          <Button asChild>
            <a
              href={payment.checkoutLink}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              Open crypto checkout
              <ArrowUpRightIcon data-icon="inline-end" aria-hidden="true" />
            </a>
          </Button>
        ) : null}
        {!finalState ? (
          <Button type="button" variant="outline" onClick={onRefreshStatus}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Refresh status
          </Button>
        ) : null}
        {payment.status === "CONFIRMED" ? (
          fulfilled ? (
            <Button asChild>
              <Link to="/app#challenges">View challenge</Link>
            </Button>
          ) : (
            <Button type="button" variant="outline" onClick={onRefreshOrder}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Refresh activation
            </Button>
          )
        ) : null}
        {payment.status === "MISMATCH_REVIEW" || payment.status === "MANUAL_REVIEW" ? (
          <Button asChild variant="outline">
            <Link to="/app/support/new?category=PAYMENT">
              <HeadphonesIcon data-icon="inline-start" aria-hidden="true" />
              Contact support
            </Link>
          </Button>
        ) : null}
        {payment.status === "EXPIRED" || payment.status === "FAILED" ? (
          <Button asChild>
            <Link to="/app/challenges">Choose another challenge</Link>
          </Button>
        ) : null}
        {finalState ? (
          <Button asChild variant="ghost">
            <Link to="/app">View dashboard</Link>
          </Button>
        ) : null}
      </CardFooter>
    </Card>
  );
}

function ClosedOrderState({ order }: { readonly order: ChallengeOrder }) {
  const review = order.status === "MISMATCH_REVIEW";
  const expired = order.status === "EXPIRED";
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>
            {review
              ? "Payment received — under review"
              : expired
                ? "Order expired"
                : "Order is not accepting payment"}
          </h2>
        </CardTitle>
        <CardDescription>
          This state comes from the Prop Venturas order service. The browser has not interpreted
          provider activity.
        </CardDescription>
      </CardHeader>
      <CardFooter className="flex-wrap">
        {review ? (
          <Button asChild variant="outline">
            <Link to="/app/support/new?category=PAYMENT">Contact support</Link>
          </Button>
        ) : (
          <Button asChild>
            <Link to="/app/challenges">Choose another challenge</Link>
          </Button>
        )}
        <Button asChild variant="ghost">
          <Link to="/app">View dashboard</Link>
        </Button>
      </CardFooter>
    </Card>
  );
}

function PaymentExperience({
  checkoutId,
  order,
  retryOrder,
}: {
  readonly checkoutId: string;
  readonly order: ChallengeOrder;
  readonly retryOrder: () => void;
}) {
  const payment = usePaymentPolling(checkoutId, true);
  const confirmationRefresh = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (
      payment.state.status === "ready" &&
      payment.state.data.status === "CONFIRMED" &&
      order.status !== "COMPLETED" &&
      confirmationRefresh.current !== payment.state.data.paymentId
    ) {
      confirmationRefresh.current = payment.state.data.paymentId;
      retryOrder();
    }
  }, [order.status, payment.state, retryOrder]);

  if (payment.state.status === "checking") {
    return (
      <Card aria-busy="true" aria-label="Checking payment status">
        <CardHeader>
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-4 w-full max-w-lg" />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-11 w-48" />
        </CardContent>
      </Card>
    );
  }

  if (payment.state.status === "unavailable") {
    return (
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Payment status temporarily unavailable</h2>
          </CardTitle>
          <CardDescription>
            No payment outcome was inferred. Reconnect to ask Prop Venturas for the durable status.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Status not loaded</AlertTitle>
            <AlertDescription>
              {payment.state.error.status === 0
                ? "The payment service could not be reached."
                : "The payment service did not return a usable status."}
            </AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button type="button" variant="outline" onClick={payment.retry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Retry status
          </Button>
        </CardFooter>
      </Card>
    );
  }

  if (payment.state.status === "not-started") {
    if (order.status === "COMPLETED") return <ChallengeActivated order={order} />;
    if (order.status !== "AWAITING_PAYMENT" && order.status !== "CREATED") {
      return <ClosedOrderState order={order} />;
    }
    return <PaymentMethodForm checkoutId={checkoutId} onInitiated={payment.acceptInitiation} />;
  }

  return (
    <PaymentStatusCard
      order={order}
      payment={payment.state.data}
      connectionInterrupted={payment.state.connectionInterrupted}
      onRefreshStatus={payment.retry}
      onRefreshOrder={retryOrder}
    />
  );
}

function PaymentContent({
  checkoutId,
  publicOrderId,
}: {
  readonly checkoutId: string;
  readonly publicOrderId: string | null;
}) {
  const order = useOrder(checkoutId, publicOrderId);
  const product = useProduct(order.state.status === "ready" ? order.state.data : null);

  if (order.state.status === "loading") return <PaymentPageSkeleton />;
  if (order.state.status === "error") {
    return (
      <ContentContainer className="py-8 sm:py-12">
        <Card className="mx-auto max-w-2xl">
          <CardHeader>
            <CardTitle asChild>
              <h1>Order unavailable</h1>
            </CardTitle>
            <CardDescription>
              Prop Venturas could not return an order owned by this authenticated trader.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Alert>
              <ShieldAlertIcon aria-hidden="true" />
              <AlertTitle>No payment state shown</AlertTitle>
              <AlertDescription>
                No provider or payment outcome was inferred from an unavailable order.
              </AlertDescription>
            </Alert>
          </CardContent>
          <CardFooter className="flex-wrap">
            <Button type="button" variant="outline" onClick={order.retry}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Retry order
            </Button>
            <Button asChild variant="ghost">
              <Link to="/app/challenges">Challenge catalog</Link>
            </Button>
          </CardFooter>
        </Card>
      </ContentContainer>
    );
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
        title="Payment status"
        description="Complete the provider handoff and follow the durable Prop Venturas payment and fulfillment state."
        aside={<Badge variant="outline">Backend monitored</Badge>}
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <PaymentExperience
          checkoutId={checkoutId}
          order={order.state.data}
          retryOrder={order.retry}
        />
        <OrderSummaryCard order={order.state.data} product={product} />
      </div>
    </ContentContainer>
  );
}

export function PaymentStatusRoute() {
  const { checkoutId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const publicOrderId = searchParams.get("order");
  useDocumentMeta(
    "Payment Status — Prop Venturas",
    "Follow an authoritative Prop Venturas challenge order and crypto payment status.",
  );
  return (
    <CommerceShell sectionLabel="Payment status">
      <PaymentContent checkoutId={checkoutId} publicOrderId={publicOrderId} />
    </CommerceShell>
  );
}
