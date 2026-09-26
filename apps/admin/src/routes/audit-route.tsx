import { useCallback, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { auditEvents, type AuditFilters } from "../lib/governance-api";

const emptyFilters: AuditFilters = { limit: 50, offset: 0 };

export function AuditRoute() {
  const [draft, setDraft] = useState<AuditFilters>(emptyFilters);
  const [filters, setFilters] = useState<AuditFilters>(emptyFilters);
  const resource = useResource(
    useCallback((signal: AbortSignal) => auditEvents(filters, signal), [filters]),
  );
  function update(key: keyof AuditFilters, value: string) {
    setDraft((current) => ({ ...current, [key]: value || undefined }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    setFilters({ ...draft, offset: 0 });
  }
  const page = resource.data;
  return (
    <>
      <header>
        <p className="text-sm font-medium text-foreground-secondary">Immutable evidence</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Admin audit</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Search the existing security event ledger. Audit history is read-only and ordered newest
          first.
        </p>
      </header>
      <form
        onSubmit={submit}
        className="grid gap-3 rounded-lg border border-border bg-card p-4 md:grid-cols-3 xl:grid-cols-4"
      >
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Actor
          <Input
            aria-label="Audit actor"
            value={draft.actor ?? ""}
            onChange={(event) => update("actor", event.target.value)}
            placeholder="Name, email, or ID"
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Action
          <Input
            aria-label="Audit action"
            value={draft.action ?? ""}
            onChange={(event) => update("action", event.target.value)}
            placeholder="ADMIN_DISABLED"
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Entity type
          <Input
            aria-label="Audit entity type"
            value={draft.entityType ?? ""}
            onChange={(event) => update("entityType", event.target.value)}
            placeholder="ADMIN_IDENTITY"
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Entity ID
          <Input
            aria-label="Audit entity ID"
            value={draft.entityId ?? ""}
            onChange={(event) => update("entityId", event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          From
          <Input
            aria-label="Audit from date"
            type="datetime-local"
            value={draft.from ?? ""}
            onChange={(event) => update("from", event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          To
          <Input
            aria-label="Audit to date"
            type="datetime-local"
            value={draft.to ?? ""}
            onChange={(event) => update("to", event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Request / correlation ID
          <Input
            aria-label="Audit request ID"
            value={draft.requestId ?? ""}
            onChange={(event) => update("requestId", event.target.value)}
          />
        </label>
        <div className="flex items-end gap-2">
          <Button type="submit">Search audit</Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDraft(emptyFilters);
              setFilters(emptyFilters);
            }}
          >
            Clear
          </Button>
        </div>
      </form>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {page?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table min-w-[70rem]">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Request</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((item) => (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={item.timestamp} />
                    </td>
                    <td>
                      <div className="text-sm font-medium">
                        {item.actor.displayName ?? "Unknown actor"}
                      </div>
                      <div className="admin-break text-xs text-muted-foreground">
                        {item.actor.email ?? item.actor.id ?? "System"}
                      </div>
                    </td>
                    <td>
                      <Status value={item.action} />
                    </td>
                    <td>
                      <div className="text-xs font-medium">
                        {item.target.type ?? "Not captured"}
                      </div>
                      <div className="admin-break font-mono text-xs text-muted-foreground">
                        {item.target.id ?? "—"}
                      </div>
                    </td>
                    <td className="admin-break font-mono text-xs">
                      {item.requestId ?? item.correlationId ?? "—"}
                    </td>
                    <td>
                      <details className="max-w-md text-xs">
                        <summary className="cursor-pointer font-medium text-foreground-secondary">
                          Inspect evidence
                        </summary>
                        <div className="mt-3 space-y-2">
                          <p>
                            <span className="font-semibold">Reason:</span>{" "}
                            {item.reason ?? "Not captured"}
                          </p>
                          <pre className="admin-break max-h-48 overflow-auto rounded bg-background p-3">
                            {JSON.stringify({ before: item.before, after: item.after }, null, 2)}
                          </pre>
                        </div>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            No audit events match these filters.
          </p>
        )}
      </ResourcePanel>
      {page && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            Offset {page.pagination.offset} · up to {page.pagination.limit} events
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={page.pagination.offset === 0}
              onClick={() =>
                setFilters((current) => ({
                  ...current,
                  offset: Math.max(0, (current.offset ?? 0) - 50),
                }))
              }
            >
              Previous
            </Button>
            <Button
              variant="outline"
              disabled={!page.pagination.hasMore}
              onClick={() =>
                setFilters((current) => ({ ...current, offset: (current.offset ?? 0) + 50 }))
              }
            >
              Next
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
