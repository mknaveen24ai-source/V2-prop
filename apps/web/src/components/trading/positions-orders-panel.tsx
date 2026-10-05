import * as React from "react";
import { ListOrderedIcon, RefreshCwIcon, WalletCardsIcon } from "lucide-react";
import type {
  TraderOrder,
  TraderPosition,
  TraderTradingAccount,
} from "@propfirm/contracts/trading";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { cn } from "@propfirm/ui/lib/utils";
import { formatDateTime } from "../../lib/date-display";
import { formatDecimalForDisplay } from "../../lib/decimal-display";
import type { RouteResource } from "../../routes/day42-route-utils";
import { PositionCloseDialog } from "./position-close-dialog";

type Panel = "orders" | "positions";

function orderStatusVariant(
  status: TraderOrder["status"],
): "success" | "danger" | "warning" | "outline" {
  if (status === "FILLED") return "success";
  if (status === "REJECTED") return "danger";
  if (status === "PENDING" || status === "ACCEPTED" || status === "TRIGGERED") return "warning";
  return "outline";
}

function LoadingRows({ label }: { readonly label: string }) {
  return (
    <div className="flex flex-col gap-2 p-4" aria-label={label} aria-busy="true">
      {Array.from({ length: 3 }, (_, index) => (
        <Skeleton key={index} className="h-12 w-full" />
      ))}
    </div>
  );
}

