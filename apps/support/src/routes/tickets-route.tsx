import { useCallback, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Search, RotateCw } from "lucide-react";
import {
  CATEGORIES,
  PRIORITIES,
  STATUSES,
  searchTickets,
  tickets,
  type TicketFilters,
} from "../lib/support-api";
import { SupportApiError } from "../lib/api-client";
import { useResource } from "../hooks/use-resource";
import { DateValue, Notice, PageTitle, ResourcePanel, StatusBadge } from "../components/ui";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const label = (value: string) =>
  value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (first) => first.toUpperCase());

export function TicketsRoute() {
  const [params, setParams] = useSearchParams();
  const [queryDraft, setQueryDraft] = useState(params.get("query") ?? "");
  const [validation, setValidation] = useState<string | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const query = params.get("query")?.trim() ?? "";
  const status = STATUSES.find((value) => value === params.get("status"));
  const category = CATEGORIES.find((value) => value === params.get("category"));
  const priority = PRIORITIES.find((value) => value === params.get("priority"));
  const owner = params.get("owner") ?? "";
  const userId = params.get("userId") ?? "";
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  const limit = [25, 50, 100].find((value) => String(value) === params.get("limit")) ?? 50;
  const invalidId =
    (owner.length > 0 && !uuid.test(owner)) || (userId.length > 0 && !uuid.test(userId));
  const load = useCallback(
    (signal: AbortSignal) => {
      if (invalidId) return Promise.resolve([]);
      const base: TicketFilters = {
        limit,
        ...(status && { status }),
        ...(category && { category }),
        ...(priority && { priority }),
        ...(owner && { owner }),
        ...(userId && { userId }),
        ...(from && { from }),
        ...(to && { to }),
      };
      if (query) {
        return searchTickets(
          {
            limit,
            query,
            ...(status && { status: [status] }),
            ...(category && { category: [category] }),
            ...(priority && { priority: [priority] }),
            ...(owner && { ownerId: owner }),
            ...(userId && { userId }),
            ...(from && { from }),
            ...(to && { to }),
          },
          signal,
        ).catch((error: unknown) => {
          if (
            error instanceof SupportApiError &&
            error.status === 403 &&
            (query.includes("@") || userId)
          )
            throw new Error(
              "Permission denied. Email search and customer filters require server-granted customer context access.",
            );
          throw error;
        });
      }
      return tickets(base, signal);
    },
    [limit, status, category, priority, owner, userId, from, to, query, invalidId],
  );
  const resource = useResource(load);
  const count = resource.data?.length ?? 0;
  const filterCount = useMemo(
    () => [status, category, priority, owner, userId, from, to].filter(Boolean).length,
    [status, category, priority, owner, userId, from, to],
  );
  function setFilter(key: string, value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const nextQuery = queryDraft.trim();
    if (nextQuery.length > 200) {
      setValidation("Search is limited to 200 characters.");
      return;
    }
    setValidation(null);
    setFilter("query", nextQuery);
  }
  return (
    <>
      <PageTitle
        title="Tickets"
        description="Find and work on tickets visible to this support session."
        actions={
          <Button variant="outline" onClick={resource.reload}>
            <RotateCw size={16} aria-hidden="true" /> Refresh
          </Button>
        }
      />
      <section
        className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-5"
        aria-label="Ticket filters"
      >
        <form onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <label htmlFor="ticket-search" className="text-sm font-medium">
              Search ticket ID or subject
            </label>
            <Input
              id="ticket-search"
              className="mt-2"
              value={queryDraft}
              maxLength={200}
              onChange={(event) => setQueryDraft(event.target.value)}
              placeholder="Ticket ID, subject, or permitted email"
            />
          </div>
          <Button type="submit" className="min-h-11">
            <Search size={16} aria-hidden="true" /> Search
          </Button>
        </form>
        {validation && (
          <p role="alert" className="text-sm text-danger">
            {validation}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <Button
            variant="outline"
            onClick={() => setFiltersOpen(!filtersOpen)}
            aria-expanded={filtersOpen}
            aria-controls="advanced-filters"
          >
            Filters{filterCount ? ` (${filterCount})` : ""}
          </Button>
          <div className="flex items-center gap-2">
            <label className="text-sm" htmlFor="ticket-limit">
              Show up to
            </label>
            <select
              id="ticket-limit"
              className="support-select w-24"
              value={limit}
              onChange={(event) => setFilter("limit", event.target.value)}
            >
              <option value="25">25</option>
              <option value="50">50</option>
              <option value="100">100</option>
            </select>
          </div>
        </div>
        {filtersOpen && (
          <div
            id="advanced-filters"
            className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2 xl:grid-cols-4"
          >
            <FilterSelect
              id="status"
              label="Status"
              value={status ?? ""}
              values={STATUSES}
              onChange={(value) => setFilter("status", value)}
            />
            <FilterSelect
              id="category"
              label="Category"
              value={category ?? ""}
              values={CATEGORIES}
              onChange={(value) => setFilter("category", value)}
            />
            <FilterSelect
              id="priority"
              label="Priority"
              value={priority ?? ""}
              values={PRIORITIES}
              onChange={(value) => setFilter("priority", value)}
            />
            <div>
              <label className="text-sm font-medium" htmlFor="owner">
                Owner agent ID
              </label>
              <Input
                id="owner"
                className="mt-2"
                value={owner}
                onChange={(event) => setFilter("owner", event.target.value)}
                aria-invalid={!!owner && !uuid.test(owner)}
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="userId">
                Customer ID
              </label>
              <Input
                id="userId"
                className="mt-2"
                value={userId}
                onChange={(event) => setFilter("userId", event.target.value)}
                aria-invalid={!!userId && !uuid.test(userId)}
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="from">
                From
              </label>
              <Input
                id="from"
                type="date"
                className="mt-2"
                value={from}
                onChange={(event) => setFilter("from", event.target.value)}
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="to">
                To
              </label>
              <Input
                id="to"
                type="date"
                className="mt-2"
                value={to}
                onChange={(event) => setFilter("to", event.target.value)}
              />
            </div>
            <div className="flex items-end">
              <Button variant="ghost" onClick={() => setParams(new URLSearchParams())}>
                Clear all
              </Button>
            </div>
          </div>
        )}
      </section>
      {invalidId ? (
        <Notice title="Invalid filter" variant="destructive">
          Owner and customer IDs must be UUIDs.
        </Notice>
      ) : (
        <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
          <section
            className="overflow-hidden rounded-xl border border-border bg-card"
            aria-label="Ticket results"
          >
            <div className="flex justify-between gap-3 border-b border-border px-4 py-3 text-sm text-foreground-secondary">
              <span>
                {count === 0
                  ? "No tickets found"
                  : `${count} ticket${count === 1 ? "" : "s"} shown`}
              </span>
              <span>Limit {limit}</span>
            </div>
            {count === 0 ? (
              <div className="p-8 text-center text-sm text-foreground-secondary">
                Try another search or filter, then refresh.
              </div>
            ) : (
              <>
                <div className="hidden md:block">
                  <table className="support-table">
                    <thead>
                      <tr>
                        <th scope="col">Ticket</th>
                        <th scope="col">Status</th>
                        <th scope="col">Category</th>
                        <th scope="col">Priority</th>
                        <th scope="col">Assigned to</th>
                        <th scope="col">Updated</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resource.data?.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <Link
                              className="font-medium text-foreground underline-offset-4 hover:underline"
                              to={`/tickets/${item.id}`}
                            >
                              <span className="block text-xs text-foreground-secondary">
                                {item.publicTicketId}
                              </span>
                              <span className="support-break">{item.subject}</span>
                            </Link>
                          </td>
                          <td>
                            <StatusBadge value={item.status} />
                          </td>
                          <td>{label(item.category)}</td>
                          <td>
                            <StatusBadge value={item.priority} />
                          </td>
                          <td className="support-break text-xs">
                            {item.assignedAgentId ?? "Unassigned"}
                          </td>
                          <td className="text-xs">
                            <DateValue value={item.updatedAt} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="divide-y divide-border md:hidden">
                  {resource.data?.map((item) => (
                    <Link
                      key={item.id}
                      to={`/tickets/${item.id}`}
                      className="block min-h-20 p-4 hover:bg-accent"
                    >
                      <div className="flex justify-between gap-3">
                        <span className="text-xs text-foreground-secondary">
                          {item.publicTicketId}
                        </span>
                        <StatusBadge value={item.priority} />
                      </div>
                      <p className="support-break mt-1 font-medium">{item.subject}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-foreground-secondary">
                        <StatusBadge value={item.status} />
                        <span>{label(item.category)}</span>
                        <DateValue value={item.updatedAt} />
                      </div>
                    </Link>
                  ))}
                </div>
              </>
            )}
          </section>
        </ResourcePanel>
      )}
    </>
  );
}
function FilterSelect({
  id,
  label,
  value,
  values,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  values: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label className="text-sm font-medium" htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="support-select mt-2"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All</option>
        {values.map((item) => (
          <option key={item} value={item}>
            {labelFor(item)}
          </option>
        ))}
      </select>
    </div>
  );
}
function labelFor(value: string) {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (first) => first.toUpperCase());
}
