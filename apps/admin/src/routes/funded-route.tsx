import { useCallback, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { DateValue, Notice, ReasonDialog, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { activateFunded, fundedAccounts } from "../lib/operations-api";

export function FundedRoute() {
  const resource = useResource(useCallback(fundedAccounts, []));
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [activationId, setActivationId] = useState<string | null>(null);
  const activationButton = useRef<HTMLButtonElement | null>(null);
  async function activate(reason: string): Promise<boolean> {
    if (!activationId || pendingId) return false;
    setPendingId(activationId);
    setNotice(null);
    try {
      await activateFunded(activationId, reason);
      setNotice("Activation confirmed. Refreshing funded authority.");
      return true;
    } catch (error) {
      throw new Error(`Activation not confirmed: ${errorMessage(error)} Refresh before retrying.`, {
        cause: error,
      });
    } finally {
      resource.reload();
      setPendingId(null);
    }
  }
  const accounts = resource.data ?? [];
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Funded authority</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Universal Funded</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Account capacity, static equity floors, inactivity, and activation-pending review.
        </p>
      </div>
      {notice && <Notice title="Funded operation">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Card>
            <CardHeader>
              <CardTitle>{accounts.length}</CardTitle>
              <CardDescription>Total Universal accounts</CardDescription>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                {accounts.filter((account) => account.status === "ACTIVE").length}
              </CardTitle>
              <CardDescription>Active</CardDescription>
            </CardHeader>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>
                {
                  accounts.filter((account) => account.status === "FUNDED_ACTIVATION_PENDING")
                    .length
                }
              </CardTitle>
              <CardDescription>Awaiting capacity</CardDescription>
            </CardHeader>
          </Card>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>Funded account register</CardTitle>
            <CardDescription>
              Activation is server-gated by approved KYC and per-trader capacity.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Account / trader</th>
                    <th scope="col">Status</th>
                    <th scope="col">Size</th>
                    <th scope="col">Balance / equity</th>
                    <th scope="col">Static floor</th>
                    <th scope="col">Legacy inactivity deadline (history)</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {accounts.map((account) => (
                    <tr key={account.fundedAccountId}>
                      <td>
                        <strong>{account.publicAccountId}</strong>
                        <p className="admin-break font-mono text-xs">
                          <Link to={`/traders/${account.userId}`} className="hover:underline">
                            {account.userId}
                          </Link>
                        </p>
                      </td>
                      <td>
                        <Status value={account.status} />
                      </td>
                      <td className="font-mono text-xs">USD {account.originalFundedSize}</td>
                      <td className="font-mono text-xs">
                        {account.balance ?? "—"} / {account.equity ?? "—"}
                      </td>
                      <td className="font-mono text-xs">{account.staticFloor ?? "—"}</td>
                      <td className="whitespace-nowrap text-xs">
                        <DateValue value={account.inactivityDeadlineAt} />
                      </td>
                      <td>
                        {account.status === "FUNDED_ACTIVATION_PENDING" && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={pendingId !== null}
                            onClick={(event) => {
                              activationButton.current = event.currentTarget;
                              setActivationId(account.fundedAccountId);
                            }}
                          >
                            {pendingId === account.fundedAccountId ? "Activating…" : "Activate"}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {accounts.length === 0 && (
              <p className="text-sm text-muted-foreground">No Universal Funded accounts.</p>
            )}
          </CardContent>
        </Card>
      </ResourcePanel>
      <ReasonDialog
        open={activationId !== null}
        onOpenChange={(open) => {
          if (!open) setActivationId(null);
        }}
        title="Activate funded account"
        description="Activate this capacity-held funded account after server validation of KYC and capacity. Record the reason for activation."
        actionLabel="Confirm activation"
        onConfirm={activate}
        minReasonLength={3}
        maxReasonLength={500}
        returnFocusRef={activationButton}
      />
    </>
  );
}