function OrdersTable({
  orders,
  canCancel,
  cancellingOrderId,
  onCancel,
}: {
  readonly orders: readonly TraderOrder[];
  readonly canCancel: boolean;
  readonly cancellingOrderId: string | null;
  readonly onCancel: (orderId: string) => void;
}) {
  if (orders.length === 0) {
    return (
      <Empty className="m-4 min-h-40">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ListOrderedIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No orders</EmptyTitle>
          <EmptyDescription>The API returned no orders for this trading account.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full min-w-[68rem] border-collapse text-left text-caption">
        <thead className="bg-background-secondary text-muted-foreground">
          <tr>
            {[
              "Symbol",
              "Side",
              "Type",
              "Volume",
              "Requested price",
              "SL",
              "TP",
              "Status",
              "Created",
              "Rejection",
              "Action",
            ].map((heading) => (
              <th key={heading} scope="col" className="whitespace-nowrap px-3 py-2.5 font-semibold">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {orders.map((order) => (
            <tr key={order.id}>
              <td className="px-3 py-3 font-semibold">{order.symbol}</td>
              <td className="px-3 py-3">{order.side}</td>
              <td className="px-3 py-3">{order.orderType}</td>
              <td className="numeric px-3 py-3">
                {formatDecimalForDisplay(order.requestedVolume, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {order.requestedPrice === null
                  ? "—"
                  : formatDecimalForDisplay(order.requestedPrice, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {order.stopLoss === null ? "—" : formatDecimalForDisplay(order.stopLoss, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {order.takeProfit === null ? "—" : formatDecimalForDisplay(order.takeProfit, 0)}
              </td>
              <td className="px-3 py-3">
                <Badge variant={orderStatusVariant(order.status)}>{order.status}</Badge>
              </td>
              <td className="whitespace-nowrap px-3 py-3">{formatDateTime(order.createdAt)}</td>
              <td className="max-w-52 overflow-wrap-anywhere px-3 py-3">
                {order.rejectionCode ?? "—"}
              </td>
              <td className="px-3 py-3">
                {canCancel && order.status === "PENDING" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={cancellingOrderId !== null}
                    onClick={() => onCancel(order.id)}
                  >
                    {cancellingOrderId === order.id ? "Cancelling…" : "Cancel"}
                  </Button>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PositionsTable({
  positions,
  onClose,
}: {
  readonly positions: readonly TraderPosition[];
  readonly onClose: (position: TraderPosition, trigger: HTMLButtonElement) => void;
}) {
  if (positions.length === 0) {
    return (
      <Empty className="m-4 min-h-40">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <WalletCardsIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No open positions</EmptyTitle>
          <EmptyDescription>
            The API returned no positions for this trading account.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="max-w-full overflow-x-auto">
      <table className="w-full min-w-[58rem] border-collapse text-left text-caption">
        <thead className="bg-background-secondary text-muted-foreground">
          <tr>
            {[
              "Symbol",
              "Side",
              "Initial volume",
              "Open volume",
              "Entry price",
              "Required margin",
              "SL",
              "TP",
              "Opened",
              "Status",
              "Action",
            ].map((heading) => (
              <th key={heading} scope="col" className="whitespace-nowrap px-3 py-2.5 font-semibold">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {positions.map((position) => (
            <tr key={position.id}>
              <td className="px-3 py-3 font-semibold">{position.symbol}</td>
              <td className="px-3 py-3">{position.side}</td>
              <td className="numeric px-3 py-3">
                {formatDecimalForDisplay(position.initialVolume, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {formatDecimalForDisplay(position.openVolume, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {formatDecimalForDisplay(position.entryPrice, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {position.requiredMargin === null
                  ? "—"
                  : formatDecimalForDisplay(position.requiredMargin, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {position.stopLoss === null ? "—" : formatDecimalForDisplay(position.stopLoss, 0)}
              </td>
              <td className="numeric px-3 py-3">
                {position.takeProfit === null
                  ? "—"
                  : formatDecimalForDisplay(position.takeProfit, 0)}
              </td>
              <td className="whitespace-nowrap px-3 py-3">{formatDateTime(position.openedAt)}</td>
              <td className="px-3 py-3">
                <Badge variant={position.status === "OPEN" ? "success" : "warning"}>
                  {position.status}
                </Badge>
              </td>
              <td className="px-3 py-3">
                {position.status === "OPEN" ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={(event) => onClose(position, event.currentTarget)}
                  >
                    Close
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PositionsOrdersPanel({
  account,
  orders,
  positions,
  onRefresh,
  onCancel,
  onClose,
}: {
  readonly account: TraderTradingAccount;
  readonly orders: RouteResource<readonly TraderOrder[]>;
  readonly positions: RouteResource<readonly TraderPosition[]>;
  readonly onRefresh: () => void;
  readonly onCancel: (orderId: string) => Promise<void>;
  readonly onClose: (
    accountId: string,
    positionId: string,
    volume: string,
    idempotencyKey: string,
  ) => Promise<void>;
}) {
  const [panel, setPanel] = React.useState<Panel>("orders");
  const [cancellingOrderId, setCancellingOrderId] = React.useState<string | null>(null);
  const [cancelError, setCancelError] = React.useState<string | null>(null);
  const [closePosition, setClosePosition] = React.useState<TraderPosition | null>(null);
  const [closeOpen, setCloseOpen] = React.useState(false);
  const closeTrigger = React.useRef<HTMLButtonElement | null>(null);

  async function cancel(orderId: string): Promise<void> {
    setCancellingOrderId(orderId);
    setCancelError(null);
    try {
      await onCancel(orderId);
    } catch (error: unknown) {
      setCancelError(
        error instanceof Error ? error.message : "The pending order was not cancelled.",
      );
    } finally {
      setCancellingOrderId(null);
    }
  }

  return (
    <Card className="gap-0 overflow-hidden py-0" aria-labelledby="positions-orders-title">
      <CardHeader className="flex-row items-center justify-between gap-3 border-b border-border px-3 py-3 sm:px-4">
        <div>
          <CardTitle asChild>
            <h2 id="positions-orders-title">Positions &amp; orders</h2>
          </CardTitle>
          <p className="mt-1 text-caption text-muted-foreground">Authoritative REST state</p>
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onRefresh}>
          <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
          Refresh
        </Button>
      </CardHeader>
      <div
        className="flex gap-1 border-b border-border p-1.5"
        role="tablist"
        aria-label="Trading records"
      >
        {(["orders", "positions"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={panel === value}
            onClick={() => setPanel(value)}
            className={cn(
              "min-h-11 rounded-md px-4 text-sm font-semibold outline-none transition-[color,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
              panel === value
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {value === "orders" ? "Orders" : "Positions"}
          </button>
        ))}
      </div>
      {cancelError === null ? null : (
        <div className="p-3">
          <Alert variant="destructive">
            <AlertTitle>Order not cancelled</AlertTitle>
            <AlertDescription>{cancelError}</AlertDescription>
          </Alert>
        </div>
      )}
      <CardContent className="px-0">
        {panel === "orders" ? (
          orders.status === "loading" ? (
            <LoadingRows label="Loading orders" />
          ) : orders.status === "error" ? (
            <div className="p-4 text-sm text-foreground-secondary" role="status">
              Orders are temporarily unavailable.
            </div>
          ) : (
            <OrdersTable
              orders={orders.data}
              canCancel={account.capabilities.cancelPendingOrder}
              cancellingOrderId={cancellingOrderId}
              onCancel={(orderId) => void cancel(orderId)}
            />
          )
        ) : positions.status === "loading" ? (
          <LoadingRows label="Loading positions" />
        ) : positions.status === "error" ? (
          <div className="p-4 text-sm text-foreground-secondary" role="status">
            Positions are temporarily unavailable.
          </div>
        ) : (
          <PositionsTable
            positions={positions.data}
            onClose={(position, trigger) => {
              closeTrigger.current = trigger;
              setClosePosition(position);
              setCloseOpen(true);
            }}
          />
        )}
      </CardContent>
      <PositionCloseDialog
        accountId={account.publicAccountId}
        position={closePosition}
        currentPosition={
          positions.status === "ready"
            ? positions.data.find((item) => item.id === closePosition?.id)
            : undefined
        }
        open={closeOpen}
        onOpenChange={setCloseOpen}
        onClose={onClose}
        returnFocus={() => closeTrigger.current?.isConnected && closeTrigger.current.focus()}
      />
    </Card>
  );
}
