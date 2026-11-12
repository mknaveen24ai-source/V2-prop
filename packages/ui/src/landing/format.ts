const DECIMAL_PATTERN = /^\d+(?:\.\d+)?$/u;

/**
 * Formats an exact decimal string (for example "14.99000000") as a USD amount without ever
 * converting through Number or parseFloat. The whole part is grouped with BigInt, the fraction
 * keeps at least two digits and drops only trailing zeros beyond the second, so no digit that
 * carries value is rounded away.
 */
export function formatWeeklyFee(fee: string): string {
  if (!DECIMAL_PATTERN.test(fee)) {
    throw new RangeError(`Expected an unsigned decimal string, received "${fee}"`);
  }
  const [whole = "0", fraction = ""] = fee.split(".");
  const grouped = BigInt(whole)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  const trimmed = fraction.replace(/0+$/u, "");
  return `$${grouped}.${trimmed.padEnd(2, "0")}`;
}

export interface SelectionTier {
  readonly accountSize: string;
}

export interface PlanSizeSelection {
  readonly planId: string;
  readonly accountSize: string;
}

/**
 * Resolves the selection after the plan changes: keep the current account size when the new
 * plan offers it, otherwise fall back to that plan's first tier. Returns null when the plan
 * has no tiers.
 */
export function resolveSelection(
  tiers: Readonly<Record<string, readonly SelectionTier[]>>,
  planId: string,
  preferredAccountSize: string | undefined,
): PlanSizeSelection | null {
  const planTiers = tiers[planId] ?? [];
  const match = planTiers.find((tier) => tier.accountSize === preferredAccountSize);
  const chosen = match ?? planTiers[0];
  return chosen ? { planId, accountSize: chosen.accountSize } : null;
}
