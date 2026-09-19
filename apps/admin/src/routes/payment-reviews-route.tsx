import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { paymentReviews } from "../lib/admin-api";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";

export function PaymentReviewsRoute() {
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const resource = useResource(
    useCallback((signal: AbortSignal) => paymentReviews(limit, offset, signal), [limit, offset]),
  );
  const pagination = resource.data?.pagination;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Payment operations</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
            Payment reviews
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Mismatched settlements awaiting an explicit review decision.
          </p>
        </div>
        <div className="space-y-2">
          <label htmlFor="payment-limit" className="text-sm font-medium">
            Rows per page
          </label>
          <select
            id="payment-limit"
            className="admin-select"
            value={limit}
            onChange={(e) => {
              setLimit(Number(e.target.value));
              setOffset(0);
            }}
          >
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
      </div>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Payment ID</th>
                  <th scope="col">Trader ID</th>
                  <th scope="col">Mismatch</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Received</th>
                  <th scope="col">Status</th>
                  <th scope="col">Updated</th>
                </tr>
              </thead>
              <tbody>
                {resource.data.items.map((item) => (
                  <tr key={item.paymentId}>
                    <td className="admin-break max-w-56 font-mono text-xs">
                      <Link
                        className="underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        to={`/payment-reviews/${item.paymentId}`}
                      >
                        {item.paymentId}
                      </Link>
                    </td>
                    <td className="admin-break max-w-48 font-mono text-xs">{item.userId}</td>
                    <td>{item.mismatchReason ?? "Not provided"}</td>
                    <td className="font-mono text-xs">
                      {item.expectedAssetQuantity ?? "—"} {item.asset}
                    </td>
                    <td className="font-mono text-xs">
                      {item.receivedAssetQuantity ?? "—"} {item.asset}
                    </td>
                    <td>
                      <Status value={item.status} />
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={item.updatedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            No payment reviews on this page.
          </p>
        )}
      </ResourcePanel>
      {pagination && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-foreground-secondary">
            Offset {pagination.offset}. Showing up to {pagination.limit} reviews.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={resource.loading || pagination.offset === 0}
              onClick={() => setOffset(Math.max(0, pagination.offset - pagination.limit))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={resource.loading || !pagination.hasMore}
              onClick={() => setOffset(pagination.offset + pagination.limit)}
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
