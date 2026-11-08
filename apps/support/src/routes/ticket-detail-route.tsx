import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, RotateCw } from "lucide-react";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@propfirm/ui/components/alert-dialog";
import {
  lifecycle,
  sendMessage,
  ticketDetail,
  type LifecycleAction,
  type TicketDetail,
  type TicketMessage,
} from "../lib/support-api";
import { SupportApiError } from "../lib/api-client";
import { useResource } from "../hooks/use-resource";
import { DateValue, Notice, PageTitle, ResourcePanel, StatusBadge } from "../components/ui";
import { AccountLifecycleContext } from "../components/account-lifecycle-context";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type DialogAction = Exclude<LifecycleAction, "claim">;
type PendingLifecycle = {
  action: LifecycleAction;
  body: Record<string, unknown>;
};
type ReconciliationResult = {
  resolved: boolean;
  text: string;
};
const uncertainWarning =
  "The request outcome is uncertain. The ticket will be refreshed before another action. Do not retry until you review its current state.";
const label = (value: string) =>
  value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (first) => first.toUpperCase());
const actionDescription: Record<DialogAction, string> = {
  release: "Return this ticket to the unassigned queue.",
  transfer: "Enter an existing support agent UUID. There is no agent directory in this workspace.",
  escalate: "Escalate this ticket to Super Admin with a reason and summary.",
  resolve: "Mark this ticket as resolved. This does not close it.",
  reopen: "Reopen this ticket as open.",
};

function reconciliationResult(
  pending: PendingLifecycle,
  current: TicketDetail,
): ReconciliationResult {
  const { action, body } = pending;
  if (action === "claim") {
    return current.assignedAgentId === null
      ? { resolved: true, text: "Ticket refreshed. It is currently unassigned." }
      : {
          resolved: true,
          text: "Ticket refreshed. It is now assigned, but this session cannot confirm which agent completed the claim.",
        };
  }
  const matches =
    action === "release"
      ? current.assignedAgentId === null
      : action === "transfer"
        ? current.assignedAgentId === body["toAgentId"]
        : action === "escalate"
          ? current.status === "ESCALATED"
          : action === "resolve"
            ? current.status === "RESOLVED"
            : current.status === "OPEN";
  if (!matches) {
    return {
      resolved: false,
      text: "Ticket refreshed, but its current state does not match the requested outcome. Lifecycle actions remain disabled.",
    };
  }
  return {
    resolved: true,
    text:
      action === "release"
        ? "Ticket refreshed. It is currently unassigned."
        : action === "transfer"
          ? "Ticket refreshed. It is currently assigned to the requested agent."
          : `Ticket refreshed. Its current status is ${label(current.status)}.`,
  };
}

