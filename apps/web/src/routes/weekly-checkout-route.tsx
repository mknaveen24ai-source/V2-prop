import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { getChallengeProduct, type ChallengeProduct } from "../lib/public-api";
import { billingError } from "../lib/billing-api";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { DEFAULT_PURCHASE_WEEKS, RollingCheckoutPanel } from "../components/rolling-checkout-panel";

/**
 * Weekly checkout (PV-ROLLING-MODEL-002 Phase 10): the purchase is the rolling checkout panel only.
 * Weeks, price, affiliate discount, coupon and the policy confirmation are server answers shown by
 * the panel; this route loads the product and renders it.
 */
export function WeeklyCheckoutRoute() {
  useDocumentMeta(
    "Weekly Checkout — Prop Venturas",
    "Start a weekly One-Step evaluation with the weeks you choose.",
  );
  const { productId } = useParams();
  const [product, setProduct] = useState<ChallengeProduct | null>(null),
    [error, setError] = useState<string | null>(null),
    [version, setVersion] = useState(0);
  useEffect(() => {
    let active = true;
    setProduct(null);
    setError(null);
    void getChallengeProduct(productId ?? "")
      .then((p) => {
        if (active) setProduct(p);
      })
      .catch((e) => {
        if (active) setError(billingError(e));
      });
    return () => {
      active = false;
    };
  }, [productId, version]);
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
                <RollingCheckoutPanel
                  intent={{ kind: "purchase", productId: product.id }}
                  offeredWeeks={DEFAULT_PURCHASE_WEEKS}
                />
              </>
            )}
            <Button variant="outline" onClick={() => setVersion((v) => v + 1)}>
              Refresh availability
            </Button>
          </CardContent>
        </Card>
      </ContentContainer>
    </CommerceShell>
  );
}
