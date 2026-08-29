/**
 * @apps/admin - Command Center Architecture Skeleton
 * Global search, realtime monitoring, filters, saved filters, and quick actions contracts.
 */

export interface CommandCenterSearchFilter {
  readonly query?: string;
  readonly entityTypes?: readonly (
    "USER" | "ACCOUNT" | "TRADE" | "RISK_ALERT" | "TICKET"
  )[];
  readonly status?: string;
  readonly dateRange?: { readonly from: string; readonly to: string };
}

export interface CommandCenterSavedFilter {
  readonly id: string;
  readonly name: string;
  readonly filter: CommandCenterSearchFilter;
}

export interface CommandCenterQuickAction {
  readonly actionId: string;
  readonly label: string;
  readonly targetEntityType: string;
  readonly requiresConfirmation: boolean;
}
