import type {
  AccountSizeSelection,
  SelectorPlan,
  SelectorRule,
  SelectorTier,
} from "@propfirm/ui/landing";
import { formatPercentDecimal } from "../../lib/decimal-display";
import type { ChallengeProduct } from "../../lib/public-api";

/**
 * Pure mapping from the live challenge catalog (`listChallengeProducts`) to the shared
 * AccountSizeSelector props. Money and percentages stay exact decimal strings: nothing here
 * passes through Number, parseFloat or Intl.
 */

export interface ChallengeSelectorModel {
  readonly plans: readonly SelectorPlan[];
  readonly tiers: Readonly<Record<string, readonly SelectorTier[]>>;
  readonly rules: readonly SelectorRule[];
  /** Live product behind each `${planId}:${accountSize}` selection. */
  readonly products: ReadonlyMap<string, ChallengeProduct>;
  /** True when at least one catalog product was left out because it cannot be bought now. */
  readonly hasUnavailable: boolean;
}

export function selectionKey(selection: AccountSizeSelection): string {
  return `${selection.planId}:${selection.accountSize}`;
}

/** A product is offered only while its inventory state lets a checkout start. */
export function isPurchasable(inventory: ChallengeProduct["inventory"]): boolean {
  if (inventory.mode === "CONFIGURATION_ERROR" || inventory.mode === "UNAVAILABLE") return false;
  if (inventory.soldOut) return false;
  if (inventory.mode === "UNLIMITED") return true;
  return inventory.availableQuantity !== null && inventory.availableQuantity > 0;
}

/** "10000.00000000" -> "10000". Null when the size is not a whole-number decimal string. */
function wholeAccountSize(value: string): string | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (match === null || (match[2] !== undefined && /[1-9]/.test(match[2]))) return null;
  return (match[1] ?? "0").replace(/^0+(?=\d)/, "");
}

function displaySize(whole: string): string {
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

function compareWhole(a: string, b: string): number {
  return a.length === b.length ? a.localeCompare(b) : a.length - b.length;
}

/** Exact string normalisation: "12.00" and "12.0" both become "12". Non-decimals pass through. */
function normalizeDecimal(value: string): string {
  const match = /^(\d+)(?:\.(\d*))?$/.exec(value);
  if (match === null) return value;
  const integer = (match[1] ?? "0").replace(/^0+(?=\d)/, "");
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  return fraction.length === 0 ? integer : `${integer}.${fraction}`;
}

function uniformValue(values: readonly string[]): string | null {
  const [first] = values;
  if (first === undefined) return null;
  const normalized = normalizeDecimal(first);
  return values.every((value) => normalizeDecimal(value) === normalized) ? first : null;
}

function phasesLabel(count: number): string {
  return count === 1 ? "One phase" : `${count} phases`;
}

function planTarget(products: readonly ChallengeProduct[]): string {
  const [first] = products;
  if (first === undefined) return "";
  const signature = (product: ChallengeProduct) =>
    product.phases.map((phase) => normalizeDecimal(phase.profitTargetPercent)).join("+");
  if (!products.every((product) => signature(product) === signature(first))) {
    return "Varies by size";
  }
  return first.phases.map((phase) => formatPercentDecimal(phase.profitTargetPercent)).join(" + ");
}

function sharedRules(products: readonly ChallengeProduct[]): readonly SelectorRule[] {
  const rules: SelectorRule[] = [];
  const daily = uniformValue(products.map((product) => product.dailyLossPercent));
  if (daily !== null) rules.push({ label: "Daily loss", value: formatPercentDecimal(daily) });
  const drawdown = uniformValue(products.map((product) => product.maxDrawdownPercent));
  if (drawdown !== null) {
    rules.push({ label: "Max drawdown", value: `${formatPercentDecimal(drawdown)} trailing` });
  }
  const consistency = uniformValue(products.map((product) => product.consistencyPercent ?? "none"));
  if (consistency !== null && consistency !== "none") {
    rules.push({ label: "Consistency", value: `≤ ${formatPercentDecimal(consistency)}` });
  }
  rules.push({ label: "Billing", value: "Weekly" });
  return rules;
}

export function buildSelectorModel(catalog: readonly ChallengeProduct[]): ChallengeSelectorModel {
  // The newest product version per (model, whole account size) wins over the full catalog first;
  // only then is purchasability applied, so a sold-out newest version never falls back to a
  // superseded one.
  const winners = new Map<string, { modelId: string; whole: string; product: ChallengeProduct }>();
  for (const product of catalog) {
    const whole = wholeAccountSize(product.accountSize);
    if (whole === null) continue;
    const key = `${product.modelId}\u0000${whole}`;
    const current = winners.get(key);
    if (current === undefined || product.productVersion > current.product.productVersion) {
      winners.set(key, { modelId: product.modelId, whole, product });
    }
  }

  const groups = new Map<string, { whole: string; product: ChallengeProduct }[]>();
  let hasUnavailable = false;
  for (const { modelId, whole, product } of winners.values()) {
    if (!isPurchasable(product.inventory)) {
      hasUnavailable = true;
      continue;
    }
    const group = groups.get(modelId) ?? [];
    group.push({ whole, product });
    groups.set(modelId, group);
  }

  const orderedGroups = [...groups.entries()].sort(
    ([, a], [, b]) => (a[0]?.product.modelNumber ?? 0) - (b[0]?.product.modelNumber ?? 0),
  );

  const plans: SelectorPlan[] = [];
  const tiers: Record<string, SelectorTier[]> = {};
  const products = new Map<string, ChallengeProduct>();
  const allOffered: ChallengeProduct[] = [];

  for (const [planId, group] of orderedGroups) {
    const entries = [...group].sort((a, b) => compareWhole(a.whole, b.whole));
    const [first] = entries;
    if (first === undefined) continue;

    const planProducts = entries.map((entry) => entry.product);
    allOffered.push(...planProducts);
    plans.push({
      id: planId,
      name: first.product.model === "ONE_STEP" ? "One-Step" : first.product.modelName,
      phases: phasesLabel(first.product.phases.length),
      target: planTarget(planProducts),
    });
    tiers[planId] = entries.map(({ whole, product }) => {
      products.set(selectionKey({ planId, accountSize: whole }), product);
      return { accountSize: whole, displaySize: displaySize(whole), weeklyFee: product.basePrice };
    });
  }

  return { plans, tiers, rules: sharedRules(allOffered), products, hasUnavailable };
}
