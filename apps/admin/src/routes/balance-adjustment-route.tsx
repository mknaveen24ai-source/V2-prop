import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Notice } from "../components/ui";
import { errorMessage } from "../hooks/use-resource";
import { balancePreview, forceSetBalance, type BalancePreview } from "../lib/break-glass-api";
import { createBalanceGovernanceRequest, reauthenticateAdmin } from "../lib/governance-api";

export function BalanceAdjustmentRoute() {
  const [accountId, setAccountId] = useState("");
  const [targetBalance, setTargetBalance] = useState("");
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [preview, setPreview] = useState<BalancePreview | null>(null);
  const [governanceRequestId, setGovernanceRequestId] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [openPositionsAcknowledged, setOpenPositionsAcknowledged] = useState(false);
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const idempotencyKey = useRef(crypto.randomUUID());

  function clearPreview() {
    setPreview(null);
    setGovernanceRequestId("");
    setOpenPositionsAcknowledged(false);
    idempotencyKey.current = crypto.randomUUID();
  }

  async function showPreview(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      setPreview(await balancePreview(accountId.trim(), targetBalance.trim()));
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  async function authorize(scope: "ADMIN_GOVERNANCE_DECISION" | "BALANCE_ADJUSTMENT") {
    if (!password || !/^\d{6}$/.test(totp))
      throw new Error("Enter your current password and six-digit authenticator code.");
    return reauthenticateAdmin(scope, password, totp);
  }

  async function requestApproval() {
    if (pending || preview === null) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      if (reason.trim().length < 3) throw new Error("Enter a reason of at least three characters.");
      const proof = await authorize("ADMIN_GOVERNANCE_DECISION");
      const id = await createBalanceGovernanceRequest(
        preview.accountId,
        preview.targetBalance,
        reason.trim(),
        proof,
      );
      setGovernanceRequestId(id);
      setNotice(
        "Request recorded. A different Super Admin must approve the exact target balance in Governance.",
      );
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPassword("");
      setTotp("");
      setPending(false);
    }
  }

  async function execute() {
    if (pending || preview === null) return;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      if (confirmation !== "SET BALANCE" || !openPositionsAcknowledged)
        throw new Error("Type SET BALANCE and acknowledge the open-position warning.");
      if (!governanceRequestId) throw new Error("Enter an approved governance request ID.");
      if (reason.trim().length < 3) throw new Error("Enter a reason of at least three characters.");
      const proof = await authorize("BALANCE_ADJUSTMENT");
      const result = await forceSetBalance({
        accountId: preview.accountId,
        targetBalance: preview.targetBalance,
        expectedBalance: preview.currentBalance,
        governanceRequestId: governanceRequestId.trim(),
        reason: reason.trim(),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        idempotencyKey: idempotencyKey.current,
        proof,
      });
      const row = result as Record<string, unknown>;
      setNotice(
        `Balance adjustment recorded. Before ${String(row["before"])}, delta ${String(row["delta"])}, after ${String(row["after"])}. Risk: ${String(row["riskStatus"])}.`,
      );
      clearPreview();
    } catch (error) {
      setFailure(
        `${errorMessage(error)} Check the audit and account balance before retrying with the same key.`,
      );
    } finally {
      setPassword("");
      setTotp("");
      setPending(false);
    }
  }

  return (
    <main className="space-y-6">
      <header>
        <p className="text-sm font-medium text-destructive">Restricted operation</p>
        <h1 className="mt-1 text-2xl font-semibold">Force set balance</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          An exact closed balance correction creates an immutable ledger adjustment. Another Super
          Admin must approve the target before execution.
        </p>
        <Link to="/operations/break-glass" className="text-sm underline">
          Break-glass status
        </Link>
      </header>
      {failure && (
        <Notice title="Balance action failed" variant="destructive">
          {failure}
        </Notice>
      )}
      {notice && (
        <Notice title="Balance action updated" variant="success">
          {notice}
        </Notice>
      )}
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Preview</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form className="grid max-w-xl gap-3" onSubmit={(event) => void showPreview(event)}>
            <label className="space-y-1 text-sm">
              Account ID
              <Input
                aria-label="Balance account ID"
                required
                value={accountId}
                onChange={(event) => {
                  setAccountId(event.target.value);
                  clearPreview();
                }}
              />
            </label>
            <label className="space-y-1 text-sm">
              Exact target balance
              <Input
                aria-label="Target balance"
                inputMode="decimal"
                required
                value={targetBalance}
                onChange={(event) => {
                  setTargetBalance(event.target.value);
                  clearPreview();
                }}
              />
            </label>
            <Button type="submit" disabled={pending}>
              Preview balance correction
            </Button>
          </form>
        </CardContent>
      </Card>
      {preview && (
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Impact and approval</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <dl className="grid gap-2 sm:grid-cols-2">
              <div>
                <dt>Account</dt>
                <dd>{preview.publicAccountId}</dd>
              </div>
              <div>
                <dt>Open positions</dt>
                <dd>{preview.openPositions}</dd>
              </div>
              <div>
                <dt>Before</dt>
                <dd>{preview.currentBalance}</dd>
              </div>
              <div>
                <dt>Delta</dt>
                <dd>{preview.delta}</dd>
              </div>
              <div>
                <dt>After</dt>
                <dd>{preview.targetBalance}</dd>
              </div>
              <div>
                <dt>Current equity</dt>
                <dd>{preview.currentEquity}</dd>
              </div>
              <div>
                <dt>Floating P&amp;L</dt>
                <dd>{preview.floatingPnl}</dd>
              </div>
              <div>
                <dt>Estimated equity after</dt>
                <dd>{preview.estimatedEquityAfter}</dd>
              </div>
              <div>
                <dt>Daily floor</dt>
                <dd>{preview.dailyFloor ?? "Unavailable"}</dd>
              </div>
              <div>
                <dt>Drawdown floor</dt>
                <dd>{preview.drawdownFloor ?? "Unavailable"}</dd>
              </div>
            </dl>
            {preview.warning && (
              <Notice title="Open positions exist" variant="destructive">
                {preview.warning}
              </Notice>
            )}
            <label className="block space-y-1">
              Reason
              <Input
                aria-label="Balance reason"
                minLength={3}
                required
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <label className="block space-y-1">
              Internal reference (optional)
              <Input
                aria-label="Balance reference"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
              />
            </label>
            <label className="block space-y-1">
              Current password
              <Input
                aria-label="Balance password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="block space-y-1">
              Authenticator code
              <Input
                aria-label="Balance authenticator code"
                inputMode="numeric"
                maxLength={6}
                value={totp}
                onChange={(event) => setTotp(event.target.value)}
              />
            </label>
            <Button type="button" disabled={pending} onClick={() => void requestApproval()}>
              Request four-eyes approval
            </Button>
            <p>
              Have a different Super Admin approve the request in{" "}
              <Link to="/governance" className="underline">
                Governance
              </Link>
              .
            </p>
            <label className="block space-y-1">
              Approved request ID
              <Input
                aria-label="Approved balance request ID"
                value={governanceRequestId}
                onChange={(event) => setGovernanceRequestId(event.target.value)}
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={openPositionsAcknowledged}
                onChange={(event) => setOpenPositionsAcknowledged(event.target.checked)}
              />{" "}
              I understand balance is closed balance; open positions and P&amp;L remain.
            </label>
            <label className="block space-y-1">
              Type SET BALANCE
              <Input
                aria-label="Balance confirmation"
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </label>
            <Button
              type="button"
              variant="destructive"
              disabled={pending}
              onClick={() => void execute()}
            >
              Force set balance
            </Button>
          </CardContent>
        </Card>
      )}
    </main>
  );
}
