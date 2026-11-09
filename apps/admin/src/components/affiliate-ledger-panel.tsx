import { useCallback, useState } from "react";
import type { AdminAffiliateLedgerEntry } from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import { affiliateLedger } from "../lib/affiliate-api";
import { formatInstant, formatPercent, formatUsd } from "../lib/affiliate-format";
import { failureKind } from "../lib/phase-history-api";
import { LoadingBlock } from "./affiliate-ui";
import { FailureNotice } from "./phase-history-ui";
import { Notice } from "./ui";

/**
 * Immutable net-basis commission ledger. Totals and the as-of instant come from the server; the
 * rates on each row are the snapshot in force at issuance and are never recomputed here.
 */
export function AffiliateLedgerPanel({ affiliateId }: { affiliateId: string }) {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => affiliateLedger(affiliateId, signal), [affiliateId]),
  );
  const [older, setOlder] = useState<{
    entries: readonly AdminAffiliateLedgerEntry[];
    cursor: string | null;
  } | null>(null);
  const [paging, setPaging] = useState<{ busy: boolean; error: unknown }>({
    busy: false,
    error: null,
  });
  async function loadOlder(cursor: string) {
    setPaging({ busy: true, error: null });
    try {
      const page = await affiliateLedger(affiliateId, undefined, cursor);
      setOlder((current) => ({
        entries: [...(current?.entries ?? []), ...page.entries],
        cursor: page.nextCursor,
      }));
      setPaging({ busy: false, error: null });
    } catch (error) {
      setPaging({ busy: false, error });
    }
  }
  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || resource.data === null) {
    if (failureKind(resource.error) === "NOT_FOUND")
      return (
        <Notice title="Ledger unavailable">
          The ledger read is not available for this affiliate yet. This is not an empty ledger and
          no balance is implied.
        </Notice>
      );
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;
  }
  const ledger = resource.data;
  const entries = [...ledger.entries, ...(older?.entries ?? [])];
  const nextCursor = older === null ? ledger.nextCursor : older.cursor;
  return (
    <section aria-label="Commission ledger" className="space-y-3">
      <h3 className="text-base font-semibold">Net-basis commission ledger</h3>
      <p className="text-xs text-muted-foreground">
        Append-only, newest first. As of {formatInstant(ledger.asOf)} ({ledger.currency}).
      </p>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(
          [
            ["Recognized", ledger.totals.recognized],
            ["Available", ledger.totals.available],
            ["Reserved", ledger.totals.reserved],
            ["Paid", ledger.totals.paid],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-mono text-sm">{formatUsd(value)}</dd>
          </div>
        ))}
      </dl>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">No commission events have been recognized.</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">Recognized</th>
                <th scope="col">Category</th>
                <th scope="col">Payment</th>
                <th scope="col">Weeks (counted/allocated)</th>
                <th scope="col">Renewals before/after</th>
                <th scope="col">Tier before/after</th>
                <th scope="col">Net basis</th>
                <th scope="col">Rates (default/override/effective)</th>
                <th scope="col">Commission</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id}>
                  <td>{formatInstant(entry.recognizedAt)}</td>
                  <td>{entry.category.replaceAll("_", " ")}</td>
                  <td className="admin-break">{entry.paymentId}</td>
                  <td>
                    {entry.countedWeeks}/{entry.allocatedWeeks}
                  </td>
                  <td>
                    {entry.countBefore} to {entry.countAfter}
                  </td>
                  <td>
                    {entry.tierBefore} to {entry.tierAfter}
                  </td>
                  <td>{formatUsd(entry.netBasis)}</td>
                  <td>
                    {formatPercent(entry.defaultRate)} /{" "}
                    {entry.overrideRate === null ? "none" : formatPercent(entry.overrideRate)} /{" "}
                    {formatPercent(entry.effectiveRate)}
                  </td>
                  <td>{formatUsd(entry.commissionAmount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {nextCursor !== null && (
        <div className="space-y-2">
          <Button
            variant="outline"
            disabled={paging.busy}
            onClick={() => void loadOlder(nextCursor)}
          >
            Load older entries
          </Button>
          {paging.error !== null && <FailureNotice error={paging.error} />}
        </div>
      )}
    </section>
  );
}
