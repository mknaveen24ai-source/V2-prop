import { Badge } from "@propfirm/ui/components/badge";
import type { TraderTicketCategory, TraderTicketStatus } from "../lib/trader-settings-api";
import { titleCaseContractValue } from "../routes/day42-route-utils";

export function ticketCategoryLabel(category: TraderTicketCategory): string {
  return titleCaseContractValue(category);
}

export function ticketStatusLabel(status: TraderTicketStatus): string {
  return titleCaseContractValue(status);
}

export function TicketStatusBadge({ status }: { readonly status: TraderTicketStatus }) {
  const variant =
    status === "RESOLVED"
      ? "success"
      : status === "ESCALATED"
        ? "danger"
        : status === "WAITING_ON_CUSTOMER" || status === "WAITING_INTERNAL"
          ? "warning"
          : status === "NEW" || status === "OPEN"
            ? "info"
            : "secondary";

  return <Badge variant={variant}>{ticketStatusLabel(status)}</Badge>;
}
