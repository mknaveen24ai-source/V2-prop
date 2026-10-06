import { useCallback, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import {
  createInventoryWindow,
  inventoryAdministration,
  productAdministration,
  updateInventoryWindow,
  type InventoryWindow,
} from "../lib/operations-api";

function isoDate(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? "" : parsed.toISOString().slice(0, 16);
}

export function InventoryRoute() {
  const resource = useResource(useCallback(inventoryAdministration, []));
  const products = useResource(useCallback(productAdministration, []));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selected = resource.data?.windows.find((window) => window.id === selectedId);

  async function mutate(operation: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      await operation();
      setNotice("Inventory change confirmed. Refreshing authoritative availability.");
    } catch (error) {
      setNotice(`Inventory change not confirmed: ${errorMessage(error)} Refresh before retrying.`);
    } finally {
      resource.reload();
      setPending(false);
    }
  }

  function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const mode = formText(values, "mode");
    const overlapMode = formText(values, "overlapMode");
    const startAt = new Date(formText(values, "startAt"));
    const end = formText(values, "endAt");
    if (Number.isNaN(startAt.valueOf()) || (end && Number.isNaN(new Date(end).valueOf()))) {
      setNotice("Enter valid start/end timestamps.");
      return;
    }
    void mutate(() =>
      createInventoryWindow({
        name: formText(values, "name").trim(),
        modelId: formText(values, "modelId"),
        accountSize: formText(values, "accountSize"),
        mode,
        overlapMode,
        priorityRank: overlapMode === "EXCLUSIVE" ? Number(values.get("priorityRank")) : null,
        allocatedQuantity: mode === "LIMITED" ? Number(values.get("allocatedQuantity")) : null,
        startAt: startAt.toISOString(),
        endAt: end ? new Date(end).toISOString() : null,
        reservationDurationMinutes: 10,
        lowStockThresholdPercent: formText(values, "lowStockThresholdPercent", "10"),
        visibility: formText(values, "visibility"),
        reason: formText(values, "reason").trim(),
      }),
    );
  }

  function submitUpdate(event: FormEvent<HTMLFormElement>, window: InventoryWindow) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    const mode = formText(values, "mode");
    const overlapMode = formText(values, "overlapMode");
    const end = formText(values, "endAt");
    if (end && Number.isNaN(new Date(end).valueOf())) {
      setNotice("Enter a valid end timestamp.");
      return;
    }
    void mutate(() =>
      updateInventoryWindow(window.id, window.version, formText(values, "reason").trim(), {
        name: formText(values, "name").trim(),
        mode,
        overlapMode,
        priorityRank: overlapMode === "EXCLUSIVE" ? Number(values.get("priorityRank")) : null,
        allocatedQuantity: mode === "LIMITED" ? Number(values.get("allocatedQuantity")) : null,
        endAt: end ? new Date(end).toISOString() : null,
        lowStockThresholdPercent: formText(values, "lowStockThresholdPercent", "10"),
        status: formText(values, "status"),
        visibility: formText(values, "visibility"),
      }),
    );
  }

  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Commerce authority</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
          Inventory windows
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Model-and-size allocation, overlapping sale windows, reservations, and pause controls.
        </p>
      </div>
      {notice && <Notice title="Inventory operation">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data && (
          <div className="space-y-5">
            <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
              <Card>
                <CardHeader>
                  <CardTitle>Sales windows</CardTitle>
                  <CardDescription>
                    {resource.data.windows.length} configured · sold and reserved units are never
                    editable.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {resource.data.windows.map((window) => (
                    <button
                      key={window.id}
                      type="button"
                      className={`w-full rounded-md border p-4 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${selected?.id === window.id ? "border-ring bg-accent" : "border-border"}`}
                      onClick={() => setSelectedId(window.id)}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong>{window.name}</strong>
                        <Status value={window.status} />
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {products.data?.models.find((model) => model.id === window.modelId)?.name ??
                          window.modelId}{" "}
                        · ${window.accountSize} · {window.mode} / {window.overlapMode}
                      </p>
                      <p className="mt-2 font-mono text-xs">
                        {window.remainingQuantity === null
                          ? "Unlimited"
                          : `${window.remainingQuantity} available`}{" "}
                        · {window.soldQuantity} sold · {window.reservedQuantity} reserved
                      </p>
                    </button>
                  ))}
                  {resource.data.windows.length === 0 && (
                    <p className="text-sm text-muted-foreground">No sales windows configured.</p>
                  )}
                </CardContent>
              </Card>
              <Card className="h-fit">
                <CardHeader>
                  <CardTitle>{selected ? "Edit window" : "Create window"}</CardTitle>
                  <CardDescription>
                    {selected
                      ? `Version ${selected.version}; model and size are immutable.`
                      : "New allocation becomes authoritative at its start time."}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <form
                    key={selected?.id ?? "create"}
                    className="space-y-3"
                    onSubmit={(event) =>
                      selected ? submitUpdate(event, selected) : submitCreate(event)
                    }
                  >
                    <label className="block space-y-1 text-sm">
                      Window name
                      <Input
                        name="name"
                        defaultValue={selected?.name ?? ""}
                        required
                        maxLength={160}
                      />
                    </label>
                    {!selected && (
                      <>
                        <label className="block space-y-1 text-sm">
                          Challenge model
                          <select name="modelId" className="admin-select" required>
                            {products.data?.models
                              .filter(
                                (model) =>
                                  model.status === "ACTIVE" && model.code === "PIPZORA_ONE_STEP",
                              )
                              .map((model) => (
                                <option key={model.id} value={model.id}>
                                  {model.number} · {model.name}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label className="block space-y-1 text-sm">
                          Account size
                          <select name="accountSize" className="admin-select">
                            <option value="5000">$5,000</option>
                            <option value="10000">$10,000</option>
                            <option value="25000">$25,000</option>
                            <option value="50000">$50,000</option>
                            <option value="100000">$100,000</option>
                            <option value="200000">$200,000</option>
                          </select>
                        </label>
                      </>
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1 text-sm">
                        Mode
                        <select
                          name="mode"
                          className="admin-select"
                          defaultValue={selected?.mode ?? "LIMITED"}
                        >
                          <option value="LIMITED">Limited</option>
                          <option value="UNLIMITED">Unlimited</option>
                        </select>
                      </label>
                      <label className="block space-y-1 text-sm">
                        Overlap
                        <select
                          name="overlapMode"
                          className="admin-select"
                          defaultValue={selected?.overlapMode ?? "ADDITIVE"}
                        >
                          <option value="ADDITIVE">Additive</option>
                          <option value="EXCLUSIVE">Exclusive</option>
                        </select>
                      </label>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1 text-sm">
                        Allocated units (limited)
                        <Input
                          name="allocatedQuantity"
                          type="number"
                          min="0"
                          defaultValue={selected?.allocatedQuantity ?? ""}
                        />
                      </label>
                      <label className="block space-y-1 text-sm">
                        Exclusive priority
                        <Input
                          name="priorityRank"
                          type="number"
                          min="0"
                          defaultValue={selected?.priorityRank ?? ""}
                        />
                      </label>
                    </div>
                    {!selected && (
                      <label className="block space-y-1 text-sm">
                        Start (local time)
                        <Input
                          name="startAt"
                          type="datetime-local"
                          required
                          defaultValue={isoDate(new Date().toISOString())}
                        />
                      </label>
                    )}
                    <label className="block space-y-1 text-sm">
                      End (local time, optional)
                      <Input
                        name="endAt"
                        type="datetime-local"
                        defaultValue={selected?.endAt ? isoDate(selected.endAt) : ""}
                      />
                    </label>
                    <label className="block space-y-1 text-sm">
                      Low-stock threshold %
                      <Input
                        name="lowStockThresholdPercent"
                        defaultValue="10"
                        inputMode="decimal"
                        required
                      />
                    </label>
                    {selected && (
                      <label className="block space-y-1 text-sm">
                        Status
                        <select
                          name="status"
                          className="admin-select"
                          defaultValue={selected.status}
                        >
                          <option value="ACTIVE">Active / resume</option>
                          <option value="PAUSED">Paused</option>
                          <option value="ENDED">Ended</option>
                        </select>
                      </label>
                    )}
                    <label className="block space-y-1 text-sm">
                      Visibility
                      <select
                        name="visibility"
                        className="admin-select"
                        defaultValue={selected?.visibility ?? "DISPLAYED"}
                      >
                        <option value="DISPLAYED">Displayed</option>
                        <option value="HIDDEN">Hidden</option>
                      </select>
                    </label>
                    <label className="block space-y-1 text-sm">
                      Reason
                      <Textarea name="reason" minLength={3} maxLength={500} required />
                    </label>
                    <Button
                      type="submit"
                      className="w-full"
                      disabled={
                        pending ||
                        (!selected &&
                          !products.data?.models.some(
                            (model) =>
                              model.status === "ACTIVE" && model.code === "PIPZORA_ONE_STEP",
                          ))
                      }
                    >
                      {pending ? "Saving…" : selected ? "Save versioned change" : "Create window"}
                    </Button>
                    {selected && (
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full"
                        onClick={() => setSelectedId(null)}
                      >
                        Create another window
                      </Button>
                    )}
                  </form>
                </CardContent>
              </Card>
            </div>
            <Card>
              <CardHeader>
                <CardTitle>Recent reservations</CardTitle>
                <CardDescription>
                  Latest 500; expiry and release are processed by the backend.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th scope="col">Reservation</th>
                        <th scope="col">Trader</th>
                        <th scope="col">Units</th>
                        <th scope="col">Status</th>
                        <th scope="col">Expires</th>
                      </tr>
                    </thead>
                    <tbody>
                      {resource.data.reservations.map((reservation) => (
                        <tr key={reservation.id}>
                          <td className="admin-break font-mono text-xs">{reservation.id}</td>
                          <td className="admin-break font-mono text-xs">{reservation.userId}</td>
                          <td>
                            {reservation.quantity} across {reservation.lineCount} lines
                          </td>
                          <td>
                            <Status value={reservation.status} />
                          </td>
                          <td>
                            <DateValue value={reservation.expiresAt} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {resource.data.reservations.length === 0 && (
                  <p className="text-sm text-muted-foreground">No recent reservations.</p>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </ResourcePanel>
    </>
  );
}
