import { useCallback, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import {
  createGovernanceRequest,
  decideGovernanceRequest,
  governanceRequests,
  reauthenticateAdmin,
} from "../lib/governance-api";

export function GovernanceRoute() {
  const [status, setStatus] = useState("");
  const resource = useResource(
    useCallback((signal: AbortSignal) => governanceRequests(status, signal), [status]),
  );
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [decisionReason, setDecisionReason] = useState("");
  const [request, setRequest] = useState({
    targetId: "",
    reason: "",
    proposedRole: "" as "" | "ADMIN" | "SUPER_ADMIN",
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function proof() {
    if (password.length < 1 || !/^\d{6}$/.test(totp))
      throw new Error("Enter your current password and six-digit authenticator code.");
    return reauthenticateAdmin("ADMIN_GOVERNANCE_DECISION", password, totp);
  }
  async function run(action: (proof: string) => Promise<unknown>, message: string) {
    if (pending) return false;
    setPending(true);
    setFailure(null);
    setNotice(null);
    try {
      await action(await proof());
      setNotice(message);
      resource.reload();
      return true;
    } catch (error) {
      setFailure(errorMessage(error));
      return false;
    } finally {
      setPassword("");
      setTotp("");
      setPending(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void (async () => {
      const succeeded = await run(
        (reauthProof) =>
          createGovernanceRequest(
            {
              targetId: request.targetId,
              reason: request.reason,
              ...(request.proposedRole ? { proposedRole: request.proposedRole } : {}),
            },
            reauthProof,
          ),
        "Governance request recorded. A different Super Admin must decide it.",
      );
      if (succeeded) setRequest({ targetId: "", reason: "", proposedRole: "" });
    })();
  }
  function decide(id: string, decision: "APPROVED" | "REJECTED") {
    if (decisionReason.trim().length < 3) {
      setFailure("Enter a decision reason of at least three characters.");
      return;
    }
    void (async () => {
      const succeeded = await run(
        (reauthProof) => decideGovernanceRequest(id, decision, decisionReason.trim(), reauthProof),
        `Governance request ${decision.toLowerCase()}. Approval remains awaiting an explicit allowlisted executor.`,
      );
      if (succeeded) setDecisionReason("");
    })();
  }

  return (
    <>
      <header>
        <p className="text-sm font-medium text-foreground-secondary">Dual control</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">
          Four-eyes governance
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Requests and decisions are durable. Requesters cannot approve their own request, and
          approval records intent without executing arbitrary code.
        </p>
      </header>
      {notice && (
        <Notice title="Governance updated" variant="success">
          {notice}
        </Notice>
      )}
      {failure && (
        <Notice title="Governance action failed" variant="destructive">
          {failure}
        </Notice>
      )}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Request Admin access review</h2>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm font-medium">
                Target Admin ID
                <Input
                  aria-label="Governance target Admin ID"
                  value={request.targetId}
                  onChange={(event) =>
                    setRequest((current) => ({ ...current, targetId: event.target.value }))
                  }
                  required
                />
              </label>
              <label className="space-y-1 text-sm font-medium">
                Proposed role
                <select
                  aria-label="Governance proposed role"
                  className="admin-select"
                  value={request.proposedRole}
                  onChange={(event) =>
                    setRequest((current) => ({
                      ...current,
                      proposedRole: event.target.value as typeof current.proposedRole,
                    }))
                  }
                >
                  <option value="">Review only</option>
                  <option value="ADMIN">Admin</option>
                  <option value="SUPER_ADMIN">Super Admin</option>
                </select>
              </label>
              <label className="space-y-1 text-sm font-medium sm:col-span-2">
                Request reason
                <Input
                  aria-label="Governance request reason"
                  minLength={3}
                  value={request.reason}
                  onChange={(event) =>
                    setRequest((current) => ({ ...current, reason: event.target.value }))
                  }
                  required
                />
              </label>
              <div className="sm:col-span-2">
                <Button type="submit" disabled={pending}>
                  Create request
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Decision authorization</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <label className="space-y-1 text-sm font-medium">
              Current password
              <Input
                aria-label="Governance current password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm font-medium">
              Authenticator code
              <Input
                aria-label="Governance authenticator code"
                inputMode="numeric"
                maxLength={6}
                value={totp}
                onChange={(event) => setTotp(event.target.value)}
              />
            </label>
            <label className="space-y-1 text-sm font-medium">
              Decision reason
              <Input
                aria-label="Governance decision reason"
                value={decisionReason}
                onChange={(event) => setDecisionReason(event.target.value)}
              />
            </label>
          </CardContent>
        </Card>
      </div>
      <div className="flex items-center gap-2">
        <label htmlFor="governance-status" className="text-sm font-medium">
          History
        </label>
        <select
          id="governance-status"
          className="admin-select max-w-52"
          value={status}
          onChange={(event) => setStatus(event.target.value)}
        >
          <option value="">All requests</option>
          <option value="REQUESTED">Pending</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
        </select>
      </div>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data?.items.length ? (
          <div className="admin-table-wrap rounded-lg border border-border bg-card">
            <table className="admin-table min-w-[72rem]">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Requester</th>
                  <th>Action / target</th>
                  <th>Reason</th>
                  <th>State</th>
                  <th>Decision</th>
                </tr>
              </thead>
              <tbody>
                {resource.data.items.map((item) => (
                  <tr key={item.id}>
                    <td className="whitespace-nowrap text-xs">
                      <DateValue value={item.createdAt} />
                      <div className="admin-break mt-1 font-mono text-[11px] text-muted-foreground">
                        {item.id}
                      </div>
                    </td>
                    <td>
                      <div className="text-sm font-medium">{item.requester.displayName}</div>
                      <div className="admin-break font-mono text-xs text-muted-foreground">
                        {item.requester.id}
                      </div>
                    </td>
                    <td>
                      <Status value={item.actionType} />
                      <div className="admin-break mt-2 font-mono text-xs text-muted-foreground">
                        {item.target.type} · {item.target.id}
                      </div>
                    </td>
                    <td className="max-w-sm text-sm">
                      {item.reason}
                      <details className="mt-2 text-xs">
                        <summary className="cursor-pointer text-foreground-secondary">
                          Safe payload
                        </summary>
                        <pre className="mt-2 rounded bg-background p-2">
                          {JSON.stringify(item.payload, null, 2)}
                        </pre>
                      </details>
                    </td>
                    <td className="space-y-2">
                      <Status value={item.status} /> <Status value={item.executionStatus} />
                    </td>
                    <td>
                      {item.status === "REQUESTED" ? (
                        <div className="flex gap-2">
                          <Button
                            size="sm"
                            disabled={pending}
                            onClick={() => decide(item.id, "APPROVED")}
                          >
                            Approve
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            disabled={pending}
                            onClick={() => decide(item.id, "REJECTED")}
                          >
                            Reject
                          </Button>
                        </div>
                      ) : (
                        <div className="text-xs">
                          <div>{item.approver?.displayName ?? "Unknown approver"}</div>
                          <div className="mt-1 text-muted-foreground">
                            {item.decisionReason ?? "No decision reason"}
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-border bg-card p-6 text-sm text-muted-foreground">
            No governance requests match this view.
          </p>
        )}
      </ResourcePanel>
    </>
  );
}
