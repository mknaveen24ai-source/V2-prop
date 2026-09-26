import { useCallback, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { adminAccounts } from "../lib/account-operations-api";

const PAGE_SIZE = 50;

export function AccountsRoute() {
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const ownerId = params.get("ownerId") ?? "";
  const purpose = params.get("purpose") ?? "";
  const status = params.get("status") ?? "";
  const parsedOffset = Number(params.get("offset") ?? "0");
  const offset = Number.isSafeInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
  const [draftQuery, setDraftQuery] = useState(query);
  const [draftOwnerId, setDraftOwnerId] = useState(ownerId);
  const [draftPurpose, setDraftPurpose] = useState(purpose);
  const [draftStatus, setDraftStatus] = useState(status);
  const resource = useResource(
    useCallback(
      (signal: AbortSignal) =>
        adminAccounts(
          {
            ...(query ? { query } : {}),
            ...(ownerId ? { ownerId } : {}),
            ...(purpose ? { purpose } : {}),
            ...(status ? { status } : {}),
            limit: PAGE_SIZE,
            offset,
          },
          signal,
        ),
      [offset, ownerId, purpose, query, status],
    ),
  );

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next = new URLSearchParams();
    if (draftQuery.trim()) next.set("q", draftQuery.trim());
    if (draftOwnerId.trim()) next.set("ownerId", draftOwnerId.trim());
    if (draftPurpose) next.set("purpose", draftPurpose);
    if (draftStatus) next.set("status", draftStatus);
    setParams(next);
  }

  function clearFilters() {
    setDraftQuery("");
    setDraftOwnerId("");
    setDraftPurpose("");
    setDraftStatus("");
    setParams(new URLSearchParams());
  }

  function page(nextOffset: number) {
    const next = new URLSearchParams(params);
    if (nextOffset === 0) next.delete("offset");
    else next.set("offset", String(nextOffset));
    setParams(next);
  }

  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Trading authority</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Account register</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Durable account snapshots, owner identity, and persisted trading activity. Values are read
          from PostgreSQL; live Engine state is not inferred in the browser.
        </p>
      </div>

      <form
        className="grid gap-4 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-6"
        onSubmit={applyFilters}
      >
        <div className="space-y-2 sm:col-span-2 xl:col-span-2">
          <label htmlFor="account-search" className="text-sm font-medium">
            Account or owner
          </label>
          <Input
            id="account-search"
            value={draftQuery}
            onChange={(event) => setDraftQuery(event.target.value)}
            placeholder="Public account ID, UUID, or email"
            maxLength={200}
          />
        </div>
        <div className="space-y-2 sm:col-span-2 xl:col-span-2">
          <label htmlFor="account-owner" className="text-sm font-medium">
            Owner UUID
          </label>
          <Input
            id="account-owner"
            value={draftOwnerId}
            onChange={(event) => setDraftOwnerId(event.target.value)}
            placeholder="Optional exact owner UUID"
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="account-purpose" className="text-sm font-medium">
            Purpose
          </label>
          <select
            id="account-purpose"
            className="admin-select"
            value={draftPurpose}
            onChange={(event) => setDraftPurpose(event.target.value)}
          >
            <option value="">Any purpose</option>
            <option value="CHALLENGE">Challenge</option>
            <option value="FUNDED">Funded</option>
            <option value="COMPETITION">Competition</option>
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor="account-status" className="text-sm font-medium">
            Status
          </label>
          <select
            id="account-status"
            className="admin-select"
            value={draftStatus}
            onChange={(event) => setDraftStatus(event.target.value)}
          >
            <option value="">Any status</option>
            {[
              "PENDING",
              "ACTIVE",
              "LOCKED",
              "BREACH_PROCESSING",
              "FAILED",
              "CLOSED",
              "ARCHIVED",
            ].map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2 sm:col-span-2 xl:col-span-6">
          <Button type="submit">Apply filters</Button>
          <Button type="button" variant="outline" onClick={clearFilters}>
            Clear
          </Button>
        </div>
      </form>

      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Owner</th>
                  <th scope="col">Purpose / state</th>
                  <th scope="col">Balance / equity</th>
                  <th scope="col">Open / pending / executions</th>
                  <th scope="col">Updated</th>
                </tr>
              </thead>
              <tbody>
                {resource.data.items.map((account) => (
                  <tr key={account.id}>
                    <td>
                      <Link
                        to={`/accounts/${account.id}`}
                        className="font-mono text-sm font-semibold underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {account.publicAccountId}
                      </Link>
                      <p className="admin-break mt-1 font-mono text-xs text-muted-foreground">
                        {account.id}
                      </p>
                    </td>
                    <td>
                      <Link
                        to={`/traders/${account.owner.id}`}
                        className="admin-break text-sm font-medium underline-offset-4 hover:underline"
                      >
                        {account.owner.email}
                      </Link>
                      <p className="admin-break mt-1 font-mono text-xs text-muted-foreground">
                        {account.owner.id}
                      </p>
                    </td>
                    <td>
                      <p className="mb-2 text-xs font-medium text-foreground-secondary">
                        {account.purpose}
                      </p>
                      <Status value={account.status} />
                    </td>
                    <td className="font-mono text-xs tabular-nums">
                      <p>
                        {account.currency} {account.balance}
                      </p>
                      <p className="mt-1 text-muted-foreground">Eq. {account.equitySnapshot}</p>
                    </td>
                    <td className="font-mono text-xs tabular-nums">
                      {account.activity.openPositions} / {account.activity.pendingOrders} /{" "}
                      {account.activity.executions}
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={account.updatedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            No trading accounts match these filters.
          </p>
        )}
      </ResourcePanel>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Rows {offset + 1}–{offset + (resource.data?.items.length ?? 0)} · page size {PAGE_SIZE}
        </p>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={offset === 0 || resource.loading}
            onClick={() => page(Math.max(0, offset - PAGE_SIZE))}
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!resource.data?.pagination.hasMore || resource.loading}
            onClick={() => page(offset + PAGE_SIZE)}
          >
            Next
          </Button>
        </div>
      </div>
    </>
  );
}
