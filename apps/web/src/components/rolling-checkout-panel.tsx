import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  RollingObligationView,
  RollingQuoteResponse,
} from "@propfirm/contracts/rolling-billing";
import { Button } from "@propfirm/ui/components/button";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import { Input } from "@propfirm/ui/components/input";
import { ApiClientError } from "../lib/api-client";
import { billingRetryKey, clearBillingRetryKey, createBillingInvoice } from "../lib/billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { policyPath } from "../lib/policy-api";
import {
  issueRollingFundedActivation,
  issueRollingPurchase,
  issueRollingRenewal,
  readRollingQuote,
  RollingStaleQuoteError,
  rollingIntentScope,
} from "../lib/rolling-billing-api";
import { rollingFieldError } from "../lib/rolling-field-errors";
import { useRollingCapability } from "../lib/rolling-capability";

export type RollingCheckoutIntent =
  | { readonly kind: "purchase"; readonly productId: string }
  | { readonly kind: "renewal"; readonly subscriptionId: string }
  | { readonly kind: "funded-activation"; readonly fundedAccountId: string };

/** Weeks offered for a new purchase before the server has answered (spec 9: 1, 2, 3 or 4 weeks). */
export const DEFAULT_PURCHASE_WEEKS: readonly number[] = [1, 2, 3, 4];

function intentTarget(intent: RollingCheckoutIntent): string {
  if (intent.kind === "purchase") return intent.productId;
  if (intent.kind === "renewal") return intent.subscriptionId;
  return intent.fundedAccountId;
}

/** A definitive server refusal is final for that intent; anything else stays an uncertain outcome. */
function isDefinitiveRefusal(error: unknown): boolean {
  if (error instanceof RollingStaleQuoteError) return true;
  return (
    error instanceof ApiClientError &&
    error.code !== undefined &&
    error.code !== "IDEMPOTENCY_CONFLICT" &&
    error.status >= 400 &&
    error.status < 500
  );
}

type Quote =
  | { readonly status: "none" }
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly weeks: number;
      readonly code: string;
      readonly quote: RollingQuoteResponse;
    };

/**
 * One weekly checkout for a purchase, a renewal or a paid Funded activation. The weeks, price and
 * net come from the server; the client never derives a duration or an amount. A quote is valid
 * only for the exact selection it was read for, the retry key is scoped to that exact intent, and
 * nothing is shown as paid until the server issued the obligation. While the server does not offer
 * the rolling action the panel shows an unavailable state and sends nothing.
 */
