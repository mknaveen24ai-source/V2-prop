import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import { Input } from "@propfirm/ui/components/input";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { getChallengeProduct, type ChallengeProduct } from "../lib/public-api";
import {
  previewWeeklyCoupon,
  type CouponPreview,
  type PromotionalObligation,
  billingDashboard,
  purchaseSubscription,
  createBillingInvoice,
  billingRetryKey,
  billingError,
} from "../lib/billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { DEFAULT_PURCHASE_WEEKS, RollingCheckoutPanel } from "../components/rolling-checkout-panel";
import { isRollingBillingDashboard } from "../lib/rolling-billing-api";
import { policyPath } from "../lib/policy-api";
export function WeeklyCheckoutRoute() {
  useDocumentMeta(
    "Weekly Checkout — Prop Venturas",
    "Start a weekly One-Step evaluation during the UTC payment window.",
  );
  const { productId } = useParams(),
    navigate = useNavigate(),
    guard = useRef(false);
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<CouponPreview | null>(null);
  const [grant, setGrant] = useState<PromotionalObligation | null>(null);
  const [applying, setApplying] = useState(false);
  const applySequence = useRef(0);
  const [product, setProduct] = useState<ChallengeProduct | null>(null),
    [open, setOpen] = useState(false),
    [rolling, setRolling] = useState(false),
    [code, setCode] = useState(""),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [version, setVersion] = useState(0),
    [activation, setActivation] = useState<string | null>(null),
    [acceptedPolicies, setAcceptedPolicies] = useState(false);
  useEffect(() => {
    let active = true;
    setProduct(null);
    setCoupon(null);
    setGrant(null);
    applySequence.current++;
    setOpen(false);
    setError(null);
    void Promise.all([getChallengeProduct(productId ?? ""), billingDashboard()])
      .then(([p, b]) => {
        if (active) {
          setProduct(p);
          if (isRollingBillingDashboard(b)) {
            setRolling(true);
          } else {
            setRolling(false);
            setOpen(b.paymentWindowOpen);
            setActivation(b.nextEligibleWeek);
          }
        }
      })
      .catch((e) => {
        if (active) setError(billingError(e));
      });
    return () => {
      active = false;
    };
  }, [productId, version]);
  async function applyCoupon() {
    if (!product || guard.current) return;
    const sequence = ++applySequence.current;
    setApplying(true);
    setError(null);
    setCoupon(null);
    try {
      const preview = await previewWeeklyCoupon(product.id, couponInput.trim());
      if (sequence === applySequence.current) {
        setCoupon(preview);
        setCode("");
      }
    } catch (e) {
      if (sequence === applySequence.current) setError(billingError(e));
    } finally {
      if (sequence === applySequence.current) setApplying(false);
    }
  }
  async function purchase() {
    if (guard.current || !product || applying || grant || !acceptedPolicies) return;
    if (
      !window.confirm(
        coupon?.free
          ? "Claim this free evaluation? Trading begins next Monday 00:00 UTC."
          : `Create a weekly subscription invoice for ${formatCurrencyForDisplay(coupon?.finalAmount ?? product.basePrice, "USD")}?`,
      )
    )
      return;
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      const scope = `purchase:${product.id}:${code.trim().toUpperCase()}:${coupon?.couponCode ?? ""}:${activation}`;
      const o = coupon
        ? await purchaseSubscription(product.id, code.trim(), billingRetryKey(scope), coupon)
        : await purchaseSubscription(product.id, code.trim(), billingRetryKey(scope));
      if (coupon && o.amount !== coupon.finalAmount)
        throw new Error("COUPON_ORIGINAL_PRICE_CHANGED");
      if (coupon?.free && o.state !== "PROMOTED") throw new Error("COUPON_ORIGINAL_PRICE_CHANGED");
      if (o.state === "PROMOTED") {
        if (!o.evaluationChallengeId)
          throw new Error("The grant is not complete. Retry with the same request.");
        setGrant(o);
        return;
      }
      const p = await createBillingInvoice(
        o.obligationId,
        billingRetryKey(`invoice:${o.obligationId}`),
      );
      sessionStorage.setItem(`prop-venturas:billing:payment-scope:${p.paymentId}`, scope);
      void navigate(`/app/billing/payments/${p.paymentId}`);
    } catch (e) {
      setError(billingError(e));
    } finally {
      setBusy(false);
      guard.current = false;
    }
  }
  return (
    <CommerceShell sectionLabel="Weekly checkout">
      <ContentContainer className="py-6">
        <Card className="mx-auto max-w-xl">
          <CardHeader>
            <CardTitle asChild>
              <h2>Start a weekly One-Step evaluation</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {error && <p role="alert">{error}</p>}
            {!product && !error && <p role="status">Loading product…</p>}
            {product && (
              <>
                <p>
                  {formatCurrencyForDisplay(product.accountSize, "USD")} account ·{" "}
                  {formatCurrencyForDisplay(product.basePrice, "USD")} per week
                </p>
                {rolling ? (
                  <RollingCheckoutPanel
                    intent={{ kind: "purchase", productId: product.id }}
                    offeredWeeks={DEFAULT_PURCHASE_WEEKS}
                  />
                ) : null}
                {rolling ? null : (
                  <>
                    <p>
                      Purchases and renewals are open Saturday 00:00 through Monday 00:00 UTC
                      exclusive. Your first subscription week begins next Monday at 00:00 UTC.
                    </p>
                    <p>
                      Trading runs Monday–Friday during approved instrument sessions. Friday
                      positions close 15 minutes before each instrument's market close.
                    </p>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void applyCoupon();
                      }}
                      className="flex flex-col gap-2"
                    >
                      <p>
                        This coupon gives a discount for this week only. Future weeks require a new
                        coupon.
                      </p>
                      <label htmlFor="coupon-code">Coupon code</label>
                      <Input
                        id="coupon-code"
                        maxLength={64}
                        value={couponInput}
                        disabled={busy || !!grant}
                        onChange={(e) => {
                          applySequence.current++;
                          setApplying(false);
                          setCoupon(null);
                          setCouponInput(e.target.value);
                        }}
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="submit"
                          variant="outline"
                          disabled={busy || applying || !couponInput.trim() || !open || !!grant}
                        >
                          {applying ? "Checking coupon…" : "Apply coupon"}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={busy || !!grant}
                          onClick={() => {
                            applySequence.current++;
                            setApplying(false);
                            setCoupon(null);
                            setCouponInput("");
                          }}
                        >
                          Remove coupon
                        </Button>
                      </div>
                    </form>
                    <div aria-live="polite" className="min-h-28">
                      {coupon ? (
                        <>
                          <p>{coupon.free ? "100% DISCOUNT APPLIED" : coupon.campaignName}</p>
                          <p>{coupon.description}</p>
                          <dl>
                            <div className="flex justify-between">
                              <dt>Regular price</dt>
                              <dd>{formatCurrencyForDisplay(coupon.baseAmount, "USD")}</dd>
                            </div>
                            <div className="flex justify-between">
                              <dt>Coupon discount</dt>
                              <dd>−{formatCurrencyForDisplay(coupon.discountAmount, "USD")}</dd>
                            </div>
                            <div className="flex justify-between">
                              <dt>Total</dt>
                              <dd>
                                <strong>
                                  {formatCurrencyForDisplay(coupon.finalAmount, "USD")}
                                </strong>
                              </dd>
                            </div>
                          </dl>
                        </>
                      ) : (
                        <p>Apply a coupon to see your confirmed price.</p>
                      )}
                    </div>
                    {grant && (
                      <div role="status">
                        <p>Free evaluation created: {grant.evaluationChallengeId}</p>
                        <p>
                          Trading begins {new Date(grant.periodStart).toUTCString()} (next Monday
                          00:00 UTC).
                        </p>
                        <Button asChild>
                          <Link to="/app">View Trader dashboard</Link>
                        </Button>
                      </div>
                    )}
                    <label htmlFor="affiliate-code" className="block">
                      Affiliate code (optional)
                    </label>
                    <Input
                      id="affiliate-code"
                      value={code}
                      disabled={busy || !!coupon || !!grant}
                      onChange={(e) => setCode(e.target.value)}
                      maxLength={100}
                    />
                    <p>
                      Codes and product eligibility are validated by Prop Venturas before creating
                      an obligation. Funded recovery uses the exact flat 3× weekly unlocking fee
                      shown in subscriptions.
                    </p>
                    {!open && <p role="status">The payment window is closed.</p>}
                    <div className="flex items-start gap-2">
                      <Checkbox
                        id="accept-checkout-policies"
                        checked={acceptedPolicies}
                        disabled={busy || !!grant}
                        onCheckedChange={(checked) => setAcceptedPolicies(checked === true)}
                      />
                      <label htmlFor="accept-checkout-policies">
                        I agree to the{" "}
                        <a href={policyPath("TERMS")} target="_blank" rel="noopener noreferrer">
                          Terms
                        </a>
                        , the{" "}
                        <a href={policyPath("REFUND")} target="_blank" rel="noopener noreferrer">
                          Refund Policy
                        </a>{" "}
                        and the{" "}
                        <a
                          href={policyPath("RISK_DISCLOSURE")}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Risk Disclosure
                        </a>
                        .
                      </label>
                    </div>
                    <Button
                      disabled={
                        !open ||
                        !acceptedPolicies ||
                        busy ||
                        applying ||
                        !!grant ||
                        product.model !== "ONE_STEP" ||
                        product.inventory.soldOut ||
                        product.inventory.mode === "CONFIGURATION_ERROR"
                      }
                      onClick={() => void purchase()}
                    >
                      {busy
                        ? coupon?.free
                          ? "Claiming evaluation…"
                          : "Creating invoice…"
                        : coupon?.free
                          ? "Claim Free Evaluation"
                          : "Create Payment Invoice"}
                    </Button>
                  </>
                )}
              </>
            )}
            <Button variant="outline" disabled={busy} onClick={() => setVersion((v) => v + 1)}>
              Refresh availability
            </Button>
          </CardContent>
        </Card>
      </ContentContainer>
    </CommerceShell>
  );
}
