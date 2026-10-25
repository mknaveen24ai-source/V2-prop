import {
  ArrowLeftIcon,
  CornerUpLeftIcon,
  HeadphonesIcon,
  MessageSquareReplyIcon,
  RefreshCwIcon,
  SendIcon,
  UserRoundIcon,
} from "lucide-react";
import * as React from "react";
import { Link, useParams } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@propfirm/ui/components/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Field, FieldDescription, FieldError, FieldLabel } from "@propfirm/ui/components/field";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Spinner } from "@propfirm/ui/components/spinner";
import { Textarea } from "@propfirm/ui/components/textarea";
import { AccountArea } from "../components/account-area";
import { TicketStatusBadge, ticketCategoryLabel } from "../components/support-ticket-ui";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { ApiClientError } from "../lib/api-client";
import {
  getTraderTicket,
  reopenTraderTicket,
  replyToTraderTicket,
  type TraderTicketDetail,
} from "../lib/trader-settings-api";
import {
  Day42AppShell,
  formatDateTime,
  resourceErrorMessage,
  type RouteResource,
  useSessionAwareError,
  useTraderSession,
} from "./day42-route-utils";

function TicketSkeleton() {
  return (
    <AccountArea title="Support ticket" description="Loading the customer-visible conversation.">
      <div aria-label="Loading support ticket" aria-busy="true" className="flex flex-col gap-4">
        <Skeleton className="h-36 w-full rounded-lg" />
        <Skeleton className="h-64 w-full rounded-lg" />
        <Skeleton className="h-48 w-full rounded-lg" />
      </div>
    </AccountArea>
  );
}

function TicketError({
  error,
  onRetry,
}: {
  readonly error: ApiClientError;
  readonly onRetry: () => void;
}) {
  const missing = error.status === 404;
  const forbidden = error.status === 403;
  return (
    <AccountArea
      title={missing ? "Ticket not found" : forbidden ? "Ticket unavailable" : "Support ticket"}
      description="Prop Venturas did not substitute a ticket or conversation."
    >
      <Card>
        <CardHeader>
          <CardTitle>{missing ? "Ticket not found" : "Ticket unavailable"}</CardTitle>
          <CardDescription>
            {missing
              ? "The ticket may no longer exist, or it does not belong to this trader identity."
              : resourceErrorMessage(error, "support ticket")}
          </CardDescription>
        </CardHeader>
        <CardFooter className="flex-wrap">
          {missing || forbidden ? null : (
            <Button type="button" variant="outline" onClick={onRetry}>
              <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
              Retry
            </Button>
          )}
          <Button asChild variant="ghost">
            <Link to="/app/support">Back to tickets</Link>
          </Button>
        </CardFooter>
      </Card>
    </AccountArea>
  );
}

