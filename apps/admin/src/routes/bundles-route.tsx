import { challengeModelDisplayName } from "@propfirm/shared/challenge-products";
import { useCallback, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Textarea } from "@propfirm/ui/components/textarea";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import { bundleOrders, manualInventoryFulfill } from "../lib/operations-api";

export function BundlesRoute() {
  const resource = useResource(useCallback(bundleOrders, []));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selected = resource.data?.find((order) => order.id === selectedId);
  async function allocate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !selected?.publicPaymentId) return;
    const reason = formText(new FormData(event.currentTarget), "reason").trim();
    setPending(true);
    setNotice(null);
    try {
      await manualInventoryFulfill(selected.publicPaymentId, reason);
      setNotice("Manual allocation and fulfillment confirmed. Refreshing order state.");
    } catch (error) {
      setNotice(
        `Allocation not confirmed: ${errorMessage(error)} Inspect order and inventory before retrying.`,
      );
    } finally {
      resource.reload();
      setPending(false);
    }
  }
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Commerce operations</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Bundle orders</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          One payment, multiple challenge accounts, and explicit late-payment inventory allocation.
        </p>
      </div>
      {notice && <Notice title="Bundle operation">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_28rem]">
          <Card>
            <CardHeader>
              <CardTitle>Recent bundles</CardTitle>
              <CardDescription>
                Latest 500 orders; each line records its own challenge lineage.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {resource.data?.map((order) => (
                <button
                  key={order.id}
                  type="button"
                  className={`w-full rounded-md border p-4 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${selected?.id === order.id ? "border-ring bg-accent" : "border-border"}`}
                  onClick={() => setSelectedId(order.id)}
                >
                  <div className="flex flex-wrap justify-between gap-3">
                    <strong>{order.publicOrderId}</strong>
                    <Status value={order.status} />
                  </div>
                  <p className="mt-2 text-sm">
                    {order.quantity} accounts · USD {order.finalAmount} · payment{" "}
                    {order.paymentStatus ?? "not started"}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    <DateValue value={order.createdAt} />
                  </p>
                </button>
              ))}
              {resource.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">No bundle orders yet.</p>
              )}
            </CardContent>
          </Card>
          <Card className="h-fit border-border-strong">
            <CardHeader>
              <CardTitle>{selected?.publicOrderId ?? "Select a bundle"}</CardTitle>
              <CardDescription>
                {selected
                  ? `${selected.quantity} accounts · USD ${selected.finalAmount}`
                  : "Inspect exact order lines and linked settlement."}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {selected && (
                <>
                  <div className="grid gap-2 text-sm">
                    <p>
                      Trader:{" "}
                      <Link
                        to={`/traders/${selected.userId}`}
                        className="admin-break font-mono hover:underline"
                      >
                        {selected.userId}
                      </Link>
                    </p>
                    <p>
                      Checkout: <Status value={selected.checkoutStatus} />
                    </p>
                    <p>
                      Payment: {selected.publicPaymentId ?? "Not initiated"} ·{" "}
                      {selected.paymentStatus ?? "—"}
                    </p>
                    <p>Reservation: {selected.reservationId ?? "None"}</p>
                    <p>
                      Reservation expiry: <DateValue value={selected.reservationExpiresAt} />
                    </p>
                  </div>
                  <div className="space-y-2">
                    {selected.items.map((item) => (
                      <div key={item.index} className="rounded-md border border-border p-3 text-sm">
                        <div className="flex justify-between gap-2">
                          <strong>
                            #{item.index}{" "}
                            {challengeModelDisplayName(item.modelName) ?? item.challengeProductId}
                          </strong>
                          <Status value={item.status} />
                        </div>
                        <p className="mt-1 font-mono text-xs">
                          ${item.accountSize} · USD {item.unitFinalAmount}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Challenge: {item.challengeId ?? "Not fulfilled"}
                        </p>
                      </div>
                    ))}
                  </div>
                  {selected.checkoutStatus === "MANUAL_REVIEW" &&
                    selected.paymentStatus === "MANUAL_REVIEW" &&
                    selected.publicPaymentId && (
                      <form
                        onSubmit={(event) => void allocate(event)}
                        className="space-y-3 rounded-md border border-border-strong bg-background-secondary p-4"
                      >
                        <h3 className="font-semibold">Allocate valid inventory</h3>
                        <p className="text-xs text-muted-foreground">
                          The server atomically reserves all lines before fulfillment. If any line
                          is unavailable, the order remains in manual review. No refund is
                          initiated.
                        </p>
                        <label className="block space-y-1 text-sm">
                          Allocation reason
                          <Textarea name="reason" required minLength={3} maxLength={500} />
                        </label>
                        <Button type="submit" className="w-full" disabled={pending}>
                          {pending ? "Allocating…" : "Allocate and fulfill"}
                        </Button>
                      </form>
                    )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </ResourcePanel>
    </>
  );
}
