import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { getChallengeProduct, type ChallengeProduct } from "../lib/public-api";
import {
  billingDashboard,
  purchaseSubscription,
  createBillingInvoice,
  billingRetryKey,
  billingError,
} from "../lib/billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
export function WeeklyCheckoutRoute() {
  useDocumentMeta(
    "Weekly Checkout — PIPZORA",
    "Start a weekly One-Step evaluation during the UTC payment window.",
  );
  const { productId } = useParams(),
    navigate = useNavigate(),
    guard = useRef(false);
  const [product, setProduct] = useState<ChallengeProduct | null>(null),
    [open, setOpen] = useState(false),
    [code, setCode] = useState(""),
    [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [version, setVersion] = useState(0),
    [activation, setActivation] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setProduct(null);
    setOpen(false);
    setError(null);
    void Promise.all([getChallengeProduct(productId ?? ""), billingDashboard()])
      .then(([p, b]) => {
        if (active) {
          setProduct(p);
          setOpen(b.paymentWindowOpen);
          setActivation(b.nextEligibleWeek);
        }
      })
      .catch((e) => {
        if (active) setError(billingError(e));
      });
    return () => {
      active = false;
    };
  }, [productId, version]);
  async function purchase() {
    if (guard.current || !product) return;
    if (
      !window.confirm(
        `Create a weekly subscription invoice for ${formatCurrencyForDisplay(product.basePrice, "USD")}?`,
      )
    )
      return;
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      const scope = `purchase:${product.id}:${code.trim().toUpperCase()}:${activation}`;
      const o = await purchaseSubscription(product.id, code.trim(), billingRetryKey(scope));
      const p = await createBillingInvoice(
        o.obligationId,
        billingRetryKey(`invoice:${o.obligationId}`),
      );
      sessionStorage.setItem(`pipzora:billing:payment-scope:${p.paymentId}`, scope);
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
                <p>
                  Purchases and renewals are open Saturday 00:00 through Monday 00:00 UTC exclusive.
                  Your first paid week begins next Monday at 00:00 UTC.
                </p>
                <p>
                  Trading runs Monday–Friday during approved instrument sessions. Friday positions
                  close 15 minutes before each instrument's market close.
                </p>
                <label htmlFor="affiliate-code" className="block">
                  Affiliate code (optional)
                </label>
                <Input
                  id="affiliate-code"
                  value={code}
                  disabled={busy}
                  onChange={(e) => setCode(e.target.value)}
                  maxLength={100}
                />
                <p>
                  Codes and product eligibility are validated by PIPZORA before creating an
                  obligation. Funded recovery uses the exact flat 3× weekly unlocking fee shown in
                  subscriptions.
                </p>
                {!open && <p role="status">The payment window is closed.</p>}
                <Button
                  disabled={
                    !open ||
                    busy ||
                    product.model !== "ONE_STEP" ||
                    product.inventory.soldOut ||
                    product.inventory.mode === "CONFIGURATION_ERROR"
                  }
                  onClick={() => void purchase()}
                >
                  {busy ? "Creating invoice…" : "Create cryptocurrency invoice"}
                </Button>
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
