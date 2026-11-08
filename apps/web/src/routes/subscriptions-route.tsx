import { Input } from "@propfirm/ui/components/input";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { Alert, AlertTitle, AlertDescription } from "@propfirm/ui/components/alert";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import {
  previewBillingCoupon,
  type CouponPreview,
  billingDashboard,
  createBillingObligation,
  createBillingInvoice,
  billingRetryKey,
  billingError,
  type BillingDashboardResponse,
  type SubscriptionView,
} from "../lib/billing-api";
import { RollingBillingView } from "../components/rolling-billing-view";
import { isRollingBillingDashboard } from "../lib/rolling-billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { formatUtcBillingTime as utc } from "../lib/date-display";
function SubscriptionCoupon({
  s,
  disabled,
  onApply,
  onBusy,
}: {
  s: SubscriptionView;
  disabled: boolean;
  onApply: (p: CouponPreview | null) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [code, setCode] = useState(""),
    [preview, setPreview] = useState<CouponPreview | null>(null),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const purpose = s.fundedUnlockEligible ? "FUNDED_UNLOCK" : "SUBSCRIPTION_RENEWAL";
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!s.productId) return;
        const request = ++sequence.current;
        setBusy(true);
        onBusy(true);
        setError(null);
        void previewBillingCoupon({
          productId: s.productId,
          subscriptionId: s.subscriptionId,
          purpose,
          couponCode: code,
        })
          .then((p) => {
            if (request === sequence.current) {
              setPreview(p);
              onApply(p);
            }
          })
          .catch((e) => {
            if (request === sequence.current) setError(billingError(e));
          })
          .finally(() => {
            if (request === sequence.current) {
              setBusy(false);
              onBusy(false);
            }
          });
      }}
    >
      <p>This coupon gives a discount for this week only. Future weeks require a new coupon.</p>
      <label htmlFor={`coupon-${s.subscriptionId}`}>
        Coupon for {purpose === "FUNDED_UNLOCK" ? "funded unlock" : "renewal"}
      </label>
      <Input
        id={`coupon-${s.subscriptionId}`}
        maxLength={64}
        value={code}
        disabled={disabled}
        onChange={(e) => {
          sequence.current++;
          setBusy(false);
          onBusy(false);
          setCode(e.target.value);
          setPreview(null);
          onApply(null);
        }}
      />
      <div className="flex gap-2">
        <Button type="submit" variant="outline" disabled={disabled || busy || !code.trim()}>
          {busy ? "Checking…" : "Apply coupon"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={disabled}
          onClick={() => {
            sequence.current++;
            setBusy(false);
            onBusy(false);
            setPreview(null);
            setCode("");
            onApply(null);
          }}
        >
          Remove coupon
        </Button>
      </div>
      <div className="min-h-12" aria-live="polite">
        {preview && (
          <p>
            {preview.campaignName}: {formatCurrencyForDisplay(preview.baseAmount, "USD")} −{" "}
            {formatCurrencyForDisplay(preview.discountAmount, "USD")} ={" "}
            {formatCurrencyForDisplay(preview.finalAmount, "USD")}
            {preview.free ? " · Authorized free period" : ""}
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </form>
  );
}
export function SubscriptionsRoute() {
  useDocumentMeta(
    "Weekly Subscriptions — Prop Venturas",
    "Review authoritative weekly subscription and payment information.",
  );
  const [data, setData] = useState<BillingDashboardResponse | null>(null),
    [error, setError] = useState<string | null>(null),
    [refresh, setRefresh] = useState(0),
    [busy, setBusy] = useState<string | null>(null);
  const [page, setPage] = useState(0),
    [loading, setLoading] = useState(false);
  const [checkingCoupons, setCheckingCoupons] = useState(false);
  const [coupons, setCoupons] = useState<Record<string, CouponPreview | null>>({});
  const [success, setSuccess] = useState<string | null>(null);
  const guard = useRef(false),
    navigate = useNavigate();
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    void billingDashboard(c.signal, page)
      .then((d) => {
        if (!c.signal.aborted) {
          setData(d);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) {
          setData(null);
          setLoading(false);
          setError(billingError(e));
        }
      });
    return () => c.abort();
  }, [refresh, page]);
  async function pay(s: SubscriptionView, purpose: "SUBSCRIPTION_RENEWAL" | "FUNDED_UNLOCK") {
    if (guard.current || checkingCoupons || !data || isRollingBillingDashboard(data)) return;
    const promotion = coupons[`${s.subscriptionId}:${purpose}`];
    const amount =
      promotion?.finalAmount ?? (purpose === "FUNDED_UNLOCK" ? s.fundedUnlockFee : s.weeklyFee);
    if (
      !window.confirm(
        promotion?.free
          ? "Apply the authorized free period to this subscription? Independent risk and compliance restrictions still apply."
          : `Create a ${purpose === "FUNDED_UNLOCK" ? "funded unlock" : "renewal"} invoice for ${formatCurrencyForDisplay(amount, "USD")}?`,
      )
    )
      return;
    guard.current = true;
    setBusy(s.subscriptionId);
    setError(null);
    try {
      const key = billingRetryKey(
        `${s.subscriptionId}:${purpose}:${data.nextEligibleWeek}:${promotion?.couponCode ?? ""}`,
      );
      const o = promotion
        ? await createBillingObligation(s.subscriptionId, purpose, key, promotion)
        : await createBillingObligation(s.subscriptionId, purpose, key);
      if (promotion && o.amount !== promotion.finalAmount)
        throw new Error("COUPON_ORIGINAL_PRICE_CHANGED");
      if (promotion?.free && o.state !== "PROMOTED")
        throw new Error("COUPON_ORIGINAL_PRICE_CHANGED");
      if (o.state === "PROMOTED") {
        setSuccess(
          "The authorized free weekly period was granted to your existing subscription. Trading remains subject to the UTC period and risk checks.",
        );
        return;
      }
      const p = await createBillingInvoice(
        o.obligationId,
        billingRetryKey(`invoice:${o.obligationId}`),
      );
      void navigate(`/app/billing/payments/${p.paymentId}`);
    } catch (e) {
      setError(billingError(e));
    } finally {
      guard.current = false;
      setBusy(null);
      setRefresh((v) => v + 1);
    }
  }
  return (
    <CommerceShell sectionLabel="Subscriptions">
      <ContentContainer className="flex flex-col gap-6 py-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Weekly subscriptions</h1>
          <Button
            variant="outline"
            onClick={() => {
              setError(null);
              setRefresh((v) => v + 1);
            }}
          >
            Refresh billing
          </Button>
        </div>
        {success && <p role="status">{success}</p>}
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Billing unavailable</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!data && !error && <p role="status">Loading subscriptions…</p>}
        {data && isRollingBillingDashboard(data) && (
          <RollingBillingView data={data} page={page} loading={loading} onPage={setPage} />
        )}
        {data && !isRollingBillingDashboard(data) && (
          <>
            <p>
              Billing snapshot: {utc(data.asOf)} · History page {page + 1}.
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                disabled={page === 0 || loading}
                onClick={() => setPage((v) => v - 1)}
              >
                Newer records
              </Button>
              <Button
                variant="outline"
                disabled={data.nextPage == null || loading}
                onClick={() => setPage(data.nextPage!)}
              >
                Older records
              </Button>
            </div>
            <p>
              Payment window: {utc(data.nextPaymentWindow.start)} through{" "}
              {utc(data.nextPaymentWindow.end)} exclusive.{" "}
              {data.paymentWindowOpen ? "Payments are open." : "Payments open Saturday–Sunday UTC."}
            </p>
            <p>
              Upcoming billing period begins {utc(data.nextEligibleWeek)}. Trading also requires
              independent risk approval and an open instrument session.
            </p>
            {!data.subscriptions.length && (
              <p>
                No subscriptions yet.{" "}
                <Link className="underline" to="/app/challenges">
                  Choose a weekly evaluation
                </Link>
                .
              </p>
            )}
            <div className="grid gap-4 lg:grid-cols-2">
              {data.subscriptions.map((s) => (
                <Card key={s.subscriptionId}>
                  <CardHeader>
                    <CardTitle asChild>
                      <h2>
                        {formatCurrencyForDisplay(s.accountSize, "USD")} ·{" "}
                        {s.fundedAccountId ? "Funded" : "Evaluation"}
                      </h2>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    <dl className="grid grid-cols-2 gap-2">
                      <dt>Weekly fee</dt>
                      <dd>{formatCurrencyForDisplay(s.weeklyFee, "USD")}</dd>
                      <dt>Billing state</dt>
                      <dd>{s.billingState}</dd>
                      <dt>Billing entitlement</dt>
                      <dd>
                        {s.billingEntitled
                          ? "Paid period is current"
                          : "Outside a paid period or billing locked"}
                      </dd>
                      <dt>Independent risk status</dt>
                      <dd>{s.independentRiskStatus ?? "Account not provisioned"}</dd>
                      <dt>Paid through</dt>
                      <dd>{utc(s.paidThrough)}</dd>
                      <dt>Next renewal / unlock deadline</dt>
                      <dd>{utc(s.nextRenewalDeadline ?? null)}</dd>
                      <dt>Next payment window</dt>
                      <dd>
                        {s.nextPaymentWindow
                          ? `${utc(s.nextPaymentWindow.start)} through ${utc(s.nextPaymentWindow.end)}`
                          : "Review the payment window above"}
                      </dd>
                      <dt>First activation</dt>
                      <dd>{utc(s.renewalAnchor)}</dd>
                    </dl>
                    {s.billingState === "EVALUATION_EXPIRED" && (
                      <p>Your evaluation subscription expired. It cannot open new exposure.</p>
                    )}
                    {s.fundedAccountId && (
                      <p>
                        {s.billingState === "FUNDED_LOCKED"
                          ? "Your funded billing lock is recoverable."
                          : "Funded recovery policy:"}{" "}
                        The flat unlocking payment is{" "}
                        {formatCurrencyForDisplay(s.fundedUnlockFee, "USD")}. Previous missed weeks
                        are waived. It covers the upcoming Monday–Sunday week and preserves balances
                        and history. Risk or compliance restrictions still apply.
                      </p>
                    )}
                    {s.productId && (s.renewalEligible || s.fundedUnlockEligible) && (
                      <SubscriptionCoupon
                        s={s}
                        onBusy={setCheckingCoupons}
                        disabled={busy !== null || loading || !data.paymentWindowOpen}
                        onApply={(p) =>
                          setCoupons((c) => ({
                            ...c,
                            [`${s.subscriptionId}:${s.fundedUnlockEligible ? "FUNDED_UNLOCK" : "SUBSCRIPTION_RENEWAL"}`]:
                              p,
                          }))
                        }
                      />
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={
                          !data.paymentWindowOpen ||
                          !s.renewalEligible ||
                          busy !== null ||
                          loading ||
                          checkingCoupons
                        }
                        onClick={() => void pay(s, "SUBSCRIPTION_RENEWAL")}
                      >
                        {busy === s.subscriptionId
                          ? "Processing…"
                          : coupons[`${s.subscriptionId}:SUBSCRIPTION_RENEWAL`]?.free
                            ? "Claim Free Week"
                            : coupons[`${s.subscriptionId}:SUBSCRIPTION_RENEWAL`]
                              ? "Create Payment Invoice"
                              : "Renew next week"}
                      </Button>
                      {s.fundedAccountId && (
                        <Button
                          variant="outline"
                          disabled={
                            !s.fundedUnlockEligible || busy !== null || loading || checkingCoupons
                          }
                          onClick={() => void pay(s, "FUNDED_UNLOCK")}
                        >
                          {coupons[`${s.subscriptionId}:FUNDED_UNLOCK`]?.free
                            ? "Claim Free Funded Unlock"
                            : coupons[`${s.subscriptionId}:FUNDED_UNLOCK`]
                              ? "Create Payment Invoice"
                              : "Unlock funded account"}
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
            <h2 className="text-xl font-semibold">Payment history and pending invoices</h2>
            <div className="flex flex-col gap-3">
              {data.payments.map((p) => (
                <Card key={p.obligation_id}>
                  <CardContent className="flex flex-col gap-2 pt-4">
                    <p>
                      {p.purpose} · {formatCurrencyForDisplay(p.amount, "USD")} ·{" "}
                      {p.payment_status ?? p.obligation_state}
                    </p>
                    <p>
                      Coverage: {utc(p.period_start)} through {utc(p.period_end)}. Invoice validity:{" "}
                      {utc(p.invoice_valid_until)}.
                    </p>
                    {p.invoice_issued_at && !p.settled_at && (
                      <p>
                        Verification may arrive after the deadline. Restoration requires the backend
                        to verify original invoice and settlement evidence.
                      </p>
                    )}
                    {p.payment_id && (
                      <Link className="underline" to={`/app/billing/payments/${p.payment_id}`}>
                        View payment
                      </Link>
                    )}
                  </CardContent>
                </Card>
              ))}
            </div>
          </>
        )}
      </ContentContainer>
    </CommerceShell>
  );
}
