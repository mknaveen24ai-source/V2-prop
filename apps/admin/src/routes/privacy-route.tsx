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
  ERASURE_STATUSES,
  erasureList,
  exportList,
  executeErasure,
  fileErasure,
  reauthenticatePrivacy,
  reviewErasure,
  type ErasureRequest,
  type ErasureStatus,
} from "../lib/privacy-api";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ReviewForm({
  pending,
  onReview,
}: {
  pending: boolean;
  onReview: (decision: "APPROVE" | "REJECT", reason: string) => Promise<void>;
}) {
  const [decision, setDecision] = useState<"APPROVE" | "REJECT">("APPROVE");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    void onReview(decision, formText(new FormData(event.currentTarget), "reason").trim());
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      <label className="block space-y-1 text-sm">
        Decision
        <select
          className="admin-select"
          value={decision}
          onChange={(event) => setDecision(event.target.value as "APPROVE" | "REJECT")}
        >
          <option value="APPROVE">Approve: allow the erasure to be executed</option>
          <option value="REJECT">Reject: keep the account</option>
        </select>
      </label>
      <label className="block space-y-1 text-sm">
        Review reason
        <Textarea name="reason" required minLength={20} maxLength={4000} />
      </label>
      <p className="text-xs text-muted-foreground">
        At least 20 characters. The decision is final and audit-logged with your reason. You cannot
        review a request you filed yourself.
      </p>
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Working…" : decision === "APPROVE" ? "Approve erasure" : "Reject request"}
      </Button>
    </form>
  );
}

/** Why an erasure cannot be approved or run yet, in the admin's terms (D-54, D-55). */
function hasBlockers(request: ErasureRequest): boolean {
  return Object.values(request.blockers).some((value) => value > 0);
}

function Blockers({ request }: { request: ErasureRequest }) {
  const { blockers } = request;
  return (
    <Notice title="Cannot be approved or run yet" variant="destructive">
      <ul className="list-disc pl-5">
        {blockers.openPayouts > 0 && (
          <li>Open payouts: {blockers.openPayouts}. Finish or cancel them.</li>
        )}
        {blockers.openPositions + blockers.workingOrders > 0 && (
          <li>
            Open positions: {blockers.openPositions}. Working orders: {blockers.workingOrders}.
            Close them.
          </li>
        )}
        {blockers.openRiskFlags > 0 && (
          <li>
            Open risk flags naming this trader: {blockers.openRiskFlags}. Clear or confirm them
            first (Risk flags page).
          </li>
        )}
        {blockers.unpaidProfitAccounts > 0 && (
          <li>
            Funded accounts holding unpaid profit: {blockers.unpaidProfitAccounts}. The trader must
            take the payout or the account must be closed.
          </li>
        )}
        {blockers.unverifiedAccounts > 0 && (
          <li>
            Funded accounts whose profit could not be checked: {blockers.unverifiedAccounts}.
            Resolve them before retrying.
          </li>
        )}
      </ul>
    </Notice>
  );
}

function ExecuteForm({
  request,
  pending,
  onExecute,
}: {
  request: ErasureRequest;
  pending: boolean;
  onExecute: (password: string, totpCode: string) => Promise<void>;
}) {
  const blocked = hasBlockers(request);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || blocked) return;
    const values = new FormData(event.currentTarget);
    if (formText(values, "confirm") !== "yes") return;
    void onExecute(formText(values, "password"), formText(values, "totpCode"));
  }
  return (
    <form className="space-y-3" onSubmit={submit}>
      {blocked && <Blockers request={request} />}
      {(request.warnings.activeFundedAccounts > 0 ||
        request.warnings.activeTradingAccounts > 0) && (
        <Notice title="Accounts still open">
          Funded accounts: {request.warnings.activeFundedAccounts}. Trading accounts:{" "}
          {request.warnings.activeTradingAccounts}. Erasing closes the account for good, whatever is
          still on it.
        </Notice>
      )}
      <p className="text-sm">
        This anonymises the person (name, e-mail, sign-in, support text, network data) and keeps the
        ledger, trades, payouts and KYC records for their retention periods. It cannot be undone.
      </p>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="confirm" value="yes" required className="mt-1" />I have checked
        the account and want to run this erasure.
      </label>
      <label className="block space-y-1 text-sm">
        Your password
        <Input name="password" type="password" required autoComplete="current-password" />
      </label>
      <label className="block space-y-1 text-sm">
        Authenticator code
        <Input name="totpCode" inputMode="numeric" required autoComplete="one-time-code" />
      </label>
      <Button type="submit" className="w-full" disabled={pending || blocked}>
        {pending ? "Working…" : "Execute erasure"}
      </Button>
    </form>
  );
}

