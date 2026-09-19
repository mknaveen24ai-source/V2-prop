import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { decidePayment, paymentDetail, AdminApiError, type DecisionResult } from "../lib/admin-api";
import { DateValue, FactGrid, Notice, ReasonDialog, ResourcePanel, Status } from "../components/ui";
import { useResource } from "../hooks/use-resource";

const UNCERTAIN =
  "Decision result could not be confirmed. Refresh the review before attempting another action.";
const CONCURRENT = "This review was already decided by another administrator.";

export function PaymentDetailRoute() {
  const { paymentId = "" } = useParams();
  const [action, setAction] = useState<"approve" | "reject" | null>(null);
  const focusReturn = useRef<HTMLButtonElement | null>(null);
  const [locked, setLocked] = useState(false);
  const [unlockAfterVersion, setUnlockAfterVersion] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<DecisionResult | null>(null);
  const detail = useResource(
    useCallback((signal: AbortSignal) => paymentDetail(paymentId, signal), [paymentId]),
  );
  useEffect(() => {
    if (unlockAfterVersion !== null && detail.version > unlockAfterVersion && detail.data) {
      if (detail.data.status === "MISMATCH_REVIEW" && detail.data.decision === null)
        setLocked(false);
      setUnlockAfterVersion(null);
    }
  }, [detail.data, detail.version, unlockAfterVersion]);

  function refresh() {
    setLocked(true);
    setUnlockAfterVersion(detail.version);
    detail.reload();
  }

  async function decide(reason: string): Promise<boolean> {
    if (action === null || locked) return false;
    try {
      const decision = await decidePayment(paymentId, action, reason);
      setResult(decision);
      setNotice(
        `${decision.decision} · ${decision.status}${decision.replayed ? " · replayed" : ""}. Refreshing review detail.`,
      );
      refresh();
      return true;
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 409) {
        setNotice(CONCURRENT);
        refresh();
        return true;
      }
      if (
        !(error instanceof AdminApiError) ||
        error.status === 0 ||
        error.status === 408 ||
        error.status >= 500 ||
        error.code === "INVALID_RESPONSE"
      ) {
        setNotice(UNCERTAIN);
        setLocked(true);
        return true;
      }
      throw error;
    }
  }

  const review = detail.data;
  return (
    <>
      <div className="space-y-3">
        <Link
          to="/payment-reviews"
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Payment reviews
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground-secondary">Settlement evidence</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
              Payment review
            </h1>
            <p className="admin-break mt-2 font-mono text-xs text-muted-foreground">{paymentId}</p>
          </div>
          {review && <Status value={review.status} />}
        </div>
      </div>
      {notice && (
        <Notice
          title={
            notice === UNCERTAIN
              ? "Decision unconfirmed"
              : notice === CONCURRENT
                ? "Review changed"
                : "Decision response"
          }
          variant={notice === UNCERTAIN ? "destructive" : "default"}
        >
          {notice}
        </Notice>
      )}
      {result && (
        <FactGrid
          facts={[
            { label: "Decision", value: <Status value={result.decision} /> },
            { label: "Backend status", value: <Status value={result.status} /> },
            { label: "Decided at", value: <DateValue value={result.decidedAt} /> },
            { label: "Replay", value: result.replayed ? "Yes" : "No" },
            { label: "Reason", value: result.reason },
            {
              label: "Fulfillment",
              value: result.fulfillment === undefined ? "Not returned" : "Returned by backend",
            },
          ]}
        />
      )}
      <div className="flex justify-end">
        <Button variant="outline" onClick={refresh} disabled={detail.loading}>
          Refresh review
        </Button>
      </div>
      <ResourcePanel loading={detail.loading} error={detail.error} onRetry={refresh}>
        {review && (
          <>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Review status</h2>
              <FactGrid
                facts={[
                  { label: "Payment status", value: <Status value={review.status} /> },
                  { label: "Mismatch reason", value: review.mismatchReason },
                  { label: "Provider status", value: review.providerStatus },
                  { label: "Created", value: <DateValue value={review.createdAt} /> },
                  { label: "Updated", value: <DateValue value={review.updatedAt} /> },
                ]}
              />
            </section>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Platform record</h2>
              <FactGrid
                facts={[
                  {
                    label: "Payment ID",
                    value: <span className="font-mono">{review.paymentId}</span>,
                  },
                  {
                    label: "Checkout ID",
                    value: <span className="font-mono">{review.checkoutId}</span>,
                  },
                  { label: "Trader ID", value: <span className="font-mono">{review.userId}</span> },
                  { label: "Checkout status", value: <Status value={review.checkoutStatus} /> },
                  {
                    label: "Expected USD amount",
                    value: (
                      <span className="font-mono">
                        {review.expectedUsdAmount} {review.currency}
                      </span>
                    ),
                  },
                ]}
              />
            </section>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Provider evidence</h2>
              <FactGrid
                facts={[
                  { label: "Provider", value: review.provider },
                  {
                    label: "Provider reference",
                    value: <span className="font-mono">{review.providerReference}</span>,
                  },
                  { label: "Provider status", value: review.providerStatus },
                  { label: "Asset", value: review.asset },
                  { label: "Network", value: review.network },
                ]}
              />
            </section>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Expected and received</h2>
              <FactGrid
                facts={[
                  {
                    label: "Expected asset quantity",
                    value: (
                      <span className="font-mono">
                        {review.expectedAssetQuantity ?? "Not available"}
                      </span>
                    ),
                  },
                  {
                    label: "Received asset quantity",
                    value: (
                      <span className="font-mono">
                        {review.receivedAssetQuantity ?? "Not available"}
                      </span>
                    ),
                  },
                  { label: "Asset", value: review.asset },
                ]}
              />
            </section>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Linked orders</h2>
              {review.orders.length ? (
                <div className="admin-table-wrap rounded-lg border border-border bg-card">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th scope="col">Order ID</th>
                        <th scope="col">Status</th>
                        <th scope="col">Final amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {review.orders.map((order) => (
                        <tr key={order.orderId}>
                          <td className="admin-break font-mono text-xs">{order.orderId}</td>
                          <td>
                            <Status value={order.status} />
                          </td>
                          <td className="font-mono text-xs">
                            {order.finalAmount} {order.currency}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                  No linked orders returned.
                </p>
              )}
            </section>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Payment event timeline</h2>
              {review.events.length ? (
                <ol className="space-y-3">
                  {review.events.map((event) => (
                    <li
                      key={event.providerEventId}
                      className="min-w-0 rounded-lg border border-border bg-card p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="admin-break font-mono text-xs">
                          {event.providerEventId}
                        </span>
                        <Status value={event.normalizedStatus} />
                      </div>
                      <FactGrid
                        facts={[
                          { label: "Event type", value: event.eventType },
                          { label: "Invoice ID", value: event.invoiceId },
                          { label: "Original delivery ID", value: event.originalDeliveryId },
                          {
                            label: "Redelivery",
                            value:
                              event.isRedelivery === null
                                ? "Not available"
                                : event.isRedelivery
                                  ? "Yes"
                                  : "No",
                          },
                          {
                            label: "Manually marked",
                            value:
                              event.manuallyMarked === null
                                ? "Not available"
                                : event.manuallyMarked
                                  ? "Yes"
                                  : "No",
                          },
                          {
                            label: "Overpaid",
                            value:
                              event.overPaid === null
                                ? "Not available"
                                : event.overPaid
                                  ? "Yes"
                                  : "No",
                          },
                          { label: "Received", value: <DateValue value={event.receivedAt} /> },
                          { label: "Processed", value: <DateValue value={event.processedAt} /> },
                        ]}
                      />
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
                  No payment events returned.
                </p>
              )}
            </section>
            <section className="space-y-3">
              <h2 className="text-lg font-semibold">Decision</h2>
              {review.decision ? (
                <FactGrid
                  facts={[
                    { label: "Decision", value: <Status value={review.decision.decision} /> },
                    { label: "Reason", value: review.decision.reason },
                    {
                      label: "Administrator ID",
                      value: <span className="font-mono">{review.decision.adminId}</span>,
                    },
                    { label: "Decided", value: <DateValue value={review.decision.createdAt} /> },
                    {
                      label: "Expected quantity at decision",
                      value: (
                        <span className="font-mono">
                          {review.decision.expectedAssetQuantity ?? "Not available"}
                        </span>
                      ),
                    },
                    {
                      label: "Received quantity at decision",
                      value: (
                        <span className="font-mono">
                          {review.decision.receivedAssetQuantity ?? "Not available"}
                        </span>
                      ),
                    },
                    { label: "Asset", value: review.decision.asset },
                    { label: "Network", value: review.decision.network },
                  ]}
                />
              ) : (
                <p className="text-sm text-muted-foreground">No decision recorded.</p>
              )}
            </section>
            {review.status === "MISMATCH_REVIEW" && review.decision === null && (
              <section className="space-y-3 rounded-lg border border-border-strong bg-background-secondary p-4">
                <h2 className="text-lg font-semibold">Decide settlement</h2>
                <p className="text-sm text-foreground-secondary">
                  Review the evidence above before submitting an explicit decision and reason.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={locked || detail.loading}
                    onClick={(event) => {
                      focusReturn.current = event.currentTarget;
                      setAction("approve");
                    }}
                  >
                    Approve settlement
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={locked || detail.loading}
                    onClick={(event) => {
                      focusReturn.current = event.currentTarget;
                      setAction("reject");
                    }}
                  >
                    Reject settlement
                  </Button>
                </div>
              </section>
            )}
          </>
        )}
      </ResourcePanel>
      <ReasonDialog
        returnFocusRef={focusReturn}
        open={action !== null}
        onOpenChange={(open) => {
          if (!open) setAction(null);
        }}
        title={action === "approve" ? "Approve settlement" : "Reject settlement"}
        description={
          <span>
            Payment <span className="admin-break font-mono">{paymentId}</span>. Current mismatch:{" "}
            <strong>{review?.mismatchReason ?? "Not provided"}</strong>. Decision:{" "}
            <strong>{action === "approve" ? "Approve settlement" : "Reject settlement"}</strong>.
          </span>
        }
        actionLabel={action === "approve" ? "Approve settlement" : "Reject settlement"}
        destructive={action === "reject"}
        onConfirm={decide}
      />
    </>
  );
}
