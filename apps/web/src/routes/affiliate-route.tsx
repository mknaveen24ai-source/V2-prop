import { useDocumentMeta } from "../hooks/use-document-meta";
import { useEffect, useState } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import {
  affiliateDashboard,
  billingError,
  type AffiliateDashboardResponse,
} from "../lib/billing-api";
import { RollingAffiliateView } from "../components/rolling-affiliate-view";
import { isAffiliateOwnRead } from "../lib/rolling-billing-api";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import { formatUtcBillingTime as utc } from "../lib/date-display";
export function AffiliateRoute() {
  useDocumentMeta(
    "Affiliates — Prop Venturas",
    "Review authoritative weekly subscription and payment information.",
  );
  const [data, setData] = useState<AffiliateDashboardResponse | null>(null),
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
        {data && isAffiliateOwnRead(data) && (
          <RollingAffiliateView data={data} page={page} onPage={setPage} />
        )}
        {data && !isAffiliateOwnRead(data) && (
          <>
            <Card>
              <CardHeader>
                <CardTitle asChild>
                  <h2>Your affiliate codes</h2>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                {data.codes.length ? (
                  data.codes.map((c) => (
                    <p key={c.code}>
                      {c.code} · {c.status}
                    </p>
                  ))
                ) : (
                  <p>No affiliate code is attached to your account.</p>
                )}
                <p>
                  First-ever qualifying code-based purchase:{" "}
                  {formatPercentDecimal(data.firstPurchaseRate)}. Subsequent qualifying payments:{" "}
                  {formatPercentDecimal(data.subsequentRate)}. Funded unlock commission uses the
                  normal weekly fee.
                </p>
                <p>
                  Attached referral code: {data.attribution?.code ?? "None"}. Attribution stays
                  attached unless an approved purchase code change is recorded.
                </p>
              </CardContent>
            </Card>
            <h2 className="text-xl font-semibold">Recorded commission history</h2>
            <p>History page {page + 1}. Times are UTC.</p>
            <div className="flex gap-2">
              <Button variant="outline" disabled={page === 0} onClick={() => setPage((v) => v - 1)}>
                Newer records
              </Button>
              <Button
                variant="outline"
                disabled={data.nextPage == null}
                onClick={() => setPage(data.nextPage!)}
              >
                Older records
              </Button>
            </div>
            {data.commissions.length ? (
              data.commissions.map((c) => (
                <Card key={c.id}>
                  <CardContent className="flex flex-col gap-2 pt-4">
                    <p>
                      {formatCurrencyForDisplay(c.amount, "USD")} · {formatPercentDecimal(c.rate)}{" "}
                      of {formatCurrencyForDisplay(c.basis, "USD")}
                    </p>
                    <p>
                      {c.purpose} · {utc(c.created_at)}
                    </p>
                    <p>Payment {c.payment_id}</p>
                  </CardContent>
                </Card>
              ))
            ) : (
              <p>No commissions have been recorded.</p>
            )}
          </>
        )}
        <Button variant="outline" onClick={() => setVersion((v) => v + 1)}>
          Refresh commissions
        </Button>
      </ContentContainer>
    </CommerceShell>
  );
}
