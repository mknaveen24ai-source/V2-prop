import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import {
  billingPayment,
  billingError,
  safeInvoiceLink,
  type BillingInvoice,
} from "../lib/billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { formatUtcBillingTime as utc } from "../lib/date-display";
export function BillingPaymentRoute() {
  useDocumentMeta(
    "Subscription Payment — Prop Venturas",
    "Review authoritative weekly subscription and payment information.",
  );
  const { paymentId } = useParams(),
    [payment, setPayment] = useState<BillingInvoice | null>(null),
    [error, setError] = useState<string | null>(null),
    [version, setVersion] = useState(0);
  useEffect(() => {
    setPayment(null);
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const p = await billingPayment(paymentId ?? "", c.signal);
        if (c.signal.aborted) return;
        setPayment(p);
        setError(null);
        if (p.status === "CONFIRMED") {
          const scope = sessionStorage.getItem(
            `prop-venturas:billing:payment-scope:${p.paymentId}`,
          );
          if (scope) {
            sessionStorage.removeItem(`prop-venturas:billing:${scope}`);
            sessionStorage.removeItem(`prop-venturas:billing:payment-scope:${p.paymentId}`);
          }
        }
        if (
          ![
            "CONFIRMED",
            "FAILED",
            "EXPIRED",
            "REFUNDED",
            "MISMATCH_REVIEW",
            "MANUAL_REVIEW",
          ].includes(p.status)
        )
          timer = setTimeout(() => void load(), 10000);
      } catch (e) {
        if (!c.signal.aborted) setError(billingError(e));
      }
    }
    void load();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [paymentId, version]);
  const link = safeInvoiceLink(payment?.checkoutLink ?? null);
  return (
    <CommerceShell sectionLabel="Payment">
      <ContentContainer className="flex flex-col gap-5 py-6">
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Weekly subscription payment</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {error && <p role="alert">{error}</p>}
            {!payment && !error && <p role="status">Loading invoice…</p>}
            {payment && (
              <>
                <p>
                  {formatCurrencyForDisplay(payment.amount, "USD")} ·{" "}
                  <strong>{payment.status}</strong>
                </p>
                <p>Invoice expires {utc(payment.expiresAt)}.</p>
                {payment.status === "CONFIRMED" ? (
                  <p>
                    Settlement is confirmed. Review the paid period and independent risk status
                    before trading.
                  </p>
                ) : ["MISMATCH_REVIEW", "MANUAL_REVIEW"].includes(payment.status) ? (
                  <p>Payment requires review. Entitlement is determined by the backend.</p>
                ) : ["FAILED", "EXPIRED", "REFUNDED"].includes(payment.status) ? (
                  <p>
                    Payment has ended or failed. Refresh subscriptions for current eligibility;
                    verified delayed settlement may restore a qualifying period.
                  </p>
                ) : (
                  <p>
                    Follow the provider's cryptocurrency amount, asset, and network instructions.
                    Waiting for verified settlement.
                  </p>
                )}
                {link && (
                  <a className="underline" href={link} target="_blank" rel="noreferrer">
                    Open secure provider payment instructions
                  </a>
                )}
              </>
            )}
            <Button variant="outline" onClick={() => setVersion((v) => v + 1)}>
              Refresh payment
            </Button>
            <p>
              <Link className="underline" to="/app/subscriptions">
                Return to subscriptions
              </Link>
            </p>
          </CardContent>
        </Card>
      </ContentContainer>
    </CommerceShell>
  );
}
