import { useCallback } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Inbox } from "lucide-react";
import { queues, type QueueName } from "../lib/support-api";
import { useResource } from "../hooks/use-resource";
import { PageTitle, ResourcePanel } from "../components/ui";

const labels: Record<QueueName, string> = {
  UNASSIGNED: "Unassigned",
  MY: "My queue",
  TEAM: "Team",
  WAITING: "Waiting",
  ESCALATED: "Escalated",
  URGENT: "Urgent",
  RESOLVED: "Resolved",
};
export function QueuesRoute() {
  const load = useCallback((signal: AbortSignal) => queues(signal), []);
  const resource = useResource(load);
  return (
    <>
      <PageTitle
        title="Queue overview"
        description="Live counts from the support workspace."
        actions={
          <Link className="support-link-button" to="/tickets">
            Browse tickets <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        }
      />
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex items-center gap-2 border-b border-border px-5 py-4 text-sm font-semibold">
            <Inbox size={18} aria-hidden="true" /> Operational queue counts
          </div>
          <dl className="grid sm:grid-cols-2 xl:grid-cols-3">
            {resource.data?.map(({ queue, count }) => (
              <div
                key={queue}
                className="flex min-h-28 items-center border-b border-r border-border p-5"
              >
                <div>
                  <dt className="text-sm font-medium text-foreground-secondary">
                    {labels[queue] ?? queue}
                  </dt>
                  <dd className="numeric mt-2 text-3xl font-semibold">{count}</dd>
                </div>
              </div>
            ))}
          </dl>
        </div>
        <p className="text-xs text-muted-foreground">
          Counts come from the support service. Browse tickets using the available list filters.
        </p>
      </ResourcePanel>
    </>
  );
}