function RequestDetail({
  request,
  onChanged,
}: {
  request: ErasureRequest;
  onChanged: (message: string) => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(work: () => Promise<string>) {
    setPending(true);
    setError(null);
    try {
      onChanged(await work());
    } catch (failure) {
      setError(`Not recorded: ${errorMessage(failure)}`);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-border p-4 text-sm">
        <dt className="text-muted-foreground">Trader</dt>
        <dd className="text-right font-mono">#{request.displayNumber}</dd>
        <dt className="text-muted-foreground">Account</dt>
        <dd className="text-right">{request.userStatus}</dd>
        <dt className="text-muted-foreground">Asked by</dt>
        <dd className="text-right">
          {request.requestedBy === "TRADER" ? "The trader" : "An admin"}
        </dd>
        <dt className="text-muted-foreground">Requested</dt>
        <dd className="text-right">
          <DateValue value={request.requestedAt} />
        </dd>
      </dl>
      {request.requestNote !== null && (
        <p className="admin-break rounded-md border border-border p-3 text-sm">
          {request.requestNote}
        </p>
      )}
      {error !== null && (
        <Notice title="Action failed" variant="destructive">
          {error}
        </Notice>
      )}
      {request.status === "REQUESTED" && hasBlockers(request) && <Blockers request={request} />}
      {request.status === "REQUESTED" && (
        <ReviewForm
          key={request.id}
          pending={pending}
          onReview={(decision, reason) =>
            run(async () => {
              await reviewErasure(request.id, { decision, reason });
              return decision === "APPROVE"
                ? "Approved. An admin can now execute the erasure."
                : "Request rejected.";
            })
          }
        />
      )}
      {request.status === "APPROVED" && (
        <>
          <div className="space-y-1 rounded-md border border-border p-4 text-sm">
            <p className="font-medium">Approved by admin {request.reviewedByAdminId}</p>
            <p className="admin-break">{request.reviewReason}</p>
          </div>
          <ExecuteForm
            key={request.id}
            request={request}
            pending={pending}
            onExecute={(password, totpCode) =>
              run(async () => {
                const proof = await reauthenticatePrivacy(password, totpCode);
                await executeErasure(request.id, proof);
                return "Erasure executed. The records listed below were anonymised.";
              })
            }
          />
        </>
      )}
      {request.status === "REJECTED" && (
        <div className="space-y-1 rounded-md border border-border p-4 text-sm">
          <p className="font-medium">Rejected by admin {request.reviewedByAdminId}</p>
          <p className="admin-break">{request.reviewReason}</p>
        </div>
      )}
      {request.status === "COMPLETED" && (
        <div className="space-y-3 text-sm">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-border p-4">
            <dt className="text-muted-foreground">Completed</dt>
            <dd className="text-right">
              <DateValue value={request.completedAt} />
            </dd>
            <dt className="text-muted-foreground">Financial records kept until</dt>
            <dd className="text-right font-mono">{request.financialRetentionUntil}</dd>
            <dt className="text-muted-foreground">KYC documents deleted after</dt>
            <dd className="text-right font-mono">{request.kycRetentionUntil}</dd>
            <dt className="text-muted-foreground">KYC files deleted</dt>
            <dd className="text-right">
              <DateValue value={request.kycFilesDeletedAt} />
            </dd>
          </dl>
          <div>
            <p className="font-medium">Records anonymised</p>
            <ul className="mt-1 grid grid-cols-2 gap-x-3 text-xs">
              {Object.entries(request.recordsAnonymised).map(([table, rows]) => (
                <li key={table} className="flex justify-between font-mono">
                  <span>{table}</span>
                  <span>{rows}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

function FileForm({ onFiled }: { onFiled: (message: string) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const userId = formText(values, "userId").trim();
    const note = formText(values, "note").trim();
    if (!UUID.test(userId)) {
      setError("Enter the trader's user id (a UUID).");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await fileErasure(note === "" ? { userId } : { userId, note });
      form.reset();
      onFiled("Erasure request filed. A different admin must approve it.");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }
  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <label className="block space-y-1 text-sm">
        Trader user id
        <Input name="userId" required />
      </label>
      <label className="block space-y-1 text-sm">
        Note (optional)
        <Textarea name="note" maxLength={2000} />
      </label>
      {error !== null && (
        <Notice title="Not filed" variant="destructive">
          {error}
        </Notice>
      )}
      <Button type="submit" variant="outline" disabled={pending}>
        {pending ? "Filing…" : "File request"}
      </Button>
    </form>
  );
}

function ExportsPanel() {
  const resource = useResource(exportList);
  return (
    <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
      {resource.data?.length === 0 ? (
        <p className="text-sm text-muted-foreground">No export requests yet.</p>
      ) : (
        <ul className="space-y-2">
          {resource.data?.map((row) => (
            <li key={row.id} className="rounded-md border border-border p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono">#{row.displayNumber}</span>
                <Status value={row.status} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Requested <DateValue value={row.requestedAt} /> · expires{" "}
                <DateValue value={row.expiresAt} /> · downloaded {row.downloadCount} time
                {row.downloadCount === 1 ? "" : "s"}
                {row.failureCode === null ? "" : ` · ${row.failureCode}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </ResourcePanel>
  );
}

/** L-02 / G-02: data-subject requests. Erasure needs a different admin to approve it. */
export function PrivacyRoute() {
  const [status, setStatus] = useState<ErasureStatus>("REQUESTED");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const load = useCallback((signal: AbortSignal) => erasureList(status, signal), [status]);
  const resource = useResource(load);
  const selected = resource.data?.find((request) => request.id === selectedId) ?? null;

  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Compliance</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Privacy requests</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Erasure requests from traders. An approved request anonymises the person and keeps the
          financial records for their retention period. Exports are built for the trader and are
          never visible to admins.
        </p>
      </div>
      {notice !== null && <Notice title="Privacy request">{notice}</Notice>}
      <label className="block space-y-1 text-sm">
        Status
        <select
          className="admin-select"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as ErasureStatus);
            setSelectedId(null);
          }}
        >
          {ERASURE_STATUSES.map((value) => (
            <option key={value} value={value}>
              {value.charAt(0) + value.slice(1).toLowerCase()}
            </option>
          ))}
        </select>
      </label>
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_28rem]">
        <Card>
          <CardHeader>
            <CardTitle>Erasure requests</CardTitle>
            <CardDescription>Newest first.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <ResourcePanel
              loading={resource.loading}
              error={resource.error}
              onRetry={resource.reload}
            >
              {resource.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">No requests with this status.</p>
              )}
              {resource.data?.map((request) => (
                <button
                  type="button"
                  key={request.id}
                  className={`w-full rounded-md border p-4 text-left hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${selectedId === request.id ? "border-ring bg-accent" : "border-border"}`}
                  onClick={() => {
                    setSelectedId(request.id);
                    setNotice(null);
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <strong>Trader #{request.displayNumber}</strong>
                    <Status value={request.status} />
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">
                    <DateValue value={request.requestedAt} /> ·{" "}
                    {request.requestedBy === "TRADER" ? "asked by the trader" : "filed by an admin"}
                  </p>
                </button>
              ))}
            </ResourcePanel>
          </CardContent>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle>Request</CardTitle>
              <CardDescription>Review, approve and execute.</CardDescription>
            </CardHeader>
            <CardContent>
              {selected === null ? (
                <p className="text-sm text-muted-foreground">Select a request.</p>
              ) : (
                <RequestDetail
                  request={selected}
                  onChanged={(message) => {
                    setNotice(message);
                    resource.reload();
                  }}
                />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>File a request</CardTitle>
              <CardDescription>For a request that arrived outside the platform.</CardDescription>
            </CardHeader>
            <CardContent>
              <FileForm
                onFiled={(message) => {
                  setNotice(message);
                  resource.reload();
                }}
              />
            </CardContent>
          </Card>
        </div>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Data exports</CardTitle>
          <CardDescription>
            Status only. Each file is encrypted, downloadable by the trader for 7 days, then
            deleted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ExportsPanel />
        </CardContent>
      </Card>
    </>
  );
}
