import type { TraderTradingAccount } from "@propfirm/contracts/trading";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@propfirm/ui/components/select";
import { formatCurrencyForDisplay } from "../../lib/decimal-display";

function purposeLabel(purpose: TraderTradingAccount["purpose"]): string {
  if (purpose === "CHALLENGE") return "Challenge";
  if (purpose === "FUNDED") return "Funded";
  return "Competition";
}

export function tradingAccountLabel(account: TraderTradingAccount): string {
  return `${purposeLabel(account.purpose)} · ${formatCurrencyForDisplay(account.accountSize, account.currency)}`;
}

interface TradingAccountSelectorProps {
  readonly accounts: readonly TraderTradingAccount[];
  readonly selectedAccountId: string;
  readonly onSelect: (publicAccountId: string) => void;
  readonly compact?: boolean;
}

export function TradingAccountSelector({
  accounts,
  selectedAccountId,
  onSelect,
  compact = false,
}: TradingAccountSelectorProps) {
  const selected = accounts.find((account) => account.publicAccountId === selectedAccountId);
  if (selected === undefined) return null;

  if (accounts.length === 1) {
    return (
      <div
        aria-label="Trading account"
        className="flex min-h-11 min-w-0 items-center gap-3 rounded-md border border-border bg-background-secondary px-3 py-2"
      >
        {compact ? null : (
          <span className="hidden text-caption font-medium text-muted-foreground md:inline">
            Trading account
          </span>
        )}
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{tradingAccountLabel(selected)}</span>
          <bdi className="block max-w-96 overflow-wrap-anywhere text-caption text-muted-foreground">
            {selected.publicAccountId}
          </bdi>
        </span>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 items-center gap-3">
      {compact ? null : (
        <span className="hidden text-caption font-medium text-muted-foreground md:inline">
          Trading account
        </span>
      )}
      <Select value={selectedAccountId} onValueChange={onSelect}>
        <SelectTrigger className="w-full min-w-52 max-w-80" aria-label="Trading account">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {accounts.map((account) => (
              <SelectItem key={account.publicAccountId} value={account.publicAccountId}>
                <span className="flex min-w-0 flex-col">
                  <span>{tradingAccountLabel(account)}</span>
                  <bdi className="max-w-64 truncate text-caption text-muted-foreground">
                    {account.publicAccountId}
                  </bdi>
                </span>
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
