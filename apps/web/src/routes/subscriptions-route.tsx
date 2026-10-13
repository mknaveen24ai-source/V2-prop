import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState, useRef } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { Alert, AlertTitle, AlertDescription } from "@propfirm/ui/components/alert";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import {
  billingDashboard,
  createBillingObligation,
  createBillingInvoice,
  billingRetryKey,
  billingError,
  type BillingDashboard,
  type SubscriptionView,
} from "../lib/billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { formatUtcBillingTime as utc } from "../lib/date-display";
export function SubscriptionsRoute() {
  useDocumentMeta(
    "Weekly Subscriptions — PIPZORA",
    "Review authoritative weekly subscription and payment information.",
  );
  const [data, setData] = useState<BillingDashboard | null>(null),
    [error, setError] = useState<string | null>(null),
    [refresh, setRefresh] = useState(0),
    [busy, setBusy] = useState<string | null>(null);
  const [page, setPage] = useState(0),
    [loading, setLoading] = useState(false);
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
    if (guard.current) return;
    const amount = purpose === "FUNDED_UNLOCK" ? s.fundedUnlockFee : s.weeklyFee;
    if (
      !window.confirm(
        `Create a ${purpose === "FUNDED_UNLOCK" ? "funded unlock" : "renewal"} invoice for ${formatCurrencyForDisplay(amount, "USD")}?`,
      )
    )
      return;
    guard.current = true;
    setBusy(s.subscriptionId);
    setError(null);
    try {
      const key = billingRetryKey(`${s.subscriptionId}:${purpose}:${data!.nextEligibleWeek}`);
      const o = await createBillingObligation(s.subscriptionId, purpose, key);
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
        {error && (
          <Alert variant="destructive">
            <AlertTitle>Billing unavailable</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {!data && !error && <p role="status">Loading subscriptions…</p>}
        {data && (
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
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={
                          !data.paymentWindowOpen || !s.renewalEligible || busy !== null || loading
                        }
                        onClick={() => void pay(s, "SUBSCRIPTION_RENEWAL")}
                      >
                        {busy === s.subscriptionId ? "Creating invoice…" : "Renew next week"}
                      </Button>
                      {s.fundedAccountId && (
                        <Button
                          variant="outline"
                          disabled={!s.fundedUnlockEligible || busy !== null || loading}
                          onClick={() => void pay(s, "FUNDED_UNLOCK")}
                        >
                          Unlock funded account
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
