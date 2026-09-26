import { useCallback, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import {
  activateBreakGlass,
  breakGlassStatus,
  changeOrderHalt,
  orderHaltStatus,
  revokeBreakGlass,
} from "../lib/break-glass-api";
import { reauthenticateAdmin } from "../lib/governance-api";

export function BreakGlassRoute() {
  const resource = useResource(useCallback(breakGlassStatus, []));
  const haltResource = useResource(useCallback(orderHaltStatus, []));
  const haltKey = useRef(crypto.randomUUID());
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [haltReason, setHaltReason] = useState("");
  const [haltConfirmation, setHaltConfirmation] = useState("");
  const [haltPassword, setHaltPassword] = useState("");
  const [haltTotp, setHaltTotp] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const active =
    resource.data?.status === "ACTIVE" && Date.parse(resource.data.expiresAt ?? "") > Date.now();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (reason.trim().length < 3 || !/^\d{6}$/.test(totp) || !password) {
      setFailure("Enter a reason, current password, and six-digit authenticator code.");
      return;
    }
    if (!active && confirmation !== "ACTIVATE BREAK GLASS") {
      setFailure("Type ACTIVATE BREAK GLASS exactly.");
      return;
    }
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      const proof = await reauthenticateAdmin(
        active ? "BREAK_GLASS_ACTION" : "BREAK_GLASS_ACTIVATION",
        password,
        totp,
      );
      if (active) {
        await revokeBreakGlass(reason.trim(), proof);
        setNotice("Break-glass elevation revoked.");
      } else {
        await activateBreakGlass(reason.trim(), proof);
        setNotice("Break-glass elevation active for 15 minutes.");
      }
      resource.reload();
      setReason("");
      setConfirmation("");
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPassword("");
      setTotp("");
      setPending(false);
    }
  }

  async function submitHalt(event: FormEvent) {
    event.preventDefault();
    if (pending || !active) return;
    const confirmation = haltResource.data?.halted ? "RESUME NEW ORDERS" : "HALT NEW ORDERS";
    if (
      haltConfirmation !== confirmation ||
      haltReason.trim().length < 3 ||
      !haltPassword ||
      !/^\d{6}$/.test(haltTotp)
    ) {
      setFailure(`Enter reason, current credentials, and type ${confirmation} exactly.`);
      return;
    }
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      const proof = await reauthenticateAdmin("BREAK_GLASS_ACTION", haltPassword, haltTotp);
      await changeOrderHalt({
        reason: haltReason.trim(),
        confirmation,
        idempotencyKey: haltKey.current,
        proof,
      });
      haltKey.current = crypto.randomUUID();
      haltResource.reload();
      setNotice(confirmation === "HALT NEW ORDERS" ? "New orders halted." : "New orders resumed.");
      setHaltReason("");
      setHaltConfirmation("");
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setHaltPassword("");
      setHaltTotp("");
      setPending(false);
    }
  }

  return (
    <main className="space-y-6">
      <header>
        <p className="text-sm font-medium text-destructive">Restricted operations</p>
        <h1 className="mt-1 text-2xl font-semibold">Break-glass controls</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Temporary, audited Super Admin elevation. A fresh authenticator proof is required for
          activation and every action.
        </p>
      </header>
      {failure && (
        <Notice title="Break-glass action failed" variant="destructive">
          {failure}
        </Notice>
      )}
      {notice && (
        <Notice title="Break-glass updated" variant="success">
          {notice}
        </Notice>
      )}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Break-glass status</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <Status value={resource.data?.status ?? "INACTIVE"} />
            {resource.data?.breakGlassId && (
              <p>
                Session: <code>{resource.data.breakGlassId}</code>
              </p>
            )}
            {resource.data?.activatedBy && <p>Activated by: {resource.data.activatedBy}</p>}
            {resource.data?.reason && <p>Reason: {resource.data.reason}</p>}
            {resource.data?.activatedAt && (
              <p>
                Activated: <DateValue value={resource.data.activatedAt} />
              </p>
            )}
            {resource.data?.expiresAt && (
              <p>
                Expires: <DateValue value={resource.data.expiresAt} />
              </p>
            )}
            <Link className="underline" to="/audit">
              View audit
            </Link>
            <p>
              <Link className="underline" to="/operations/break-glass/balance">
                Force set balance
              </Link>
            </p>
          </CardContent>
        </Card>
      </ResourcePanel>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>{active ? "Revoke now" : "Activate break-glass"}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form className="grid max-w-lg gap-3" onSubmit={(event) => void submit(event)}>
            <label className="space-y-1 text-sm">
              Reason
              <Input
                aria-label="Break-glass reason"
                minLength={3}
                required
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm">
              Current password
              <Input
                aria-label="Break-glass password"
                type="password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm">
              Authenticator code
              <Input
                aria-label="Break-glass authenticator code"
                inputMode="numeric"
                maxLength={6}
                required
                value={totp}
                onChange={(event) => setTotp(event.target.value)}
              />
            </label>
            {!active && (
              <label className="space-y-1 text-sm">
                Type ACTIVATE BREAK GLASS
                <Input
                  aria-label="Break-glass confirmation"
                  required
                  value={confirmation}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </label>
            )}
            <Button type="submit" variant="destructive" disabled={pending}>
              {active ? "Revoke now" : "Activate break-glass"}
            </Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Global new order halt</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <ResourcePanel
            loading={haltResource.loading}
            error={haltResource.error}
            onRetry={haltResource.reload}
          >
            <p className="text-sm">
              New orders: <strong>{haltResource.data?.halted ? "HALTED" : "ALLOWED"}</strong>
            </p>
          </ResourcePanel>
          <p className="text-sm text-muted-foreground">
            This control blocks new market and pending orders. Existing positions can still close;
            the Engine and risk evaluation continue.
          </p>
          <form className="grid max-w-lg gap-3" onSubmit={(event) => void submitHalt(event)}>
            <label className="space-y-1 text-sm">
              Reason
              <Input
                aria-label="Order halt reason"
                minLength={3}
                required
                value={haltReason}
                onChange={(event) => setHaltReason(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm">
              Current password
              <Input
                aria-label="Order halt password"
                type="password"
                required
                value={haltPassword}
                onChange={(event) => setHaltPassword(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm">
              Authenticator code
              <Input
                aria-label="Order halt authenticator code"
                inputMode="numeric"
                maxLength={6}
                required
                value={haltTotp}
                onChange={(event) => setHaltTotp(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm">
              Type {haltResource.data?.halted ? "RESUME NEW ORDERS" : "HALT NEW ORDERS"}
              <Input
                aria-label="Order halt confirmation"
                required
                value={haltConfirmation}
                onChange={(event) => setHaltConfirmation(event.target.value)}
              />
            </label>
            <Button
              type="submit"
              variant="destructive"
              disabled={!active || pending || haltResource.loading}
            >
              {haltResource.data?.halted ? "Resume new orders" : "Halt new orders"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
