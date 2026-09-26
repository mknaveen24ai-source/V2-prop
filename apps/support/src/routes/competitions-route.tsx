import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, Notice, PageTitle, StatusBadge } from "../components/ui";
import { competitionContext, type CompetitionContext } from "../lib/support-api";

type LookupField = "publicId" | "competitionId" | "entryId";

function items(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function present(value: unknown): string {
  if (value === null || value === undefined) return "Not available";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return String(value);
  return JSON.stringify(value, null, 2);
}

export function SupportCompetitionsRoute() {
  const [field, setField] = useState<LookupField>("publicId");
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<CompetitionContext[] | null>(null);
  const [selected, setSelected] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || query.trim().length < 3) return;
    setPending(true);
    setError(null);
    setRows(null);
    try {
      const result = await competitionContext(field, query.trim());
      setRows(result);
      setSelected(0);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Competition context could not be loaded.",
      );
    } finally {
      setPending(false);
    }
  }

  const current = rows?.[selected];
  return (
    <>
      <PageTitle
        title="Competition context"
        description="Permission-safe investigation for competition, entry, ranking, risk, and finalization questions."
        actions={
          <Button asChild variant="outline">
            <Link to="/tickets">Open competition tickets</Link>
          </Button>
        }
      />
      <Notice title="Read-only support surface">
        Support cannot register participants, alter scores, disqualify entries, change rules,
        finalize competitions, or issue prizes. Escalate disputed authority state through a
        competition support ticket.
      </Notice>
      {error && (
        <Notice title="Lookup failed" variant="destructive">
          {error}
        </Notice>
      )}
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Find competition context</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(event) => void submit(event)}
            className="grid gap-3 sm:grid-cols-[14rem_minmax(16rem,1fr)_auto]"
          >
            <label className="space-y-1 text-sm font-medium">
              Lookup field
              <select
                className="support-select"
                value={field}
                onChange={(event) => setField(event.target.value as LookupField)}
              >
                <option value="publicId">Public ID or slug</option>
                <option value="competitionId">Internal competition UUID</option>
                <option value="entryId">Internal entry UUID</option>
              </select>
            </label>
            <label className="space-y-1 text-sm font-medium">
              Identifier
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                minLength={3}
                placeholder={
                  field === "publicId" ? "PZ-COMP-00000001, slug, entry, or account ID" : "UUID"
                }
                required
              />
            </label>
            <div className="flex items-end">
              <Button type="submit" disabled={pending || query.trim().length < 3}>
                {pending ? "Looking up…" : "Look up"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {rows && (
        <>
          <div className="support-table-wrap rounded-xl border border-border bg-card">
            <table className="support-table min-w-[72rem]">
              <thead>
                <tr>
                  <th>Competition</th>
                  <th>Entry</th>
                  <th>Type</th>
                  <th>State</th>
                  <th>Account</th>
                  <th>Rank</th>
                  <th>Score</th>
                  <th>Prize eligibility</th>
                  <th>Calculated</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr
                    key={`${row.competitionId}:${row.entryId ?? "none"}`}
                    className={selected === index ? "bg-accent/60" : undefined}
                  >
                    <td>
                      <button
                        type="button"
                        className="text-left font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => setSelected(index)}
                      >
                        {row.competitionTitle}
                      </button>
                      <div className="font-mono text-xs text-muted-foreground">
                        {row.publicCompetitionId}
                      </div>
                    </td>
                    <td className="font-mono text-xs">{row.publicEntryId ?? "Competition-wide"}</td>
                    <td>
                      {row.participantType ? <StatusBadge value={row.participantType} /> : "—"}
                    </td>
                    <td>
                      <StatusBadge value={row.entryStatus ?? row.competitionStatus} />
                    </td>
                    <td className="font-mono text-xs">{row.publicAccountId ?? "—"}</td>
                    <td className="tabular-nums">{row.rank ?? "—"}</td>
                    <td className="font-mono text-xs">{row.score ?? "—"}</td>
                    <td>
                      {row.prizeEligible === null
                        ? "—"
                        : row.prizeEligible
                          ? "Eligible"
                          : "Not eligible"}
                    </td>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={row.calculatedAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && (
            <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
              No competition context matched.
            </p>
          )}
        </>
      )}

      {current && <CompetitionInvestigation row={current} />}
    </>
  );
}

function CompetitionInvestigation({ row }: { row: CompetitionContext }) {
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Authority summary</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-px overflow-hidden rounded-md border border-border bg-border sm:grid-cols-2">
            <Fact label="Competition state" value={<StatusBadge value={row.competitionStatus} />} />
            <Fact
              label="Entry state"
              value={row.entryStatus ? <StatusBadge value={row.entryStatus} /> : null}
            />
            <Fact label="Registered" value={<DateValue value={row.registeredAt} />} />
            <Fact label="Disqualified" value={<DateValue value={row.disqualifiedAt} />} />
            <Fact
              label="Profit percent"
              value={row.profitPercent === null ? null : `${row.profitPercent}%`}
            />
            <Fact label="Net P&amp;L" value={row.netPnl} />
            <Fact
              label="Maximum drawdown"
              value={row.maximumDrawdownPercent === null ? null : `${row.maximumDrawdownPercent}%`}
            />
            <Fact label="Prize rank" value={row.prizeRank} />
          </dl>
        </CardContent>
      </Card>
      <Evidence
        title="Ranking formula"
        value={row.rankingConfig}
        empty="Ranking configuration is unavailable."
      />
      <Evidence
        title="Disqualification evidence"
        value={row.latestDisqualification}
        empty="No disqualification is recorded."
      />
      <Evidence
        title="Correction history"
        value={row.correctionHistory}
        empty="No corrections are recorded."
      />
      <Evidence
        title="Recent relevant trades"
        value={row.recentTrades}
        empty="No recent executions are recorded for this entry."
      />
      <Evidence
        title="Recent competition risk events"
        value={row.recentRiskEvents}
        empty="No competition risk breaches are recorded for this entry."
      />
      <Evidence
        title="Known reconciliation incidents"
        value={row.knownIncidents}
        empty="No open reconciliation incident is recorded."
      />
    </div>
  );
}

function Evidence({ title, value, empty }: { title: string; value: unknown; empty: string }) {
  const emptyValue =
    value === null || value === undefined || (Array.isArray(value) && value.length === 0);
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {emptyValue ? (
          <p className="text-sm text-muted-foreground">{empty}</p>
        ) : Array.isArray(value) ? (
          <div className="space-y-2">
            {items(value).map((item, index) => (
              <pre
                key={index}
                className="overflow-x-auto whitespace-pre-wrap rounded-md bg-background-secondary p-3 text-xs"
              >
                {present(item)}
              </pre>
            ))}
          </div>
        ) : (
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-md bg-background-secondary p-3 text-xs">
            {present(value)}
          </pre>
        )}
      </CardContent>
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0 bg-card p-3">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="support-break mt-1 text-sm font-medium">{value ?? "Not available"}</dd>
    </div>
  );
}
