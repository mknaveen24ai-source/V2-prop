import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Alert, AlertTitle, AlertDescription } from "@propfirm/ui/components/alert";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { billingDashboard, billingError } from "../lib/billing-api";
import { RollingBillingView } from "../components/rolling-billing-view";
import type { RollingBillingDashboard } from "@propfirm/contracts/rolling-billing";

/**
 * Weekly subscriptions (PV-ROLLING-MODEL-002 Phase 10). The server answers with the rolling read
 * model only; renewals and Funded activation are issued from the rolling checkout panel inside it,
 * and legacy calendar rows are shown as read-only history.
 */
export function SubscriptionsRoute() {
  useDocumentMeta(
    "Weekly Subscriptions — Prop Venturas",
    "Review authoritative weekly subscription and payment information.",
  );
  const [data, setData] = useState<RollingBillingDashboard | null>(null),
    [error, setError] = useState<string | null>(null),
    [refresh, setRefresh] = useState(0);
  const [page, setPage] = useState(0),
    [loading, setLoading] = useState(false);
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
        {data && <RollingBillingView data={data} page={page} loading={loading} onPage={setPage} />}
      </ContentContainer>
    </CommerceShell>
  );
}
