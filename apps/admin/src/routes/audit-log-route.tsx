import { useCallback, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { auditLogEvents, type AuditLogFilters } from "../lib/audit-log-api";

const emptyFilters: AuditLogFilters = { limit: 50 };

function isoFromLocal(value: string | undefined): string | undefined {
  if (value === undefined || value === "") return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

/** Read-only view of the append-only admin/support audit trail. There is deliberately no edit,
 * delete or export action here: the evidence cannot be changed from the application. */
export function AuditLogRoute() {
  const [draft, setDraft] = useState<AuditLogFilters>(emptyFilters);
  const [filters, setFilters] = useState<AuditLogFilters>(emptyFilters);
  // Cursors of the pages already visited, so "Newer" can step back without a second endpoint.
  const [trail, setTrail] = useState<string[]>([]);
  const resource = useResource(
    useCallback((signal: AbortSignal) => auditLogEvents(filters, signal), [filters]),
  );
  function update(key: keyof AuditLogFilters, value: string) {
    setDraft((current) => ({ ...current, [key]: value || undefined }));
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    setTrail([]);
    setFilters({
      ...draft,
      from: isoFromLocal(draft.from),
      to: isoFromLocal(draft.to),
      cursor: undefined,
    });
  }
  const page = resource.data;
  return (
    <>
      <header>
        <p className="text-sm font-medium text-foreground-secondary">Append-only evidence</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Audit log</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Every administrative and support action: who, in which role, what, on which target, from
          where, and the state before and after. Written in the same transaction as the action and
          read-only, newest first.
        </p>
      </header>
      <form
        onSubmit={submit}
        className="grid gap-3 rounded-lg border border-border bg-card p-4 md:grid-cols-3 xl:grid-cols-4"
      >
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Actor ID
          <Input
            aria-label="Audit log actor ID"
            value={draft.actorId ?? ""}
            onChange={(event) => update("actorId", event.target.value)}
            placeholder="Admin or support agent UUID"
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Action
          <Input
            aria-label="Audit log action"
            value={draft.action ?? ""}
            onChange={(event) => update("action", event.target.value)}
            placeholder="PAYOUT_TRANSITION"
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Target type
          <Input
            aria-label="Audit log target type"
            value={draft.targetType ?? ""}
            onChange={(event) => update("targetType", event.target.value)}
            placeholder="PAYOUT"
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Target ID
          <Input
            aria-label="Audit log target ID"
            value={draft.targetId ?? ""}
            onChange={(event) => update("targetId", event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          From
          <Input
            aria-label="Audit log from date"
            type="datetime-local"
            value={draft.from ?? ""}
            onChange={(event) => update("from", event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          To
          <Input
            aria-label="Audit log to date"
            type="datetime-local"
            value={draft.to ?? ""}
            onChange={(event) => update("to", event.target.value)}
          />
        </label>
        <label className="space-y-1 text-xs font-medium text-foreground-secondary">
          Request ID
          <Input
            aria-label="Audit log request ID"
            value={draft.requestId ?? ""}
            onChange={(event) => update("requestId", event.target.value)}
          />
        </label>
        <div className="flex items-end gap-2">
          <Button type="submit">Search audit log</Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setDraft(emptyFilters);
              setFilters(emptyFilters);
              setTrail([]);
            }}
          >
            Clear
          </Button>
        </div>
      </form>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {page?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table min-w-[78rem]">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Origin</th>
                  <th>Request</th>
                  <th>Evidence</th>
                </tr>
              </thead>
              <tbody>
                {page.items.map((item) => (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={item.occurredAt} />
                    </td>
                    <td>
                      <div className="text-sm font-medium">
                        {item.actor.displayName ?? "Unknown actor"}
                      </div>
                      <div className="admin-break text-xs text-muted-foreground">
                        {item.actor.role} · {item.actor.email ?? item.actor.id ?? "Unauthenticated"}
                      </div>
                    </td>
                    <td>
                      <Status value={item.action} />
                      {!item.recordedInTransaction && (
                        <div className="mt-1 text-xs text-destructive">
                          Fallback record (not in the action transaction)
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="text-xs font-medium">{item.target.type}</div>
                      <div className="admin-break font-mono text-xs text-muted-foreground">
                        {item.target.id ?? "—"}
                      </div>
                    </td>
                    <td className="admin-break text-xs">
                      <div className="font-mono">{item.ip ?? "—"}</div>
                      <div
                        className="max-w-48 truncate text-muted-foreground"
                        title={item.userAgent ?? ""}
                      >
                        {item.userAgent ?? "—"}
                      </div>
                    </td>
                    <td className="admin-break font-mono text-xs">{item.requestId}</td>
                    <td>
                      <details className="max-w-md text-xs">
                        <summary className="cursor-pointer font-medium text-foreground-secondary">
                          Inspect before / after
                        </summary>
                        <pre className="admin-break mt-3 max-h-48 overflow-auto rounded bg-background p-3">
                          {JSON.stringify({ before: item.before, after: item.after }, null, 2)}
                        </pre>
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
            Page {trail.length + 1} · up to {page.pagination.limit} events
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={trail.length === 0}
              onClick={() => {
                const previous = trail.slice(0, -1);
                setTrail(previous);
                setFilters((current) => ({ ...current, cursor: previous.at(-1) }));
              }}
            >
              Newer
            </Button>
            <Button
              variant="outline"
              disabled={!page.pagination.hasMore || page.pagination.nextCursor === null}
              onClick={() => {
                const next = page.pagination.nextCursor;
                if (next === null) return;
                setTrail((current) => [...current, next]);
                setFilters((current) => ({ ...current, cursor: next }));
              }}
            >
              Older
            </Button>
          </div>
        </div>
      )}
    </>
  );
}
