import { useEffect, useRef, useState } from "react";
import { Button } from "@propfirm/ui/components/button";
import {
  accountLifecyclesPage,
  type SupportLifecycle,
  type SupportLifecycleAssistance,
  type SupportLifecycleItem,
  type SupportLifecyclePage,
} from "../lib/support-api";
import { DateValue, Notice } from "./ui";

const ASSISTANCE: Record<SupportLifecycleAssistance, string> = {
  NONE: "No further assistance is needed.",
  EXPLAIN_RENEWAL:
    "Explain that coverage has to be renewed by the customer and what the deadlines below mean.",
  EXPLAIN_LIQUIDATION:
    "Explain that open positions are being closed because the account is being closed out.",
  EXPLAIN_TERMINATION:
    "Explain why the account has ended. Support cannot reopen it; an Admin decides.",
  EXPLAIN_HOLD:
    "Explain that the account is on hold while coverage lapses. Support cannot release holds.",
  ESCALATE_TO_ADMIN:
    "Escalate to an Admin. Support cannot release holds, approve, reopen or change the account.",
};

const humanize = (value: string) =>
  value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ");

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="support-break mt-0.5 text-sm">{children}</dd>
    </div>
  );
}

function Lifecycle({ lifecycle }: { lifecycle: SupportLifecycle }) {
  return (
    <div className="mt-2 space-y-3">
      <dl className="grid gap-2 sm:grid-cols-2">
        <Row label="State">{humanize(lifecycle.state)}</Row>
        <Row label="Coverage">{humanize(lifecycle.coverage)}</Row>
        <Row label="Paid through">
          <DateValue value={lifecycle.paidThrough} />
        </Row>
        <Row label="Unpaid termination at">
          <DateValue value={lifecycle.unpaidTerminationAt} />
        </Row>
        <Row label="Inactivity deadline">
          <DateValue value={lifecycle.inactivityDeadlineAt} />
        </Row>
        <Row label="Last qualifying activity">
          <DateValue value={lifecycle.lastQualifyingActivityAt} />
        </Row>
        <Row label="Holds">
          {lifecycle.holdReasons.length === 0
            ? "None"
            : lifecycle.holdReasons.map(humanize).join(", ")}
        </Row>
        <Row label="Liquidation">
          {lifecycle.liquidation.required
            ? `Required${lifecycle.liquidation.state === null ? "" : `, ${humanize(lifecycle.liquidation.state)}`}${lifecycle.liquidation.reason === null ? "" : ` (${humanize(lifecycle.liquidation.reason)})`}`
            : "Not required"}
        </Row>
      </dl>
      {lifecycle.terminal !== null && (
        <p className="text-sm">
          Ended <DateValue value={lifecycle.terminal.effectiveAt} />:{" "}
          {lifecycle.terminal.reasons.map(humanize).join(", ")}.
        </p>
      )}
      <p className="rounded-md bg-background-secondary p-2 text-xs">
        <strong>Suggested explanation:</strong> {ASSISTANCE[lifecycle.nextAssistance]}
      </p>
    </div>
  );
}

function Account({ item }: { item: SupportLifecycleItem }) {
  return (
    <li className="rounded-lg border border-border p-3">
      <p className="support-break text-sm font-semibold">{item.accountLabel}</p>
      {item.lifecycle !== null ? (
        <Lifecycle lifecycle={item.lifecycle} />
      ) : (
        <p className="mt-1 text-xs text-foreground-secondary">
          {item.model === "UNAVAILABLE"
            ? "Lifecycle details are temporarily unavailable for this account."
            : item.model === "LEGACY"
              ? "This account uses the earlier billing model; no rolling lifecycle applies."
              : "A rolling lifecycle does not apply to this account."}
        </p>
      )}
    </li>
  );
}

/**
 * Read-only lifecycle context for the ticket customer's accounts. It renders safe facts and a
 * suggested explanation only: there is no approve, release, Proceed, price, discount or reopen
 * control, and no Admin credential is involved. A ticket "Reopen" is unrelated to account reopening.
 */
export function AccountLifecycleContext({
  ticketId,
  initial,
  contextAvailable,
}: {
  ticketId: string;
  initial: SupportLifecyclePage | null;
  contextAvailable: boolean;
}) {
  const [page, setPage] = useState<SupportLifecyclePage | null>(initial);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    setPage(initial);
    setError(null);
    setLoading(false);
  }, [ticketId, initial]);
  async function more() {
    if (page?.nextCursor == null || loading) return;
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    try {
      const next = await accountLifecyclesPage(ticketId, page.nextCursor);
      if (current !== generation.current) return;
      if (next === null) {
        setError("Customer context is not available for this support session.");
        return;
      }
      setPage({
        asOf: next.asOf,
        items: [...page.items, ...next.items],
        nextCursor: next.nextCursor,
      });
    } catch (failure) {
      if (current === generation.current)
        setError(failure instanceof Error ? failure.message : "Accounts could not be loaded.");
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }
  return (
    <section
      className="rounded-xl border border-border bg-card p-4 sm:p-5"
      aria-labelledby="lifecycle-title"
    >
      <h2 id="lifecycle-title" className="text-lg font-semibold">
        Account lifecycle
      </h2>
      {!contextAvailable ? (
        <p className="mt-3 text-sm text-foreground-secondary">
          Account lifecycle is unavailable for this support session.
        </p>
      ) : page === null ? (
        <p className="mt-3 text-sm text-foreground-secondary">
          Account lifecycle could not be read right now. Try again later.
        </p>
      ) : page.items.length === 0 ? (
        <p className="mt-3 text-sm text-foreground-secondary">This customer has no accounts.</p>
      ) : (
        <div className="mt-3 space-y-3">
          <p className="text-xs text-foreground-secondary">
            Read-only. As of <DateValue value={page.asOf} />. Support cannot change accounts here.
          </p>
          <ul className="space-y-3">
            {page.items.map((item) => (
              <Account key={item.publicAccountId} item={item} />
            ))}
          </ul>
          {page.nextCursor !== null && (
            <Button variant="outline" disabled={loading} onClick={() => void more()}>
              {loading ? "Loading…" : "Load more accounts"}
            </Button>
          )}
        </div>
      )}
      {error && (
        <div className="mt-3">
          <Notice title="Could not load accounts" variant="destructive">
            {error}
          </Notice>
        </div>
      )}
    </section>
  );
}
