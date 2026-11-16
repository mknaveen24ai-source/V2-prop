import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { traders, type TraderFilters } from "../lib/admin-api";
import { DateValue, ResourcePanel, SearchInput, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";

export function TradersRoute() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [debounced, setDebounced] = useState(query);
  const [status, setStatus] = useState("");
  const [country, setCountry] = useState("");
  const [createdFrom, setCreatedFrom] = useState("");
  const [createdTo, setCreatedTo] = useState("");
  const [funded, setFunded] = useState("");
  const [affiliate, setAffiliate] = useState("");
  const [openSupportTicket, setOpenSupportTicket] = useState("");
  const [limit, setLimit] = useState(50);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(timer);
  }, [query]);
  const load = useCallback(
    (signal: AbortSignal) => {
      const filters: TraderFilters = { limit };
      if (debounced.trim()) filters.query = debounced;
      if (status) filters.status = status;
      if (country.trim().length === 2) filters.country = country.trim().toUpperCase();
      if (createdFrom) filters.createdFrom = new Date(`${createdFrom}T00:00:00.000Z`).toISOString();
      if (createdTo) filters.createdTo = new Date(`${createdTo}T23:59:59.999Z`).toISOString();
      if (funded) filters.funded = funded;
      if (affiliate) filters.affiliate = affiliate;
      if (openSupportTicket) filters.openSupportTicket = openSupportTicket;
      return traders(filters, signal);
    },
    [
      debounced,
      status,
      country,
      createdFrom,
      createdTo,
      funded,
      affiliate,
      openSupportTicket,
      limit,
    ],
  );
  const resource = useResource(load);
  const editing = query !== debounced;
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Trader operations</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Trader directory</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Showing up to {limit} matching traders. Results are bounded; there is no next page for
          this endpoint.
        </p>
      </div>
      <section
        aria-label="Trader filters"
        className="grid gap-4 rounded-lg border border-border bg-card p-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <div className="sm:col-span-2 xl:col-span-2">
          <SearchInput
            label="Search traders"
            value={query}
            onChange={setQuery}
            placeholder="Email, display number, exact first or last name"
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="status" className="text-sm font-medium">
            Status
          </label>
          <select
            id="status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="admin-select"
          >
            <option value="">Any status</option>
            <option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option>
            <option value="DEACTIVATED">Deactivated</option>
            <option value="ERASED">Erased</option>
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor="country" className="text-sm font-medium">
            Country code
          </label>
          <Input
            id="country"
            value={country}
            onChange={(e) => setCountry(e.target.value.slice(0, 2))}
            maxLength={2}
            placeholder="US"
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="created-from" className="text-sm font-medium">
            Created from
          </label>
          <Input
            id="created-from"
            type="date"
            value={createdFrom}
            onChange={(e) => setCreatedFrom(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="created-to" className="text-sm font-medium">
            Created to
          </label>
          <Input
            id="created-to"
            type="date"
            value={createdTo}
            onChange={(e) => setCreatedTo(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="funded" className="text-sm font-medium">
            Funded account
          </label>
          <select
            id="funded"
            value={funded}
            onChange={(e) => setFunded(e.target.value)}
            className="admin-select"
          >
            <option value="">Any</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor="affiliate" className="text-sm font-medium">
            Affiliate profile
          </label>
          <select
            id="affiliate"
            value={affiliate}
            onChange={(e) => setAffiliate(e.target.value)}
            className="admin-select"
          >
            <option value="">Any</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor="ticket" className="text-sm font-medium">
            Open support ticket
          </label>
          <select
            id="ticket"
            value={openSupportTicket}
            onChange={(e) => setOpenSupportTicket(e.target.value)}
            className="admin-select"
          >
            <option value="">Any</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </div>
        <div className="space-y-2">
          <label htmlFor="limit" className="text-sm font-medium">
            Result limit
          </label>
          <select
            id="limit"
            value={limit}
            onChange={(e) => setLimit(Number(e.target.value))}
            className="admin-select"
          >
            <option value={25}>25</option>
            <option value={50}>50</option>
            <option value={100}>100</option>
          </select>
        </div>
      </section>
      {editing ? (
        <p role="status" className="text-sm text-muted-foreground">
          Updating search…
        </p>
      ) : (
        <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
          {resource.data?.length ? (
            <div className="admin-table-wrap rounded-lg border border-border bg-card">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Display ID</th>
                    <th scope="col">Trader</th>
                    <th scope="col">Email</th>
                    <th scope="col">Country</th>
                    <th scope="col">Email verified</th>
                    <th scope="col">Status</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {resource.data.map((person) => (
                    <tr
                      key={person.id}
                      tabIndex={0}
                      aria-label={`Open trader ${person.displayNumber}`}
                      className="cursor-pointer outline-none hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={(event) => {
                        if ((event.target as HTMLElement).closest("a")) return;
                        void navigate(`/traders/${person.id}`);
                      }}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          void navigate(`/traders/${person.id}`);
                        }
                      }}
                    >
                      <td className="font-mono text-xs tabular-nums">#{person.displayNumber}</td>
                      <td>
                        {person.profile
                          ? `${person.profile.firstName} ${person.profile.lastName ?? ""}`.trim()
                          : "—"}
                      </td>
                      <td className="admin-break max-w-64 text-sm">
                        <Link
                          className="font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                          to={`/traders/${person.id}`}
                        >
                          {person.email}
                        </Link>
                      </td>
                      <td>{person.profile?.countryCode ?? "—"}</td>
                      <td>{person.emailVerifiedAt ? "Verified" : "Not verified"}</td>
                      <td>
                        <Status value={person.status} />
                      </td>
                      <td className="whitespace-nowrap text-xs">
                        <DateValue value={person.createdAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
              No traders match these filters.
            </p>
          )}
        </ResourcePanel>
      )}
      <div className="flex justify-end">
        <Button variant="outline" onClick={resource.reload} disabled={resource.loading || editing}>
          Refresh results
        </Button>
      </div>
    </>
  );
}
