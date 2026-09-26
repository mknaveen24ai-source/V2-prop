import { useCallback, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { CompetitionCreateForm } from "../components/competition-create-form";
import { DateValue, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { competitions } from "../lib/competition-api";

const STATUSES = [
  "",
  "DRAFT",
  "REGISTRATION_OPEN",
  "WAITING_FOR_START",
  "ACTIVE",
  "ENDED",
  "FINALIZING",
  "COMPLETED",
  "CANCELLED",
] as const;

export function CompetitionsRoute() {
  const resource = useResource(useCallback((signal: AbortSignal) => competitions(signal), []));
  const [builderOpen, setBuilderOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return (resource.data ?? []).filter(
      (competition) =>
        (!status || competition.status === status) &&
        (!normalized ||
          competition.title.toLowerCase().includes(normalized) ||
          competition.slug.toLowerCase().includes(normalized) ||
          competition.publicCompetitionId.toLowerCase().includes(normalized)),
    );
  }, [query, resource.data, status]);
  const counts = useMemo(
    () => ({
      open: resource.data?.filter((item) => item.status === "REGISTRATION_OPEN").length ?? 0,
      active: resource.data?.filter((item) => item.status === "ACTIVE").length ?? 0,
      finalizing:
        resource.data?.filter((item) => item.status === "ENDED" || item.status === "FINALIZING")
          .length ?? 0,
      drafts: resource.data?.filter((item) => item.status === "DRAFT").length ?? 0,
    }),
    [resource.data],
  );

  if (builderOpen) {
    return <CompetitionCreateForm onCancel={() => setBuilderOpen(false)} />;
  }

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Competition operations</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Competitions</h1>
          <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
            Configure isolated simulated accounts, inspect authority state, and run explicit
            lifecycle and finalization operations.
          </p>
        </div>
        <Button onClick={() => setBuilderOpen(true)}>Create competition draft</Button>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["Registration open", counts.open, "REGISTRATION_OPEN"],
          ["Active now", counts.active, "ACTIVE"],
          ["Needs finalization", counts.finalizing, "FINALIZING"],
          ["Drafts", counts.drafts, "DRAFT"],
        ].map(([label, count, filter]) => (
          <button
            type="button"
            key={label}
            className="rounded-lg border border-border bg-card p-4 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setStatus(String(filter))}
          >
            <span className="text-xs font-medium text-muted-foreground">{label}</span>
            <span className="mt-2 block text-2xl font-semibold tabular-nums">{count}</span>
          </button>
        ))}
      </div>

      <Card>
        <CardContent className="grid gap-3 pt-6 sm:grid-cols-[minmax(14rem,1fr)_15rem_auto]">
          <label className="space-y-1 text-sm font-medium">
            Search
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Title, slug, or public ID"
            />
          </label>
          <label className="space-y-1 text-sm font-medium">
            Status
            <select
              className="admin-select"
              value={status}
              onChange={(event) => setStatus(event.target.value)}
            >
              {STATUSES.map((option) => (
                <option key={option || "ALL"} value={option}>
                  {option ? option.replaceAll("_", " ") : "All statuses"}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setQuery("");
                setStatus("");
              }}
            >
              Clear filters
            </Button>
          </div>
        </CardContent>
      </Card>

      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {rows.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table min-w-[78rem]">
              <thead>
                <tr>
                  <th>Competition</th>
                  <th>Status</th>
                  <th>Registration window</th>
                  <th>Start</th>
                  <th>End</th>
                  <th>Participants</th>
                  <th>Start mode</th>
                  <th>Rank version</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((competition) => (
                  <tr key={competition.id}>
                    <td>
                      <Link
                        to={`/competitions/${competition.id}`}
                        className="font-medium underline-offset-4 hover:underline"
                      >
                        {competition.title}
                      </Link>
                      <div className="mt-1 font-mono text-xs text-muted-foreground">
                        {competition.publicCompetitionId} · {competition.slug}
                      </div>
                    </td>
                    <td>
                      <Status value={competition.status} />
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={competition.registrationOpensAt} />
                      <div className="my-1 text-muted-foreground">to</div>
                      <DateValue value={competition.registrationClosesAt} />
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={competition.startsAt ?? competition.scheduledStartAt} />
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={competition.endsAt} />
                    </td>
                    <td>
                      <span className="font-medium tabular-nums">
                        {competition.capacity.registered}
                      </span>
                      <span className="text-muted-foreground">
                        {" "}
                        / {competition.capacity.maximum ?? "Unlimited"}
                      </span>
                    </td>
                    <td>
                      <Status value={competition.startMode} />
                    </td>
                    <td className="font-mono text-xs">{competition.rankVersion}</td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={competition.updatedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-8 text-center text-sm text-muted-foreground">
            No competitions match this view.
          </p>
        )}
      </ResourcePanel>
    </>
  );
}