export function RollingCheckoutPanel({
  intent,
  offeredWeeks,
  disabledReason,
}: {
  readonly intent: RollingCheckoutIntent;
  readonly offeredWeeks: readonly number[];
  /** A server decision (for example `canRenew` false) that blocks this action; shown verbatim. */
  readonly disabledReason?: string | null;
}) {
  const navigate = useNavigate();
  const capability = useRollingCapability(
    intent.kind === "funded-activation" ? "fundedActivation" : "rollingSale",
  );
  const [weeks, setWeeks] = useState<number | null>(offeredWeeks[0] ?? null);
  const [affiliateCode, setAffiliateCode] = useState("");
  const [couponCode, setCouponCode] = useState("");
  const [affiliateError, setAffiliateError] = useState<string | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [issued, setIssued] = useState<RollingObligationView | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [quote, setQuote] = useState<Quote>({ status: "none" });
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const sequence = useRef(0);
  const issuedScope = useRef("");
  const target = intentTarget(intent);
  const offered = offeredWeeks.join(",");
  const needsQuote = intent.kind !== "funded-activation";
  // Fail closed: only an AVAILABLE server capability offers the action (UNKNOWN = still reading).
  const unavailable = capability !== "AVAILABLE";

  // A different account, product or subscription is a different intent.
  useEffect(() => {
    sequence.current++;
    setQuote({ status: "none" });
    setMessage(null);
    setAffiliateError(null);
    setCouponError(null);
    setIssued(null);
    setCouponCode("");
    setAccepted(false);
    setWeeks(offeredWeeks[0] ?? null);
  }, [target, offered]);

  const currentCode = intent.kind === "purchase" ? affiliateCode.trim() : "";
  const currentCoupon = intent.kind === "funded-activation" ? "" : couponCode.trim();
  const quoteIsCurrent =
    quote.status === "ready" && quote.weeks === weeks && quote.code === currentCode;

  function invalidate() {
    sequence.current++;
    setQuote({ status: "none" });
    setMessage(null);
    setAffiliateError(null);
    setCouponError(null);
    setIssued(null);
  }

  function showError(error: unknown) {
    const mapped = rollingFieldError(error);
    if (mapped.field === "affiliate") setAffiliateError(mapped.message);
    else if (mapped.field === "coupon") setCouponError(mapped.message);
    else setMessage(mapped.message);
  }

  async function reviewPrice(selectedWeeks: number) {
    if (intent.kind === "funded-activation") return;
    const request = ++sequence.current;
    setQuote({ status: "loading" });
    setMessage(null);
    try {
      const result = await readRollingQuote({
        weeks: selectedWeeks,
        ...(intent.kind === "purchase"
          ? { productId: intent.productId, ...(currentCode ? { affiliateCode: currentCode } : {}) }
          : { subscriptionId: intent.subscriptionId }),
      });
      if (request !== sequence.current) return;
      setQuote({ status: "ready", weeks: selectedWeeks, code: currentCode, quote: result });
    } catch (error) {
      if (request !== sequence.current) return;
      setQuote({ status: "none" });
      showError(error);
    }
  }

  async function openInvoice(obligation: RollingObligationView, scope: string) {
    const invoice = await createBillingInvoice(
      obligation.obligationId,
      billingRetryKey(`invoice:${obligation.obligationId}`),
    );
    clearBillingRetryKey(scope);
    sessionStorage.setItem(`prop-venturas:billing:payment-scope:${invoice.paymentId}`, scope);
    void navigate(`/app/billing/payments/${invoice.paymentId}`);
  }

  /** Second step for a coupon: the server-priced obligation is confirmed, then invoiced. */
  async function continueToInvoice() {
    if (guard.current || issued === null) return;
    guard.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await openInvoice(issued, issuedScope.current);
    } catch (error) {
      showError(error);
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (guard.current || weeks === null) return;
    if (needsQuote && !(quote.status === "ready" && quoteIsCurrent)) return;
    const readyQuote = quote.status === "ready" ? quote.quote : null;
    // The quote does not price coupons: with a coupon the server prices the invoice and the
    // result is shown for confirmation before payment instead of a client-confirmed net.
    const withCoupon = currentCoupon !== "";
    const net = withCoupon ? undefined : readyQuote?.net;
    const scope = rollingIntentScope({
      kind: intent.kind,
      target,
      weeks,
      affiliateCode: currentCode || undefined,
      couponCode: currentCoupon || undefined,
      expectedNetAmount: net,
    });
    guard.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const key = billingRetryKey(scope);
      const obligation =
        intent.kind === "purchase"
          ? await issueRollingPurchase(
              {
                productId: intent.productId,
                weeks,
                ...(currentCode ? { affiliateCode: currentCode } : {}),
                ...(withCoupon ? { couponCode: currentCoupon } : {}),
                ...(net === undefined ? {} : { expectedNetAmount: net }),
                acceptCheckoutPolicies: true,
              },
              key,
            )
          : intent.kind === "renewal"
            ? await issueRollingRenewal(
                intent.subscriptionId,
                {
                  weeks,
                  ...(withCoupon ? { couponCode: currentCoupon } : {}),
                  ...(net === undefined ? {} : { expectedNetAmount: net }),
                },
                key,
              )
            : await issueRollingFundedActivation(
                {
                  fundedAccountId: intent.fundedAccountId,
                  weeks,
                  acceptCheckoutPolicies: true,
                },
                key,
              );
      if (net !== undefined && obligation.amount !== net) {
        // The server issued a different net than the confirmed one: never present it as confirmed.
        throw new RollingStaleQuoteError();
      }
      if (withCoupon) {
        issuedScope.current = scope;
        setIssued(obligation);
        return;
      }
      await openInvoice(obligation, scope);
    } catch (error) {
      if (isDefinitiveRefusal(error)) clearBillingRetryKey(scope);
      if (error instanceof RollingStaleQuoteError) invalidate();
      showError(error);
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }

  const heading =
    intent.kind === "purchase"
      ? "Start with weekly coverage"
      : intent.kind === "renewal"
        ? "Renew weekly coverage"
        : "Activate this Funded account";
  const blockedByPolicy = quote.status === "ready" ? quote.quote.policyBlockedReason : null;
  const canSubmit =
    !busy &&
    weeks !== null &&
    !unavailable &&
    !disabledReason &&
    blockedByPolicy === null &&
    (!needsQuote || quoteIsCurrent) &&
    (intent.kind === "renewal" || accepted);

  if (unavailable) {
    return (
      <section
        aria-label={heading}
        className="rounded-md border border-border bg-background-secondary p-4 text-sm"
      >
        <h3 className="font-semibold">{heading}</h3>
        <p role="status" className="mt-2">
          {capability === "UNKNOWN"
            ? "Checking whether weekly billing is available."
            : "Rolling weekly billing is not available yet. No payment can be created from this page."}
        </p>
      </section>
    );
  }

  return (
    <section
      aria-label={heading}
      className="flex flex-col gap-3 rounded-md border border-border bg-background-secondary p-4 text-sm"
    >
      <h3 className="font-semibold">{heading}</h3>
      <p>
        Each purchased week is 168 continuous hours. Coverage is committed only after verified
        payment; renewing early keeps your remaining time.
      </p>
      {disabledReason ? <p role="status">{disabledReason}</p> : null}
      {offeredWeeks.length === 0 ? (
        <p role="status">No renewal length is offered for this account right now.</p>
      ) : (
        <fieldset className="flex flex-wrap gap-3" disabled={busy}>
          <legend className="mb-1 text-caption text-muted-foreground">Weeks</legend>
          {offeredWeeks.map((option) => (
            <label key={option} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name={`weeks-${target}`}
                value={option}
                checked={weeks === option}
                onChange={() => {
                  setWeeks(option);
                  invalidate();
                }}
              />
              {option} {option === 1 ? "week" : "weeks"}
            </label>
          ))}
        </fieldset>
      )}
      {intent.kind === "purchase" ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`affiliate-${target}`}>Affiliate code (optional)</label>
          <Input
            id={`affiliate-${target}`}
            value={affiliateCode}
            maxLength={100}
            disabled={busy}
            aria-invalid={affiliateError !== null}
            aria-describedby={affiliateError === null ? undefined : `affiliate-error-${target}`}
            onChange={(event) => {
              setAffiliateCode(event.target.value);
              invalidate();
            }}
          />
          {affiliateError ? (
            <p id={`affiliate-error-${target}`} role="alert">
              {affiliateError}
            </p>
          ) : null}
        </div>
      ) : null}
      {intent.kind === "funded-activation" ? null : (
        <div className="flex flex-col gap-1">
          <label htmlFor={`coupon-${target}`}>Coupon code (optional)</label>
          <Input
            id={`coupon-${target}`}
            value={couponCode}
            maxLength={64}
            disabled={busy}
            aria-invalid={couponError !== null}
            aria-describedby={couponError === null ? undefined : `coupon-error-${target}`}
            onChange={(event) => {
              setCouponCode(event.target.value);
              invalidate();
            }}
          />
          {couponError ? (
            <p id={`coupon-error-${target}`} role="alert">
              {couponError}
            </p>
          ) : null}
        </div>
      )}
      {intent.kind === "funded-activation" ? (
        <p>
          The Funded activation fee follows the account&apos;s origin and is shown on the invoice
          before you pay. Evaluation time never transfers into Funded.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={busy || weeks === null || quote.status === "loading"}
            onClick={() => weeks !== null && void reviewPrice(weeks)}
          >
            {quote.status === "loading" ? "Checking price…" : "Review price"}
          </Button>
        </div>
      )}
      <div aria-live="polite" className="min-h-6">
        {quote.status === "ready" && quoteIsCurrent ? (
          <dl className="grid grid-cols-2 gap-1">
            <dt>Weekly price (version {quote.quote.priceVersion})</dt>
            <dd className="numeric">{formatCurrencyForDisplay(quote.quote.unitPrice, "USD")}</dd>
            <dt>
              Subtotal, {quote.quote.weeks} {quote.quote.weeks === 1 ? "week" : "weeks"}
            </dt>
            <dd className="numeric">{formatCurrencyForDisplay(quote.quote.gross, "USD")}</dd>
            <dt>
              Discount
              {quote.quote.discount.source === "NONE" ? "" : " (affiliate code)"}
            </dt>
            <dd className="numeric">
              −{formatCurrencyForDisplay(quote.quote.discount.discount, "USD")}
            </dd>
            <dt className="font-semibold">
              {currentCoupon === "" ? "Total" : "Total before coupon"}
            </dt>
            <dd className="numeric font-semibold">
              {formatCurrencyForDisplay(quote.quote.net, "USD")}
            </dd>
          </dl>
        ) : null}
        {quote.status === "ready" && quoteIsCurrent && currentCoupon !== "" ? (
          <p>
            The server applies the coupon when the invoice is created and shows the final total for
            your confirmation before payment.
          </p>
        ) : null}
        {issued !== null ? (
          <dl aria-label="Server-priced invoice" className="grid grid-cols-2 gap-1">
            <dt>Subtotal</dt>
            <dd className="numeric">{formatCurrencyForDisplay(issued.baseAmount, "USD")}</dd>
            <dt>
              Discount
              {issued.discountSource === "COUPON"
                ? " (coupon)"
                : issued.discountSource === "NONE"
                  ? ""
                  : " (affiliate code)"}
            </dt>
            <dd className="numeric">−{formatCurrencyForDisplay(issued.discountAmount, "USD")}</dd>
            <dt className="font-semibold">Total to pay</dt>
            <dd className="numeric font-semibold">
              {formatCurrencyForDisplay(issued.amount, "USD")}
            </dd>
          </dl>
        ) : null}
        {blockedByPolicy !== null ? (
          <p role="alert">
            This purchase is not available without a recorded referral. No invoice can be created.
          </p>
        ) : null}
        {message ? <p role="alert">{message}</p> : null}
      </div>
      {intent.kind !== "renewal" ? (
        <div className="flex items-start gap-2">
          <Checkbox
            id={`accept-policies-${target}`}
            checked={accepted}
            disabled={busy}
            onCheckedChange={(checked) => setAccepted(checked === true)}
          />
          <label htmlFor={`accept-policies-${target}`}>
            I agree to the{" "}
            <a href={policyPath("TERMS")} target="_blank" rel="noopener noreferrer">
              Terms
            </a>
            , the{" "}
            <a href={policyPath("REFUND")} target="_blank" rel="noopener noreferrer">
              Refund Policy
            </a>{" "}
            and the{" "}
            <a href={policyPath("RISK_DISCLOSURE")} target="_blank" rel="noopener noreferrer">
              Risk Disclosure
            </a>
            .
          </label>
        </div>
      ) : null}
      {issued !== null ? (
        issued.state === "DUE" ? (
          <Button type="button" disabled={busy} onClick={() => void continueToInvoice()}>
            {busy ? "Creating invoice…" : "Continue to payment"}
          </Button>
        ) : (
          <p role="status">
            The server granted this coupon without a payment. Check your billing history for the
            result.
          </p>
        )
      ) : (
        <Button type="button" disabled={!canSubmit} onClick={() => void submit()}>
          {busy ? "Creating invoice…" : "Create payment invoice"}
        </Button>
      )}
    </section>
  );
}
