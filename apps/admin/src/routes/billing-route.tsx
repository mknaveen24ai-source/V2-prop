import { useCallback, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardHeader, CardTitle, CardContent } from "@propfirm/ui/components/card";
import { Textarea } from "@propfirm/ui/components/textarea";
import { adminClient } from "../lib/api-client";
import { useResource, errorMessage } from "../hooks/use-resource";
import { ResourcePanel } from "../components/ui";
interface BillingOperations {
  page: number;
  nextPage: number | null;
  workers: Record<string, unknown>[];
  attribution: Record<string, unknown>[];
  ledger: Record<string, unknown>[];
  products: Record<string, unknown>[];
  subscriptions: Record<string, unknown>[];
  obligations: Record<string, unknown>[];
  financial: Record<string, unknown>;
  schedules: Record<string, unknown>[];
  closures: Record<string, unknown>[];
  attempts: Record<string, unknown>[];
  commissions: Record<string, unknown>[];
  limit: number;
}
function Records({ title, rows }: { title: string; rows: Record<string, unknown>[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto">
          {rows.length ? (
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  {Object.keys(rows[0]!).map((k) => (
                    <th className="p-2 align-top" key={k}>
                      {k.replaceAll("_", " ")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={typeof r["id"] === "string" ? r["id"] : i}>
                    {Object.entries(r).map(([k, v]) => (
                      <td className="max-w-xs break-words p-2 align-top" key={k}>
                        {v === null ? (
                          "—"
                        ) : typeof v === "object" ? (
                          <pre className="whitespace-pre-wrap text-xs">
                            {JSON.stringify(v, null, 2)}
                          </pre>
                        ) : typeof v === "string" ? (
                          v
                        ) : typeof v === "number" || typeof v === "boolean" ? (
                          v.toString()
                        ) : (
                          "—"
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p>No records.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
export function BillingRoute() {
  const [page, setPage] = useState(0);
  const resource = useResource(
    useCallback(
      async (signal: AbortSignal) =>
        (await adminClient.request(`/api/v1/admin/billing?page=${page}`, {
          authenticated: true,
          signal,
        })) as BillingOperations,
      [page],
    ),
  );
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    guard = useRef(false);
  async function supply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (guard.current) return;
    const form = event.currentTarget;
    let input: unknown;
    try {
      const raw = new FormData(form).get("schedule");
      if (typeof raw !== "string") throw new Error("Invalid input");
      input = JSON.parse(raw);
    } catch {
      setError("Enter valid schedule JSON with provenance, dated sessions, validity and a reason.");
      return;
    }
    if (
      !window.confirm(
        "Publish this authorized instrument schedule? It controls trading availability and Friday mandatory closing.",
      )
    )
      return;
    guard.current = true;
    setBusy(true);
    setError(null);
    try {
      await adminClient.request("/api/v1/admin/billing/schedules", {
        authenticated: true,
        method: "POST",
        json: input,
      });
      form.reset();
      resource.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold">Weekly billing and Friday operations</h1>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data && (
          <div className="flex flex-col gap-5">
            <p>
              History page {page + 1}: up to {resource.data.limit} records per view. Times are UTC.
              Billing actions cannot reset independent risk failures.
            </p>
            <div className="flex gap-2">
              <Button variant="outline" disabled={page === 0} onClick={() => setPage((v) => v - 1)}>
                Newer records
              </Button>
              <Button
                variant="outline"
                disabled={resource.data.nextPage === null}
                onClick={() => setPage(resource.data!.nextPage!)}
              >
                Older records
              </Button>
            </div>
            <Records title="Financial totals" rows={[resource.data.financial]} />
            <Records title="Active weekly products" rows={resource.data.products} />
            <Records title="Subscriptions and billing locks" rows={resource.data.subscriptions} />
            <Records
              title="Payments, renewals, unlocking and settlement evidence"
              rows={resource.data.obligations}
            />
            <Records title="Worker processing and completion" rows={resource.data.workers} />
            <Records title="Immutable revenue transaction evidence" rows={resource.data.ledger} />
            <Records title="Sticky referral attribution" rows={resource.data.attribution} />
            <Records title="Recorded affiliate commissions" rows={resource.data.commissions} />
            <Records title="Instrument schedules and provenance" rows={resource.data.schedules} />
            <Records
              title="Friday close queue and stranded positions"
              rows={resource.data.closures}
            />
            <Records title="Close attempts and execution outcomes" rows={resource.data.attempts} />
            <p>
              <Link className="underline" to="/payouts">
                Review payout eligibility and history
              </Link>{" "}
              ·{" "}
              <Link className="underline" to="/payment-reviews">
                Review payment mismatches
              </Link>
            </p>
            <Card>
              <CardHeader>
                <CardTitle asChild>
                  <h2>Supply an authorized instrument schedule</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                <p>
                  Requires Products Manage permission. Supply source authority, reference, IANA time
                  zone, verification and validity timestamps, explicit dated sessions, Friday
                  closing markers, suspension state, and an audit reason. Missing or stale schedules
                  keep instruments unavailable for new exposure.
                </p>
                <form className="flex flex-col gap-3" onSubmit={(e) => void supply(e)}>
                  <label className="block" htmlFor="instrument-schedule">
                    Authorized schedule JSON
                  </label>
                  <Textarea
                    id="instrument-schedule"
                    name="schedule"
                    rows={12}
                    required
                    disabled={busy}
                  />
                  {error && <p role="alert">{error}</p>}
                  <Button disabled={busy}>
                    {busy ? "Validating and publishing…" : "Validate and publish schedule"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          </div>
        )}
      </ResourcePanel>
    </div>
  );
}
