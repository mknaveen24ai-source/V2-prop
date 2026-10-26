import { Badge } from "@propfirm/ui/components/badge";
import type { PayoutReconciliation } from "../lib/operations-api";
import { DateValue } from "./ui";

const REASONS: Readonly<Record<string, string>> = Object.freeze({
  TX_NOT_FOUND: "The transaction was not found on the chain after the grace period.",
  UNCONFIRMED_AFTER_GRACE: "Seen on the chain but still unconfirmed after the grace period.",
  TX_FAILED: "The transaction failed on the chain.",
  AMOUNT_MISMATCH: "The amount on the chain differs from the recorded payout.",
  RECIPIENT_MISMATCH: "The chain shows a different recipient than the payout destination.",
  TOKEN_CONTRACT_MISMATCH: "The token sent is not the expected USDT contract.",
  SENDER_NOT_FIRM_WALLET: "The sender is not the firm payout wallet.",
  DESTINATION_UNPARSEABLE: "The payout destination is not a valid address for its network.",
  TX_REFERENCE_FORMAT_INVALID: "The recorded transaction reference has the wrong shape.",
  NETWORK_UNSUPPORTED: "The payout network is not supported for verification.",
  SOURCE_UNAVAILABLE: "The chain data source could not be reached; it will be retried.",
});

function statusLabel(status: string): string {
  if (status === "MATCHED") return "Matched on chain";
  if (status === "RECONCILIATION_MISMATCH") return "Reconciliation mismatch";
  if (status === "SOURCE_UNAVAILABLE") return "Chain source unavailable";
  return "Awaiting chain confirmation";
}

/** The reason string of the evidence, only when it is one of the stable reason codes. */
function reasonOf(transfer: PayoutReconciliation): string | null {
  const reason = transfer.evidence["reason"];
  return typeof reason === "string" ? reason : null;
}

/**
 * P-02 (D-44): whether the transfer an admin recorded as paid can be seen on the chain. The
 * payout itself stays PAID; a mismatch raises a risk flag that holds the trader's next payout.
 * Reconciliation is shown beside the payout status, never in place of it.
 */
export function PayoutReconciliationStatus({
  transfer,
  compact = false,
}: {
  transfer: PayoutReconciliation | undefined;
  compact?: boolean;
}) {
  if (transfer === undefined) return null;
  const mismatch = transfer.reconciliationStatus === "RECONCILIATION_MISMATCH";
  const variant = mismatch
    ? "danger"
    : transfer.reconciliationStatus === "MATCHED"
      ? "success"
      : "warning";
  const reason = reasonOf(transfer);
  if (compact)
    return (
      <Badge
        variant={variant}
        aria-label={`On-chain check: ${statusLabel(transfer.reconciliationStatus)}`}
      >
        {mismatch ? "CHAIN MISMATCH" : statusLabel(transfer.reconciliationStatus).toUpperCase()}
      </Badge>
    );
  return (
    <section
      aria-label="On-chain reconciliation"
      className="space-y-2 rounded-md border border-border p-4 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">On-chain reconciliation</h3>
        <Badge variant={variant}>{statusLabel(transfer.reconciliationStatus)}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">Network</dt>
        <dd className="text-right font-mono">
          {transfer.asset} · {transfer.network}
        </dd>
        <dt className="text-muted-foreground">Recorded quantity</dt>
        <dd className="text-right font-mono">{transfer.assetQuantity}</dd>
        {transfer.btcUsdRate !== null && (
          <>
            <dt className="text-muted-foreground">BTC/USD rate used</dt>
            <dd className="text-right font-mono">{transfer.btcUsdRate}</dd>
          </>
        )}
        <dt className="text-muted-foreground">Checks so far</dt>
        <dd className="text-right">{transfer.attempts}</dd>
        {transfer.reconciledAt !== null && (
          <>
            <dt className="text-muted-foreground">Result recorded</dt>
            <dd className="text-right">
              <DateValue value={transfer.reconciledAt} />
            </dd>
          </>
        )}
        {transfer.nextAttemptAt !== null && transfer.reconciliationStatus !== "MATCHED" && (
          <>
            <dt className="text-muted-foreground">Next check</dt>
            <dd className="text-right">
              <DateValue value={transfer.nextAttemptAt} />
            </dd>
          </>
        )}
      </dl>
      {reason !== null && (
        <p className="text-xs text-muted-foreground">{REASONS[reason] ?? `Reason: ${reason}`}</p>
      )}
      {mismatch && (
        <p className="text-xs text-muted-foreground">
          The payout stays PAID. A risk flag now holds this trader's next payout until an admin
          reviews it.
        </p>
      )}
    </section>
  );
}
