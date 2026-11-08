import { useCallback, useState } from "react";
import { Button } from "@propfirm/ui/components/button";
import type { SubscriptionPrice } from "@propfirm/contracts/admin-operations";
import { LoadingBlock } from "../components/affiliate-ui";
import { FailureNotice } from "../components/phase-history-ui";
import { Notice } from "../components/ui";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { formatInstant, formatSize, formatUsd } from "../lib/affiliate-format";
import { listSubscriptionPrices, subscriptionPriceHistory } from "../lib/subscription-price-api";

function History({ price }: { price: SubscriptionPrice }) {
  const resource = useDetailedResource(
    useCallback(
      (signal: AbortSignal) => subscriptionPriceHistory(price.plan, price.accountSize, signal),
      [price.plan, price.accountSize],
    ),
  );
  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || resource.data === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  return (
    <ul className="space-y-1 text-xs">
      {resource.data.map((entry) => (
        <li key={entry.id} className="admin-break">
          Version {entry.version} · {formatUsd(entry.unitPrice)} · {entry.status} · from{" "}
          {formatInstant(entry.effectiveFrom)} · {entry.reason}
        </li>
      ))}
    </ul>
  );
}

/**
 * Approved weekly evaluation prices. Read only: publishing a new price version is gated until a
 * separate approved price policy exists, and an issued invoice is never repriced.
 */
export function SubscriptionPricesRoute() {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => listSubscriptionPrices(signal), []),
  );
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="space-y-4" aria-labelledby="prices-heading">
      <div>
        <h1 id="prices-heading" className="text-2xl font-semibold">
          Subscription price versions
        </h1>
        <p className="text-sm text-muted-foreground">
          The ten approved one-week prices, by plan and account size. Each invoice snapshots the
          version in force when it was issued.
        </p>
      </div>
      <Notice title="Publishing is gated">
        Publishing a new price version is not available here. It needs a separately approved price
        policy, a scoped reauthentication and a version fence.
      </Notice>
      <Button type="button" disabled title="Gated until a separate price policy is approved">
        Publish new price version
      </Button>
      {resource.loading ? (
        <LoadingBlock />
      ) : resource.error !== null || resource.data === null ? (
        <FailureNotice error={resource.error} onRetry={resource.reload} />
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">Account size</th>
                <th scope="col">Weekly price</th>
                <th scope="col">Version</th>
                <th scope="col">Effective from</th>
                <th scope="col">History</th>
              </tr>
            </thead>
            <tbody>
              {resource.data.map((price) => {
                const key = `${price.plan}-${price.accountSize}`;
                return (
                  <tr key={price.id}>
                    <td>{price.plan === "ONE_STEP" ? "One-Step" : "Two-Step"}</td>
                    <td>{formatSize(price.accountSize)}</td>
                    <td>{formatUsd(price.unitPrice)}</td>
                    <td>{price.version}</td>
                    <td>{formatInstant(price.effectiveFrom)}</td>
                    <td>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-expanded={open === key}
                        onClick={() => setOpen(open === key ? null : key)}
                      >
                        {open === key ? "Hide" : "Show"} history for{" "}
                        {price.plan === "ONE_STEP" ? "One-Step" : "Two-Step"}{" "}
                        {formatSize(price.accountSize)}
                      </Button>
                      {open === key && <History price={price} />}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
