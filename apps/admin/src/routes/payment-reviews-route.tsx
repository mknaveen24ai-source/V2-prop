import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { paymentReviews } from "../lib/admin-api";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { PAYMENT_PROVIDER_FILTERS, paymentProviderLabel } from "../lib/payment-provider";

export function PaymentReviewsRoute() {
  const [limit, setLimit] = useState(50);
  const [offset, setOffset] = useState(0);
  const [provider, setProvider] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<
    Readonly<{ provider?: string; status?: string; search?: string }>
  >({});
  const resource = useResource(
    useCallback(
      (signal: AbortSignal) => paymentReviews(limit, offset, signal, filters),
      [filters, limit, offset],
    ),
  );
  const pagination = resource.data?.pagination;
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Payment operations</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Payment ledger</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Search provider evidence, reconciliation state, and fulfillment outcomes. No action here
            can mark an unconfirmed payment as paid.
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
      <form
        className="grid gap-3 rounded-lg border border-border bg-card p-4 sm:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          setFilters({
            ...(provider === "" ? {} : { provider }),
            ...(status === "" ? {} : { status }),
            ...(search.trim() === "" ? {} : { search: search.trim() }),
          });
        }}
      >
        <label className="space-y-2 text-sm font-medium">
          <span>Provider</span>
          <select
            className="admin-select w-full"
            value={provider}
            onChange={(event) => setProvider(event.target.value)}
          >
            <option value="">All providers</option>
            {PAYMENT_PROVIDER_FILTERS.map((entry) => (
              <option key={entry.value} value={entry.value}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium">
          <span>Status</span>
          <select
            className="admin-select w-full"
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="">All statuses</option>
            <option value="CREATE_UNKNOWN">Create unknown</option>
            <option value="AWAITING_PAYMENT">Awaiting payment</option>
            <option value="CONFIRMING">Confirming</option>
            <option value="CONFIRMED">Confirmed</option>
            <option value="MISMATCH_REVIEW">Mismatch review</option>
            <option value="MANUAL_REVIEW">Manual review</option>
            <option value="EXPIRED">Expired</option>
            <option value="FAILED">Failed</option>
          </select>
        </label>
        <label className="space-y-2 text-sm font-medium sm:col-span-2">
          <span>Payment, provider, or trader ID</span>
          <div className="flex gap-2">
            <input
              className="admin-input min-w-0 flex-1"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <Button type="submit">Search</Button>
          </div>
        </label>
      </form>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Payment ID</th>
                  <th scope="col">Trader ID</th>
                  <th scope="col">Provider</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Review reason</th>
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
                    <td>
                      <div className="font-medium">{paymentProviderLabel(item.provider)}</div>
                      <div className="admin-break max-w-44 font-mono text-xs text-muted-foreground">
                        {item.providerReference ?? "Not bound"}
                      </div>
                    </td>
                    <td className="font-mono text-xs">
                      {item.expectedUsdAmount} {item.currency}
                    </td>
                    <td>
                      <div className="font-mono text-xs">{item.reviewReason ?? "—"}</div>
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
            No payments match these filters.
          </p>
        )}
      </ResourcePanel>
      {pagination && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-foreground-secondary">
            Offset {pagination.offset}. Showing up to {pagination.limit} payments.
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
