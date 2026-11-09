import { useCallback, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  keepPaymentInManualReview,
  paymentDetail,
  reconcilePayment,
  retryPaymentFulfillment,
} from "../lib/admin-api";
import { DateValue, FactGrid, Notice, ReasonDialog, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import {
  isActivePaymentProvider,
  paymentProviderLabel,
  paymentReviewReasonExplanation,
} from "../lib/payment-provider";

export function PaymentDetailRoute() {
  const { paymentId = "" } = useParams();
  const detail = useResource(
    useCallback((signal: AbortSignal) => paymentDetail(paymentId, signal), [paymentId]),
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [manualReviewOpen, setManualReviewOpen] = useState(false);
  const focusReturn = useRef<HTMLButtonElement | null>(null);

  async function run(action: "reconcile" | "retry-fulfillment"): Promise<void> {
    if (busy !== null) return;
    setBusy(action);
    setNotice(null);
    try {
      if (action === "reconcile") await reconcilePayment(paymentId);
      else await retryPaymentFulfillment(paymentId);
      setNotice(
        action === "reconcile"
          ? "Provider reconciliation completed."
          : "Fulfillment retry completed.",
      );
      detail.reload();
    } catch {
      setNotice(
        "The operation result is uncertain. Refresh durable payment evidence before retrying.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function keepForReview(reason: string): Promise<boolean> {
    if (busy !== null) return false;
    setBusy("manual-review");
    try {
      await keepPaymentInManualReview(paymentId, reason);
      setNotice("Payment remains in manual review. Its financial status was not overridden.");
      detail.reload();
      return true;
    } catch {
      setNotice("Manual-review state could not be confirmed. Refresh before retrying.");
      return true;
    } finally {
      setBusy(null);
    }
  }

  const payment = detail.data;
  return (
    <>
      <div className="space-y-3">
        <Link
          to="/payment-reviews"
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Payment ledger
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground-secondary">Payment operations</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
              Provider evidence
            </h1>
            <p className="admin-break mt-2 font-mono text-xs text-muted-foreground">{paymentId}</p>
          </div>
          {payment ? <Status value={payment.status} /> : null}
        </div>
      </div>

      {notice ? <Notice title="Operation status">{notice}</Notice> : null}

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          variant="outline"
          onClick={detail.reload}
          disabled={detail.loading || busy !== null}
        >
          Refresh evidence
        </Button>
        {payment && isActivePaymentProvider(payment.provider) ? (
          <Button variant="outline" onClick={() => void run("reconcile")} disabled={busy !== null}>
            Reconcile with provider
          </Button>
        ) : null}
        {payment?.status === "CONFIRMED" ? (
          <Button onClick={() => void run("retry-fulfillment")} disabled={busy !== null}>
            Retry fulfillment
          </Button>
        ) : null}
        {payment?.status === "MISMATCH_REVIEW" ? (
          <Button
            ref={focusReturn}
            variant="outline"
            onClick={() => setManualReviewOpen(true)}
            disabled={busy !== null}
          >
            Keep in manual review
          </Button>
        ) : null}
      </div>

      <ResourcePanel loading={detail.loading} error={detail.error} onRetry={detail.reload}>
        {payment ? (
          <div className="space-y-7">
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Authoritative record</h2>
              <FactGrid
                facts={[
                  { label: "Payment status", value: <Status value={payment.status} /> },
                  { label: "Provider", value: paymentProviderLabel(payment.provider) },
                  { label: "Provider status", value: payment.providerStatus ?? "Not available" },
                  { label: "Checkout status", value: <Status value={payment.checkoutStatus} /> },
                  {
                    label: "Expected USD",
                    value: `${payment.expectedUsdAmount} ${payment.currency}`,
                  },
                  {
                    label: "Review reason",
                    value:
                      payment.reviewReason === null ? (
                        "None"
                      ) : (
                        <span className="admin-break">
                          <span className="font-mono">{payment.reviewReason}</span>
                          {paymentReviewReasonExplanation(payment.reviewReason) === null
                            ? null
                            : ` — ${paymentReviewReasonExplanation(payment.reviewReason)}`}
                        </span>
                      ),
                  },
                  { label: "Created", value: <DateValue value={payment.createdAt} /> },
                  { label: "Updated", value: <DateValue value={payment.updatedAt} /> },
                ]}
              />
            </section>

            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Identifiers and settlement</h2>
              <FactGrid
                facts={[
                  {
                    label: "Payment ID",
                    value: <span className="font-mono">{payment.paymentId}</span>,
                  },
                  {
                    label: "Checkout ID",
                    value: <span className="font-mono">{payment.checkoutId}</span>,
                  },
                  {
                    label: "Trader ID",
                    value: <span className="font-mono">{payment.userId}</span>,
                  },
                  {
                    label: "Provider reference",
                    value: (
                      <span className="font-mono">{payment.providerReference ?? "Not bound"}</span>
                    ),
                  },
                  { label: "Crypto currency", value: payment.asset },
                  { label: "Network authority", value: payment.network ?? "Provider hosted" },
                  {
                    label: "Expected crypto",
                    value: payment.expectedAssetQuantity ?? "Not available",
                  },
                  {
                    label: "Received crypto",
                    value: payment.receivedAssetQuantity ?? "Not available",
                  },
                ]}
              />
            </section>

            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Invoice family</h2>
              {payment.invoiceFamily.length ? (
                <div className="admin-table-wrap rounded-lg border border-border bg-card">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Transaction</th>
                        <th>Relationship</th>
                        <th>Status</th>
                        <th>Crypto</th>
                        <th>Received</th>
                        <th>Last seen</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payment.invoiceFamily.map((invoice) => (
                        <tr key={invoice.transactionId}>
                          <td className="admin-break font-mono text-xs">{invoice.transactionId}</td>
                          <td>{invoice.relationship}</td>
                          <td>
                            <Status value={invoice.providerStatus} />
                          </td>
                          <td className="font-mono text-xs">
                            {invoice.cryptoAmount ?? "—"} {invoice.cryptoCurrency ?? ""}
                          </td>
                          <td className="font-mono text-xs">{invoice.receivedAmount ?? "—"}</td>
                          <td>
                            <DateValue value={invoice.lastSeenAt} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                  No provider invoice-family evidence is recorded. Retired providers remain
                  read-only.
                </p>
              )}
            </section>

            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Reconciliation attempts</h2>
              {payment.reconciliationAttempts.length ? (
                <ol className="space-y-3">
                  {payment.reconciliationAttempts.map((attempt, index) => (
                    <li
                      key={`${attempt.startedAt}-${index}`}
                      className="rounded-lg border border-border bg-card p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong>{attempt.trigger}</strong>
                        <Status value={attempt.outcome} />
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">
                        Provider: {attempt.providerStatus ?? "unavailable"} · Error:{" "}
                        {attempt.errorCode ?? "none"} · <DateValue value={attempt.completedAt} />
                      </p>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                  No reconciliation attempts recorded.
                </p>
              )}
            </section>

            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Callback timeline</h2>
              {payment.events.length ? (
                <ol className="space-y-3">
                  {payment.events.map((event) => (
                    <li
                      key={event.providerEventId}
                      className="rounded-lg border border-border bg-card p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="admin-break font-mono text-xs">
                          {event.providerEventId}
                        </span>
                        <Status value={event.normalizedStatus} />
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">
                        Received <DateValue value={event.receivedAt} /> · Processed{" "}
                        <DateValue value={event.processedAt} />
                      </p>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                  No callbacks recorded.
                </p>
              )}
            </section>
          </div>
        ) : null}
      </ResourcePanel>

      <ReasonDialog
        returnFocusRef={focusReturn}
        open={manualReviewOpen}
        onOpenChange={setManualReviewOpen}
        title="Keep payment in manual review"
        description="This records an operational hold only. It cannot mark the payment paid or change provider evidence."
        actionLabel="Keep in review"
        onConfirm={keepForReview}
      />
    </>
  );
}