function ReopenTicketDialog({
  onConfirm,
}: {
  readonly onConfirm: (reason: string | undefined) => Promise<void>;
}) {
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function confirm(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    const normalizedReason = reason.trim();
    if (normalizedReason.length > 2_000) {
      setError("Reason must be 2,000 characters or fewer.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onConfirm(normalizedReason === "" ? undefined : normalizedReason);
      setOpen(false);
      setReason("");
    } catch (failure: unknown) {
      setError(failure instanceof Error ? failure.message : "The ticket was not reopened.");
    } finally {
      setPending(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (pending) return;
        setOpen(nextOpen);
        if (!nextOpen) {
          setError(null);
          setReason("");
        }
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button">
          <CornerUpLeftIcon data-icon="inline-start" aria-hidden="true" />
          Reopen ticket
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Reopen this ticket?</AlertDialogTitle>
          <AlertDialogDescription>
            The support service will move the resolved or closed ticket back to Open. A reason is
            optional.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Field data-invalid={error === null ? undefined : true}>
          <FieldLabel htmlFor="reopen-reason">Reason (optional)</FieldLabel>
          <Textarea
            id="reopen-reason"
            maxLength={2_000}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setError(null);
            }}
            aria-invalid={error === null ? undefined : true}
            aria-describedby="reopen-reason-description reopen-reason-error"
            disabled={pending}
          />
          <FieldDescription id="reopen-reason-description">
            Explain what still needs attention without including passwords or secrets.
          </FieldDescription>
          <FieldError id="reopen-reason-error">{error}</FieldError>
        </Field>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={pending} onClick={(event) => void confirm(event)}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Reopening…" : "Reopen ticket"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function TicketThread({ ticket }: { readonly ticket: TraderTicketDetail }) {
  if (ticket.messages.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageSquareReplyIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No customer-visible messages</EmptyTitle>
          <EmptyDescription>
            The ticket service returned no messages that are visible to the trader.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <ol
      className="support-thread flex flex-col gap-4"
      aria-label="Customer-visible ticket conversation"
    >
      {ticket.messages.map((message) => {
        const support = message.authorType === "SUPPORT";
        return (
          <li key={message.id} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-3">
            <span className="relative z-[1] flex size-9 items-center justify-center rounded-md border border-border-strong bg-background-secondary text-metallic">
              {support ? (
                <HeadphonesIcon aria-hidden="true" />
              ) : (
                <UserRoundIcon aria-hidden="true" />
              )}
            </span>
            <article className="min-w-0 rounded-md border border-border bg-background-secondary p-4">
              <header className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">{support ? "Prop Venturas Support" : "You"}</p>
                <time dateTime={message.createdAt} className="text-caption text-muted-foreground">
                  {formatDateTime(message.createdAt)}
                </time>
              </header>
              <p className="mt-3 whitespace-pre-wrap overflow-wrap-anywhere text-sm leading-6 text-foreground-secondary">
                {message.body}
              </p>
            </article>
          </li>
        );
      })}
    </ol>
  );
}

export function SupportTicketRoute() {
  useDocumentMeta(
    "Support ticket — Prop Venturas",
    "Review and reply to an authenticated Prop Venturas trader support ticket.",
  );

  const { ticketId } = useParams();
  const { retry: retrySession, session } = useTraderSession();
  const normalizeError = useSessionAwareError();
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [ticket, setTicket] = React.useState<RouteResource<TraderTicketDetail>>({
    status: "loading",
  });
  const [reply, setReply] = React.useState("");
  const [replyError, setReplyError] = React.useState<string | null>(null);
  const [replyPending, setReplyPending] = React.useState(false);
  const [announcement, setAnnouncement] = React.useState<string | null>(null);
  const replyAttempt = React.useRef<{ readonly fingerprint: string; readonly key: string } | null>(
    null,
  );

  React.useEffect(() => {
    let active = true;
    if (ticketId === undefined) {
      setTicket({
        status: "error",
        error: new ApiClientError({
          status: 404,
          code: "SUPPORT_TICKET_NOT_FOUND",
          message: "The requested resource was not found.",
          validation: undefined,
        }),
      });
      return () => {
        active = false;
      };
    }

    setTicket({ status: "loading" });
    void getTraderTicket(ticketId)
      .then((result) => {
        if (active) setTicket({ status: "ready", data: result });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeError(error);
        if (apiError !== null) setTicket({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [normalizeError, ticketId, version]);

  function idempotencyKey(message: string): string {
    if (replyAttempt.current?.fingerprint === message) return replyAttempt.current.key;
    const key = globalThis.crypto.randomUUID();
    replyAttempt.current = { fingerprint: message, key };
    return key;
  }

  async function sendReply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ticketId === undefined) return;
    const message = reply.trim();
    if (message.length === 0) {
      setReplyError("Enter a reply.");
      return;
    }
    if (message.length > 20_000) {
      setReplyError("Reply must be 20,000 characters or fewer.");
      return;
    }

    setReplyPending(true);
    setReplyError(null);
    setAnnouncement(null);
    try {
      await replyToTraderTicket(ticketId, message, idempotencyKey(message));
      replyAttempt.current = null;
      setReply("");
      setAnnouncement("Reply sent.");
      reload();
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      setReplyError(resourceErrorMessage(apiError, "reply"));
    } finally {
      setReplyPending(false);
    }
  }

  async function reopen(reason: string | undefined) {
    if (ticketId === undefined) return;
    try {
      await reopenTraderTicket(ticketId, reason);
      setAnnouncement("Ticket reopened.");
      reload();
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      throw new Error(resourceErrorMessage(apiError, "support ticket"), { cause: error });
    }
  }

  let content: React.ReactNode;
  if (ticket.status === "loading") {
    content = <TicketSkeleton />;
  } else if (ticket.status === "error") {
    content = <TicketError error={ticket.error} onRetry={reload} />;
  } else {
    const detail = ticket.data;
    const closed = detail.status === "RESOLVED" || detail.status === "CLOSED";
    content = (
      <AccountArea
        title={detail.subject}
        description={`Support ticket ${detail.publicTicketId}`}
        aside={
          <Button asChild variant="ghost">
            <Link to="/app/support">
              <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
              Back to tickets
            </Link>
          </Button>
        }
      >
        <div className="flex flex-col gap-5">
          <section
            aria-labelledby="ticket-summary-title"
            className="rounded-lg border border-border bg-background-secondary p-5"
          >
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 id="ticket-summary-title" className="font-mono text-sm font-semibold">
                    {detail.publicTicketId}
                  </h2>
                  <TicketStatusBadge status={detail.status} />
                  <Badge variant="outline">{ticketCategoryLabel(detail.category)}</Badge>
                </div>
                <p className="mt-3 overflow-wrap-anywhere text-base font-semibold">
                  {detail.subject}
                </p>
                <p className="mt-2 text-caption text-muted-foreground">
                  Created {formatDateTime(detail.createdAt)} · Updated{" "}
                  {formatDateTime(detail.updatedAt)}
                </p>
              </div>
              {closed ? <ReopenTicketDialog onConfirm={reopen} /> : null}
            </div>
          </section>

          {announcement === null ? null : (
            <Alert variant="success" role="status" aria-live="polite">
              <AlertTitle>{announcement}</AlertTitle>
              <AlertDescription>
                The ticket view is refreshing from the support service.
              </AlertDescription>
            </Alert>
          )}

          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Conversation</h2>
              </CardTitle>
              <CardDescription>
                Only customer-visible messages returned by the support API are shown.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <TicketThread ticket={detail} />
            </CardContent>
          </Card>

          {closed ? (
            <Alert>
              <CornerUpLeftIcon aria-hidden="true" />
              <AlertTitle>This ticket is {detail.status.toLowerCase()}</AlertTitle>
              <AlertDescription>
                Reopen the ticket before adding another reply. The current trader contract does not
                expose a close or cancel action.
              </AlertDescription>
            </Alert>
          ) : (
            <Card>
              <CardHeader>
                <CardTitle asChild>
                  <h2>Reply</h2>
                </CardTitle>
                <CardDescription>
                  Your message will be added as a trader-authored, customer-visible reply.
                </CardDescription>
              </CardHeader>
              <form onSubmit={(event) => void sendReply(event)} noValidate>
                <CardContent>
                  <Field data-invalid={replyError === null ? undefined : true}>
                    <FieldLabel htmlFor="ticket-reply">Message</FieldLabel>
                    <Textarea
                      id="ticket-reply"
                      name="message"
                      autoComplete="off"
                      maxLength={20_000}
                      value={reply}
                      onChange={(event) => {
                        setReply(event.target.value);
                        setReplyError(null);
                      }}
                      aria-invalid={replyError === null ? undefined : true}
                      aria-describedby="ticket-reply-description ticket-reply-error"
                      disabled={replyPending}
                    />
                    <FieldDescription id="ticket-reply-description">
                      Do not include passwords, access tokens, or session credentials.
                    </FieldDescription>
                    <FieldError id="ticket-reply-error">{replyError}</FieldError>
                  </Field>
                </CardContent>
                <CardFooter className="mt-6 border-t border-border pt-5">
                  <Button type="submit" disabled={replyPending}>
                    {replyPending ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <SendIcon data-icon="inline-start" aria-hidden="true" />
                    )}
                    {replyPending ? "Sending…" : "Send reply"}
                  </Button>
                </CardFooter>
              </form>
            </Card>
          )}
        </div>
      </AccountArea>
    );
  }

  return (
    <Day42AppShell
      sectionLabel="Trader support conversation"
      session={session}
      onRetrySession={retrySession}
    >
      {content}
    </Day42AppShell>
  );
}
