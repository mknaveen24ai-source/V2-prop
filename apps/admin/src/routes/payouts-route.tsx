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
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { PayoutReconciliationStatus } from "../components/payout-reconciliation-status";
import { PayoutProceedPanel } from "../components/payout-proceed-panel";
import { PayoutRiskFlags } from "../components/payout-risk-flags";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import {
  markPayoutPaid,
  payoutQueue,
  payoutReconciliationList,
  reauthenticatePayout,
  transitionPayout,
  type AdminPayout,
} from "../lib/operations-api";
import { usdtQuantityForNet } from "../lib/usdt-amount";

export function PayoutsRoute() {
  const resource = useResource(useCallback(payoutQueue, []));
  // P-02: the on-chain check beside each paid payout. It never blocks the queue; a failed load is
  // said plainly where the result would be.
  const reconciliation = useResource(useCallback(payoutReconciliationList, []));
  const reconciliationByPayout = new Map(
    (reconciliation.data ?? []).map((transfer) => [transfer.payoutId, transfer]),
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selected = resource.data?.find((item) => item.id === selectedId);
  // D-53: the USDT amount to send is the net rounded up to the token's decimals.
  const usdtQuantity =
    selected === undefined ? null : usdtQuantityForNet(selected.traderNetAmount, selected.network);
  const [action, setAction] = useState("START_REVIEW");

  async function submit(
    event: FormEvent<HTMLFormElement>,
    payout: AdminPayout,
    submittedAction: string,
  ) {
    event.preventDefault();
    if (pending) return;
    const values = new FormData(event.currentTarget);
    setPending(true);
    setNotice(null);
    try {
      if (submittedAction === "PAID") {
        const proof = await reauthenticatePayout(
          "PAYOUT_MARK_PAID",
          formText(values, "password"),
          formText(values, "totpCode"),
        );
        await markPayoutPaid(
          payout.id,
          {
            expectedVersion: payout.version,
            provider: formText(values, "provider").trim(),
            providerReference: formText(values, "providerReference").trim(),
            providerIdempotencyKey: formText(values, "providerIdempotencyKey").trim(),
            assetQuantity: formText(values, "assetQuantity").trim(),
            // D-48: BTC records the BTC/USD rate used; USDT must not send one.
            ...(payout.asset === "BTC"
              ? { btcUsdRate: formText(values, "btcUsdRate").trim() }
              : {}),
          },
          proof,
        );
      } else {
        const transition = submittedAction as
          "START_REVIEW" | "APPROVE" | "REJECT" | "CANCEL" | "MARK_PROCESSING";
        const proof =
          transition === "MARK_PROCESSING"
            ? await reauthenticatePayout(
                "PAYOUT_PROVIDER_SEND",
                formText(values, "password"),
                formText(values, "totpCode"),
              )
            : undefined;
        await transitionPayout(
          payout.id,
          payout.version,
          transition,
          formText(values, "reason").trim(),
          proof,
        );
      }
      setNotice("Payout operation confirmed. Refreshing authoritative status.");
    } catch (error) {
      setNotice(
        `Payout operation not confirmed: ${errorMessage(error)} Inspect status before retrying. A reauth proof is single-use.`,
      );
    } finally {
      resource.reload();
      reconciliation.reload();
      setPending(false);
    }
  }
  const actions =
    selected?.status === "REQUESTED"
      ? ["START_REVIEW", "CANCEL"]
      : selected?.status === "UNDER_REVIEW"
        ? ["APPROVE", "REJECT", "CANCEL"]
        : selected?.status === "APPROVED"
          ? ["MARK_PROCESSING", "CANCEL"]
          : selected?.status === "PROCESSING"
            ? ["PAID"]
            : [];
  const currentAction = actions.includes(action) ? action : actions[0];
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Settlement authority</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Payouts</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Version-bound review, provider-processing reauthentication, and one durable paid
          settlement.
        </p>
      </div>
      {notice && <Notice title="Payout operation">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_25rem]">
          <Card>
            <CardHeader>
              <CardTitle>Requests</CardTitle>
              <CardDescription>
                {resource.data?.length ?? 0} historical and active Universal requests.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {resource.data?.map((payout) => (
                <button
                  type="button"
                  key={payout.id}
                  className={`w-full rounded-md border p-4 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${selected?.id === payout.id ? "border-ring bg-accent" : "border-border"}`}
                  onClick={() => {
                    setSelectedId(payout.id);
                    setAction("START_REVIEW");
                  }}
                >
                  <div className="flex flex-wrap justify-between gap-3">
                    <strong>{payout.publicPayoutId}</strong>
                    <span className="flex flex-wrap items-center gap-2">
                      <Status value={payout.status} />
                      <PayoutReconciliationStatus
                        compact
                        transfer={reconciliationByPayout.get(payout.id)}
                      />
                    </span>
                  </div>
                  <p className="mt-2 font-mono text-sm">
                    USD {payout.requestedGrossAmount} gross · {payout.splitTraderPct}% trader split
                    · {payout.asset} on {payout.network}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    <DateValue value={payout.requestedAt} /> · Trader {payout.userId}
                  </p>
                </button>
              ))}
              {resource.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">No payout requests.</p>
              )}
            </CardContent>
          </Card>
          <Card className="h-fit border-border-strong">
            <CardHeader>
              <CardTitle>{selected ? selected.publicPayoutId : "Select a request"}</CardTitle>
              <CardDescription>
                {selected
                  ? `Version ${selected.version} · account ${selected.fundedAccountId}`
                  : "Choose a payout to inspect allowed actions."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {selected && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 rounded-md border border-border p-4 text-sm">
                    <span>Gross request</span>
                    <strong className="text-right font-mono">
                      USD {selected.requestedGrossAmount}
                    </strong>
                    <span>Trader split</span>
                    <strong className="text-right font-mono">{selected.splitTraderPct}%</strong>
                    <span>Trader net</span>
                    <strong className="text-right font-mono">
                      {selected.traderNetAmount ?? "Not set"}
                    </strong>
                    <span>Pays</span>
                    <strong className="text-right font-mono">
                      {selected.asset} · {selected.network}
                    </strong>
                    <span>Status</span>
                    <span className="text-right">
                      <Status value={selected.status} />
                    </span>
                  </div>
                  <Link
                    to={`/traders/${selected.userId}`}
                    className="admin-break text-sm underline-offset-4 hover:underline"
                  >
                    Open trader {selected.userId}
                  </Link>
                  {(selected.status === "PAID" ||
                    selected.status === "REJECTED" ||
                    selected.status === "CANCELLED") && (
                    <PayoutProceedPanel
                      key={selected.id}
                      payoutId={selected.id}
                      fundedAccountId={selected.fundedAccountId}
                      settlement={selected.settlement}
                    />
                  )}
                  <PayoutRiskFlags payoutId={selected.id} />
                  <PayoutReconciliationStatus transfer={reconciliationByPayout.get(selected.id)} />
                  {selected.status === "PAID" &&
                    reconciliation.error !== null &&
                    !reconciliationByPayout.has(selected.id) && (
                      <p className="text-xs text-muted-foreground">
                        On-chain status is unavailable: {reconciliation.error}
                      </p>
                    )}
                  {currentAction && (
                    <form
                      key={`${selected.id}:${selected.version}:${currentAction}`}
                      className="space-y-3"
                      onSubmit={(event) => void submit(event, selected, currentAction)}
                    >
                      <label className="block space-y-1 text-sm">
                        Action
                        <select
                          className="admin-select"
                          value={currentAction}
                          onChange={(event) => setAction(event.target.value)}
                        >
                          {actions.map((item) => (
                            <option key={item} value={item}>
                              {item.replaceAll("_", " ")}
                            </option>
                          ))}
                        </select>
                      </label>
                      {currentAction !== "PAID" && (
                        <label className="block space-y-1 text-sm">
                          Review reason
                          <Textarea name="reason" required minLength={3} maxLength={1000} />
                        </label>
                      )}
                      {currentAction === "PAID" && (
                        <>
                          <p className="rounded-md border border-border bg-background-secondary p-3 text-xs text-muted-foreground">
                            Record the manual transfer from the firm wallet: {selected.asset} on{" "}
                            {selected.network}.{" "}
                            {selected.asset === "BTC"
                              ? "Enter the exact BTC quantity sent and the BTC/USD rate you used; the chain must show that quantity."
                              : `Send exactly the trader net (${selected.traderNetAmount ?? "not set"} USDT)${
                                  usdtQuantity !== null && usdtQuantity !== selected.traderNetAmount
                                    ? `, rounded up to the token's decimals (${usdtQuantity} USDT)`
                                    : ""
                                }; the firm pays the network fee and the rounding.`}
                          </p>
                          <label className="block space-y-1 text-sm">
                            Provider
                            <Input
                              name="provider"
                              required
                              readOnly
                              defaultValue="MANUAL_FIRM_WALLET"
                            />
                          </label>
                          <label className="block space-y-1 text-sm">
                            Provider reference
                            <Input name="providerReference" required />
                          </label>
                          <label className="block space-y-1 text-sm">
                            Provider idempotency key
                            <Input name="providerIdempotencyKey" required maxLength={128} />
                          </label>
                          <label className="block space-y-1 text-sm">
                            Exact asset quantity
                            <Input
                              name="assetQuantity"
                              required
                              inputMode="decimal"
                              pattern="(?:0|[1-9][0-9]*)\.[0-9]{8}"
                              defaultValue={selected.asset === "USDT" ? (usdtQuantity ?? "") : ""}
                            />
                          </label>
                          {selected.asset === "BTC" && (
                            <label className="block space-y-1 text-sm">
                              BTC/USD rate used
                              <Input
                                name="btcUsdRate"
                                required
                                inputMode="decimal"
                                pattern="(?:0|[1-9][0-9]*)\.[0-9]{8}"
                              />
                            </label>
                          )}
                        </>
                      )}
                      {(currentAction === "MARK_PROCESSING" || currentAction === "PAID") && (
                        <>
                          <div className="rounded-md border border-border bg-background-secondary p-3 text-xs text-muted-foreground">
                            Sensitive payout actions require a fresh password and TOTP proof. This
                            does not send funds automatically; record the external provider outcome
                            accurately.
                          </div>
                          <label className="block space-y-1 text-sm">
                            Admin password
                            <Input
                              name="password"
                              type="password"
                              autoComplete="current-password"
                              required
                            />
                          </label>
                          <label className="block space-y-1 text-sm">
                            Authenticator code
                            <Input
                              name="totpCode"
                              inputMode="numeric"
                              pattern="[0-9]{6}"
                              maxLength={6}
                              required
                            />
                          </label>
                        </>
                      )}
                      <Button type="submit" className="w-full" disabled={pending}>
                        {pending
                          ? "Working…"
                          : `Confirm ${currentAction.replaceAll("_", " ").toLowerCase()}`}
                      </Button>
                    </form>
                  )}
                  {actions.length === 0 && (
                    <p className="text-sm text-muted-foreground">
                      No further action is available in this status.
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </ResourcePanel>
    </>
  );
}
