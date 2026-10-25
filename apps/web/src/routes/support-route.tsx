import { HeadphonesIcon, MessageSquarePlusIcon, RefreshCwIcon } from "lucide-react";
import * as React from "react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { AccountArea } from "../components/account-area";
import { TicketStatusBadge, ticketCategoryLabel } from "../components/support-ticket-ui";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { listTraderTickets, type TraderTicketSummary } from "../lib/trader-settings-api";
import {
  Day42AppShell,
  formatDateTime,
  resourceErrorMessage,
  type RouteResource,
  useSessionAwareError,
  useTraderSession,
} from "./day42-route-utils";

function SupportSkeleton() {
  return (
    <AccountArea
      title="Support"
      description="Create and follow your Prop Venturas support tickets."
    >
      <div aria-label="Loading support tickets" aria-busy="true" className="flex flex-col gap-3">
        <Skeleton className="h-28 w-full rounded-lg" />
        <Skeleton className="h-28 w-full rounded-lg" />
        <Skeleton className="h-28 w-full rounded-lg" />
      </div>
    </AccountArea>
  );
}

function SupportError({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <AccountArea
      title="Support"
      description="Create and follow your Prop Venturas support tickets."
      aside={
        <Button asChild>
          <Link to="/app/support/new">
            <MessageSquarePlusIcon data-icon="inline-start" aria-hidden="true" />
            New ticket
          </Link>
        </Button>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle>Tickets unavailable</CardTitle>
          <CardDescription>No ticket data was substituted.</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Support history not loaded</AlertTitle>
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button type="button" variant="outline" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Retry
          </Button>
        </CardFooter>
      </Card>
    </AccountArea>
  );
}

function TicketList({ tickets }: { readonly tickets: readonly TraderTicketSummary[] }) {
  if (tickets.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <HeadphonesIcon aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No support tickets</EmptyTitle>
          <EmptyDescription>
            Start a ticket when you need help with a challenge, account, payment, or technical
            issue.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild>
            <Link to="/app/support/new">Create your first ticket</Link>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <ol className="divide-y divide-border" aria-label="Your support tickets">
      {tickets.map((ticket) => (
        <li key={ticket.id}>
          <Link
            to={`/app/support/${encodeURIComponent(ticket.id)}`}
            className="group grid min-h-24 gap-3 px-1 py-4 outline-none transition-[background-color,color] duration-150 focus-visible:rounded-md focus-visible:ring-2 focus-visible:ring-ring sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-3"
          >
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-2">
                <span className="overflow-wrap-anywhere font-mono text-caption font-semibold text-muted-foreground">
                  {ticket.publicTicketId}
                </span>
                <TicketStatusBadge status={ticket.status} />
              </span>
              <span className="mt-2 block overflow-wrap-anywhere text-sm font-semibold text-foreground group-hover:underline group-hover:underline-offset-4">
                {ticket.subject}
              </span>
              <span className="mt-1 block text-caption text-muted-foreground">
                {ticketCategoryLabel(ticket.category)} · Updated {formatDateTime(ticket.updatedAt)}
              </span>
            </span>
            <span className="text-sm font-semibold text-foreground-secondary">Open ticket</span>
          </Link>
        </li>
      ))}
    </ol>
  );
}

export function SupportRoute() {
  useDocumentMeta(
    "Support — Prop Venturas",
    "Create and review authenticated Prop Venturas trader support tickets.",
  );

  const { retry: retrySession, session } = useTraderSession();
  const normalizeError = useSessionAwareError();
  const [version, retryTickets] = React.useReducer((value: number) => value + 1, 0);
  const [tickets, setTickets] = React.useState<RouteResource<readonly TraderTicketSummary[]>>({
    status: "loading",
  });

  React.useEffect(() => {
    let active = true;
    setTickets({ status: "loading" });
    void listTraderTickets()
      .then((result) => {
        if (active) setTickets({ status: "ready", data: result });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeError(error);
        if (apiError !== null) setTickets({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [normalizeError, version]);

  let content: React.ReactNode;
  if (tickets.status === "loading") {
    content = <SupportSkeleton />;
  } else if (tickets.status === "error") {
    content = (
      <SupportError
        message={resourceErrorMessage(tickets.error, "support")}
        onRetry={retryTickets}
      />
    );
  } else {
    content = (
      <AccountArea
        title="Support"
        description="Create a ticket or continue a customer-visible conversation."
        aside={
          <Button asChild>
            <Link to="/app/support/new">
              <MessageSquarePlusIcon data-icon="inline-start" aria-hidden="true" />
              New ticket
            </Link>
          </Button>
        }
      >
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h2>Your tickets</h2>
            </CardTitle>
            <CardDescription>
              Only tickets owned by your authenticated trader identity appear here.
            </CardDescription>
            <CardAction>
              <Badge variant="outline" className="numeric">
                {tickets.data.length} returned
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent>
            <TicketList tickets={tickets.data} />
          </CardContent>
        </Card>
      </AccountArea>
    );
  }

  return (
    <Day42AppShell
      sectionLabel="Trader support tickets"
      session={session}
      onRetrySession={retrySession}
    >
      {content}
    </Day42AppShell>
  );
}