export function TicketDetailRoute() {
  const { id = "" } = useParams();
  const load = useCallback((signal: AbortSignal) => ticketDetail(id, signal), [id]);
  const resource = useResource(load);
  const lastTicket = useRef<{ id: string; data: TicketDetail } | null>(null);
  if (resource.data !== null) lastTicket.current = { id, data: resource.data };
  const ticket = resource.data ?? (lastTicket.current?.id === id ? lastTicket.current.data : null);
  function reconcileTicket(current: TicketDetail) {
    lastTicket.current = { id, data: current };
    resource.reload();
  }
  const [dialog, setDialog] = useState<DialogAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ title: string; text: string; danger: boolean } | null>(
    null,
  );
  const [uncertain, setUncertain] = useState<PendingLifecycle | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const dialogTrigger = useRef<HTMLElement | null>(null);
  const lifecycleBlocked = busy || uncertain !== null || reconciling;
  function openDialog(action: DialogAction) {
    dialogTrigger.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog(action);
  }

  async function reconcileLifecycle(pending: PendingLifecycle) {
    if (reconciling) return;
    setReconciling(true);
    setNotice(null);
    try {
      const current = await ticketDetail(id);
      const result = reconciliationResult(pending, current);
      lastTicket.current = { id, data: current };
      resource.reload();
      setNotice({ title: "Ticket refreshed", text: result.text, danger: false });
      if (result.resolved) setUncertain(null);
    } catch (failure) {
      setNotice({
        title: "Could not reconcile ticket",
        text: failure instanceof Error ? failure.message : "The ticket could not be refreshed.",
        danger: true,
      });
    } finally {
      setReconciling(false);
    }
  }

  async function act(action: LifecycleAction, body: Record<string, unknown>) {
    if (lifecycleBlocked) return false;
    setBusy(true);
    setNotice(null);
    try {
      await lifecycle(id, action, body);
      resource.reload();
      setNotice({
        title: `${label(action)} complete`,
        text: "The ticket has been refreshed.",
        danger: false,
      });
      return true;
    } catch (failure) {
      if (failure instanceof SupportApiError && failure.status === 0) {
        const pending = { action, body: { ...body } };
        setUncertain(pending);
        await reconcileLifecycle(pending);
      } else {
        if (failure instanceof SupportApiError && failure.status === 409) resource.reload();
        setNotice({
          title:
            failure instanceof SupportApiError && failure.status === 403
              ? "Permission denied"
              : "Action failed",
          text: failure instanceof Error ? failure.message : "The action could not be completed.",
          danger: true,
        });
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  const terminal = ticket?.status === "RESOLVED" || ticket?.status === "CLOSED";
  return (
    <>
      <Link
        to="/tickets"
        className="inline-flex min-h-11 items-center gap-2 text-sm text-foreground-secondary hover:text-foreground"
      >
        <ArrowLeft size={16} aria-hidden="true" /> Back to tickets
      </Link>
      <ResourcePanel
        loading={ticket === null && resource.loading}
        error={ticket === null ? resource.error : null}
        onRetry={resource.reload}
      >
        {ticket && (
          <>
            {resource.loading && (
              <p role="status" className="text-sm text-foreground-secondary">
                Refreshing ticket…
              </p>
            )}
            {resource.error && (
              <div className="space-y-3">
                <Notice title="Could not refresh ticket" variant="destructive">
                  {resource.error}
                </Notice>
                <Button variant="outline" onClick={resource.reload}>
                  Retry refresh
                </Button>
              </div>
            )}
            <PageTitle
              title={ticket.subject}
              description={ticket.publicTicketId}
              actions={
                <Button variant="outline" onClick={resource.reload}>
                  <RotateCw size={16} aria-hidden="true" /> Refresh
                </Button>
              }
            />
            {notice && (
              <Notice title={notice.title} variant={notice.danger ? "destructive" : "success"}>
                {notice.text}
              </Notice>
            )}
            {uncertain && (
              <Notice title="Outcome uncertain" variant="destructive">
                {uncertainWarning}
              </Notice>
            )}
            <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
              <div className="min-w-0 space-y-6">
                <section
                  className="rounded-xl border border-border bg-card p-4 sm:p-5"
                  aria-labelledby="ticket-summary"
                >
                  <h2 id="ticket-summary" className="text-lg font-semibold">
                    Ticket details
                  </h2>
                  <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    <Fact label="Status">
                      <StatusBadge value={ticket.status} />
                    </Fact>
                    <Fact label="Priority">
                      <StatusBadge value={ticket.priority} />
                    </Fact>
                    <Fact label="Category">{label(ticket.category)}</Fact>
                    <Fact label="Assigned agent">
                      <span className="support-break">
                        {ticket.assignedAgentId ?? "Unassigned"}
                      </span>
                    </Fact>
                    <Fact label="Created">
                      <DateValue value={ticket.createdAt} />
                    </Fact>
                    <Fact label="Updated">
                      <DateValue value={ticket.updatedAt} />
                    </Fact>
                  </dl>
                </section>
                <section
                  className="rounded-xl border border-border bg-card p-4 sm:p-5"
                  aria-labelledby="conversation-title"
                >
                  <h2 id="conversation-title" className="text-lg font-semibold">
                    Conversation
                  </h2>
                  {ticket.messages.length === 0 ? (
                    <p className="mt-4 text-sm text-foreground-secondary">No messages yet.</p>
                  ) : (
                    <ol className="mt-4 space-y-3">
                      {[...ticket.messages]
                        .sort(
                          (a, b) =>
                            a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
                        )
                        .map((message) => (
                          <li
                            key={message.id}
                            className={`rounded-lg border p-4 ${message.visibility === "INTERNAL_NOTE" ? "border-warning/40 bg-warning/10" : "border-border bg-background-secondary"}`}
                          >
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <strong>
                                {message.visibility === "INTERNAL_NOTE"
                                  ? "Internal note · staff only"
                                  : "Customer-visible message"}
                              </strong>
                              <span className="text-foreground-secondary">
                                {label(message.authorType)}
                              </span>
                              <DateValue value={message.createdAt} />
                            </div>
                            <p className="support-break mt-3 whitespace-pre-wrap text-sm leading-relaxed">
                              {message.body}
                            </p>
                          </li>
                        ))}
                    </ol>
                  )}
                </section>
                <div className="grid gap-4 lg:grid-cols-2">
                  <MessageComposer
                    id={id}
                    internal={false}
                    messages={ticket.messages}
                    onRefresh={resource.reload}
                    onReconciled={reconcileTicket}
                  />
                  <MessageComposer
                    id={id}
                    internal
                    messages={ticket.messages}
                    onRefresh={resource.reload}
                    onReconciled={reconcileTicket}
                  />
                </div>
                <History ticket={ticket} />
              </div>
              <aside className="min-w-0 space-y-6">
                <section
                  className="rounded-xl border border-border bg-card p-4 sm:p-5"
                  aria-labelledby="actions-title"
                >
                  <h2 id="actions-title" className="text-lg font-semibold">
                    Actions
                  </h2>
                  <p className="mt-1 text-xs text-foreground-secondary">
                    Availability is checked by the server.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    {ticket.assignedAgentId === null && !terminal && (
                      <Button disabled={lifecycleBlocked} onClick={() => void act("claim", {})}>
                        Claim
                      </Button>
                    )}
                    {ticket.assignedAgentId !== null && !terminal && (
                      <Button
                        variant="outline"
                        disabled={lifecycleBlocked}
                        onClick={() => openDialog("release")}
                      >
                        Release
                      </Button>
                    )}
                    {!terminal && (
                      <Button
                        variant="outline"
                        disabled={lifecycleBlocked}
                        onClick={() => openDialog("transfer")}
                      >
                        Transfer
                      </Button>
                    )}
                    {!terminal && ticket.status !== "ESCALATED" && (
                      <Button
                        variant="outline"
                        disabled={lifecycleBlocked}
                        onClick={() => openDialog("escalate")}
                      >
                        Escalate
                      </Button>
                    )}
                    {!terminal && (
                      <Button
                        variant="outline"
                        disabled={lifecycleBlocked}
                        onClick={() => openDialog("resolve")}
                      >
                        Resolve
                      </Button>
                    )}
                    {terminal && (
                      <Button
                        variant="outline"
                        disabled={lifecycleBlocked}
                        onClick={() => openDialog("reopen")}
                      >
                        Reopen
                      </Button>
                    )}
                  </div>
                  {uncertain && (
                    <Button
                      variant="outline"
                      className="mt-4"
                      disabled={reconciling}
                      onClick={() => void reconcileLifecycle(uncertain)}
                    >
                      Review refreshed ticket
                    </Button>
                  )}
                </section>
                <section
                  className="rounded-xl border border-border bg-card p-4 sm:p-5"
                  aria-labelledby="customer-title"
                >
                  <h2 id="customer-title" className="text-lg font-semibold">
                    Customer context
                  </h2>
                  {ticket.customer === null ? (
                    <p className="mt-3 text-sm text-foreground-secondary">
                      Customer context unavailable for this support session.
                    </p>
                  ) : (
                    <div className="mt-4 space-y-3 text-sm">
                      <dl className="space-y-3">
                        <Fact label="Customer">
                          {[ticket.customer.firstName, ticket.customer.lastName]
                            .filter(Boolean)
                            .join(" ") || ticket.customer.displayNumber}
                        </Fact>
                        <Fact label="Email">
                          <span className="support-break">{ticket.customer.email}</span>
                        </Fact>
                        <Fact label="Status">{ticket.customer.status}</Fact>
                      </dl>
                      <Link
                        to={`/tickets?userId=${encodeURIComponent(ticket.customer.id)}`}
                        className="inline-flex min-h-11 items-center text-sm font-medium underline"
                      >
                        View this customer’s tickets
                      </Link>
                    </div>
                  )}
                </section>
                <AccountLifecycleContext
                  key={id}
                  ticketId={id}
                  initial={ticket.accountLifecycles ?? null}
                  contextAvailable={ticket.customer !== null}
                />
              </aside>
            </div>
            <ActionDialog
              action={dialog}
              onOpenChange={setDialog}
              onConfirm={act}
              busy={busy}
              blocked={lifecycleBlocked}
              returnFocusRef={dialogTrigger}
            />
          </>
        )}
      </ResourcePanel>
    </>
  );
}

function Fact({ label: title, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{title}</dt>
      <dd className="support-break mt-1 text-sm font-medium">{children}</dd>
    </div>
  );
}

function committedMessage(
  messages: TicketMessage[],
  attempt: { body: string; key: string },
  visibility: string,
) {
  return messages.some(
    (message) =>
      message.clientMessageId === attempt.key &&
      message.visibility === visibility &&
      message.authorType === "SUPPORT" &&
      message.body === attempt.body.trim(),
  );
}

function MessageComposer({
  id,
  internal,
  messages,
  onRefresh,
  onReconciled,
}: {
  id: string;
  internal: boolean;
  messages: TicketMessage[];
  onRefresh: () => void;
  onReconciled: (current: TicketDetail) => void;
}) {
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingAttempt, setPendingAttempt] = useState<{ body: string; key: string } | null>(null);
  const key = useRef({ body: "", value: crypto.randomUUID() });
  const visibility = internal ? "INTERNAL_NOTE" : "CUSTOMER_VISIBLE";
  const fieldId = internal ? "note" : "reply";
  function clearDraft() {
    setDraft("");
    key.current = { body: "", value: crypto.randomUUID() };
    setError(null);
    setPendingAttempt(null);
  }
  useEffect(() => {
    if (pendingAttempt && committedMessage(messages, pendingAttempt, visibility)) {
      if (key.current.value === pendingAttempt.key && draft === pendingAttempt.body) clearDraft();
      else {
        setPendingAttempt(null);
        setError(null);
      }
    }
  }, [messages, pendingAttempt, draft, visibility]);
  function change(value: string) {
    setDraft(value);
    setError(null);
    if (value !== key.current.body) key.current = { body: value, value: crypto.randomUUID() };
  }
  async function submit() {
    const message = draft.trim();
    if (!message || message.length > 20_000) {
      setError("Enter 1 to 20,000 characters.");
      return;
    }
    if (busy) return;
    const attemptedKey = key.current.value;
    const attemptedBody = draft;
    setBusy(true);
    setError(null);
    try {
      await sendMessage(id, message, internal, attemptedKey);
      clearDraft();
      onRefresh();
    } catch (failure) {
      if (failure instanceof SupportApiError && failure.status === 0) {
        setPendingAttempt({ body: attemptedBody, key: attemptedKey });
        try {
          const current = await ticketDetail(id);
          onReconciled(current);
          if (
            committedMessage(
              current.messages,
              { body: attemptedBody, key: attemptedKey },
              visibility,
            )
          )
            clearDraft();
        } catch {
          onRefresh();
        }
      } else setError(failure instanceof Error ? failure.message : "Message could not be sent.");
    } finally {
      setBusy(false);
    }
  }
  const name = internal ? "Internal note" : "Customer reply";
  return (
    <section
      className={`min-w-0 rounded-xl border p-4 sm:p-5 ${internal ? "border-warning/40 bg-warning/10" : "border-border bg-card"}`}
      aria-label={name}
    >
      <h2 className="text-base font-semibold">{name}</h2>
      <p className="mt-1 text-xs text-foreground-secondary">
        {internal
          ? "Visible to support staff only."
          : "Visible to the customer. The server checks ticket ownership."}
      </p>
      <label className="mt-4 block text-sm font-medium" htmlFor={fieldId}>
        Message
      </label>
      <Textarea
        id={fieldId}
        className="mt-2 min-h-32"
        value={draft}
        maxLength={20000}
        disabled={busy}
        onChange={(event) => change(event.target.value)}
        aria-invalid={!!error}
        aria-describedby={
          [error ? `${fieldId}-error` : null, pendingAttempt ? `${fieldId}-uncertain` : null]
            .filter(Boolean)
            .join(" ") || undefined
        }
      />
      {error && (
        <p role="alert" id={`${fieldId}-error`} className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
      {pendingAttempt && (
        <p role="alert" id={`${fieldId}-uncertain`} className="mt-2 text-sm text-warning-text">
          Outcome uncertain. A ticket refresh was requested; review its result before another
          attempt. An unchanged draft reuses its idempotency key; an edited draft uses a new key.
        </p>
      )}
      <Button
        className="mt-4 min-h-11"
        disabled={busy || !draft.trim()}
        onClick={() => void submit()}
      >
        {busy ? "Sending…" : internal ? "Save internal note" : "Send reply"}
      </Button>
    </section>
  );
}

function History({ ticket }: { ticket: TicketDetail }) {
  const events = [
    ...ticket.assignments.map((item) => ({
      id: `a-${item.id}`,
      at: item.createdAt,
      title: `Assignment: ${label(item.action)}`,
      detail: `From ${item.fromAgentId ?? "unassigned"} to ${item.toAgentId ?? "unassigned"}`,
      actor: item.actorAgentId
        ? `Agent ${item.actorAgentId}`
        : item.actorAdminId
          ? `Admin ${item.actorAdminId}`
          : null,
      reason: item.reason,
    })),
    ...ticket.statusEvents.map((item) => ({
      id: `s-${item.id}`,
      at: item.createdAt,
      title: `Status: ${item.fromStatus ? `${label(item.fromStatus)} → ` : ""}${label(item.toStatus)}`,
      detail: null,
      actor: item.actorId ? `${label(item.actorType)} ${item.actorId}` : label(item.actorType),
      reason: item.reason,
    })),
    ...ticket.escalations.map((item) => ({
      id: `e-${item.id}`,
      at: item.createdAt,
      title: `Escalation: ${label(item.status)}`,
      detail: `To ${label(item.targetType)} · ${item.summary}`,
      actor: `Agent ${item.createdByAgentId}`,
      reason: item.reason,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  return (
    <section
      className="rounded-xl border border-border bg-card p-4 sm:p-5"
      aria-labelledby="history-title"
    >
      <h2 id="history-title" className="text-lg font-semibold">
        History
      </h2>
      {events.length === 0 ? (
        <p className="mt-4 text-sm text-foreground-secondary">No history yet.</p>
      ) : (
        <ol className="mt-4 space-y-0 border-l border-border">
          {events.map((event) => (
            <li
              key={event.id}
              className="relative ml-4 border-b border-border py-4 last:border-0 before:absolute before:-left-[1.33rem] before:top-5 before:h-2 before:w-2 before:rounded-full before:bg-brand"
            >
              <p className="font-medium">{event.title}</p>
              {event.detail && <p className="support-break mt-1 text-sm">{event.detail}</p>}
              {event.reason && (
                <p className="support-break mt-1 text-sm text-foreground-secondary">
                  Reason: {event.reason}
                </p>
              )}
              <p className="support-break mt-2 text-xs text-muted-foreground">
                {event.actor && <>{event.actor} · </>}
                <DateValue value={event.at} />
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function ActionDialog({
  action,
  onOpenChange,
  onConfirm,
  busy,
  blocked,
  returnFocusRef,
}: {
  action: DialogAction | null;
  onOpenChange: (action: DialogAction | null) => void;
  onConfirm: (action: LifecycleAction, body: Record<string, unknown>) => Promise<boolean>;
  busy: boolean;
  blocked: boolean;
  returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [reason, setReason] = useState("");
  const [summary, setSummary] = useState("");
  const [target, setTarget] = useState("");
  const [transferAction, setTransferAction] = useState<"TRANSFER" | "REASSIGN" | "OVERRIDE">(
    "TRANSFER",
  );
  const [error, setError] = useState<string | null>(null);
  function close() {
    onOpenChange(null);
    setReason("");
    setSummary("");
    setTarget("");
    setTransferAction("TRANSFER");
    setError(null);
  }
  async function submit() {
    if (!action || blocked) return;
    const trimmedReason = reason.trim();
    const trimmedSummary = summary.trim();
    const body: Record<string, unknown> = {};
    if (reason && (trimmedReason.length < 1 || trimmedReason.length > 2000)) {
      setError("Reason must be 1 to 2,000 characters.");
      return;
    }
    if (action === "transfer") {
      if (!uuid.test(target.trim())) {
        setError("Enter a valid target agent UUID.");
        return;
      }
      if (transferAction === "OVERRIDE" && !trimmedReason) {
        setError("Override requires a reason.");
        return;
      }
      body["toAgentId"] = target.trim();
      body["action"] = transferAction;
    }
    if (action === "escalate") {
      if (!trimmedReason || !trimmedSummary || trimmedSummary.length > 10000) {
        setError("Enter a reason and a summary of up to 10,000 characters.");
        return;
      }
      body["summary"] = trimmedSummary;
    }
    if (trimmedReason) body["reason"] = trimmedReason;
    setError(null);
    if (await onConfirm(action, body)) close();
  }
  return (
    <AlertDialog
      open={action !== null}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <AlertDialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocusRef.current;
          if (target?.isConnected) target.focus();
          else document.querySelector<HTMLElement>("main button:not([disabled])")?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{action ? label(action) : "Ticket action"}</AlertDialogTitle>
          <AlertDialogDescription>
            {action ? actionDescription[action] : "Confirm the ticket action."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {action === "transfer" && (
          <div className="space-y-4">
            <div>
              <label htmlFor="target-agent" className="text-sm font-medium">
                Target agent ID
              </label>
              <Input
                id="target-agent"
                className="mt-2"
                value={target}
                onChange={(event) => setTarget(event.target.value)}
                placeholder="UUID"
                aria-invalid={!!error}
                aria-describedby={error ? "action-error" : undefined}
                required
              />
            </div>
            <div>
              <label htmlFor="transfer-action" className="text-sm font-medium">
                Action
              </label>
              <select
                id="transfer-action"
                className="support-select mt-2"
                value={transferAction}
                onChange={(event) => setTransferAction(event.target.value as typeof transferAction)}
              >
                <option value="TRANSFER">Transfer</option>
                <option value="REASSIGN">Reassign</option>
                <option value="OVERRIDE">Override</option>
              </select>
              <p className="mt-1 text-xs text-foreground-secondary">
                Reassign and override are supervisor operations. The server checks permission.
              </p>
            </div>
          </div>
        )}
        {action && (
          <div>
            <label htmlFor="action-reason" className="text-sm font-medium">
              Reason
              {action === "escalate" || (action === "transfer" && transferAction === "OVERRIDE")
                ? " (required)"
                : " (optional)"}
            </label>
            <Textarea
              id="action-reason"
              className="mt-2"
              value={reason}
              maxLength={2000}
              onChange={(event) => setReason(event.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? "action-error" : undefined}
            />
          </div>
        )}
        {action === "escalate" && (
          <div>
            <label htmlFor="escalation-summary" className="text-sm font-medium">
              Summary
            </label>
            <Textarea
              id="escalation-summary"
              className="mt-2 min-h-24"
              value={summary}
              maxLength={10000}
              onChange={(event) => setSummary(event.target.value)}
              aria-invalid={!!error}
              aria-describedby={error ? "action-error" : undefined}
            />
          </div>
        )}
        {error && (
          <p id="action-error" role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <Button disabled={blocked} onClick={() => void submit()}>
            {busy ? "Working…" : action ? label(action) : "Confirm"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
