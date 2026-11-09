import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState } from "react";
import { Button } from "@propfirm/ui/components/button";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { affiliateDashboard, billingError } from "../lib/billing-api";
import type { AffiliateOwnRead } from "@propfirm/contracts/rolling-billing";
import { RollingAffiliateView } from "../components/rolling-affiliate-view";
export function AffiliateRoute() {
  useDocumentMeta(
    "Affiliates — Prop Venturas",
    "Review authoritative weekly subscription and payment information.",
  );
  const [data, setData] = useState<AffiliateOwnRead | null>(null),
    [error, setError] = useState<string | null>(null),
    [version, setVersion] = useState(0),
    [page, setPage] = useState(0);
  useEffect(() => {
    const c = new AbortController();
    setData(null);
    setError(null);
    void affiliateDashboard(c.signal, page)
      .then((d) => {
        if (!c.signal.aborted) {
          setData(d);
          setError(null);
        }
      })
      .catch((e) => {
        if (!c.signal.aborted) setError(billingError(e));
      });
    return () => c.abort();
  }, [version, page]);
  return (
    <CommerceShell sectionLabel="Affiliates">
      <ContentContainer className="flex flex-col gap-5 py-6">
        <h1 className="text-2xl font-semibold">Affiliates</h1>
        {error && <p role="alert">{error}</p>}
        {!data && !error && <p role="status">Loading recorded commissions…</p>}
        {data && <RollingAffiliateView data={data} page={page} onPage={setPage} />}
        <Button variant="outline" onClick={() => setVersion((v) => v + 1)}>
          Refresh commissions
        </Button>
      </ContentContainer>
    </CommerceShell>
  );
}
