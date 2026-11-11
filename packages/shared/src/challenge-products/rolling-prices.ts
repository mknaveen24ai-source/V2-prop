/**
 * Founder-approved rolling evaluation unit prices (PV-ROLLING-MODEL-002 spec 9.1, design section 2).
 * Price per subscription week, USD, 8 decimal places. The Funded fee uses the origin plan's column (D5).
 * The legacy flat weekly product reader and its 3x unlock fee were deleted in Phase 10. Checkout product
 * validation uses these approved prices (`approvedUnitPrice`); the retired `PROP_VENTURAS_PRICES` (9 to 99)
 * has no runtime user left.
 */
import { decimalFromString } from "../decimal/index.js";

export const ROLLING_PLANS = ["ONE_STEP", "TWO_STEP"] as const;
export type RollingPlan = (typeof ROLLING_PLANS)[number];

export const ROLLING_ACCOUNT_SIZES = [
  "10000.00000000",
  "25000.00000000",
  "50000.00000000",
  "100000.00000000",
  "200000.00000000",
] as const;
export type RollingAccountSize = (typeof ROLLING_ACCOUNT_SIZES)[number];

export const APPROVED_EVALUATION_PRICES: Readonly<
  Record<RollingPlan, Readonly<Record<RollingAccountSize, string>>>
> = Object.freeze({
  ONE_STEP: Object.freeze({
    "10000.00000000": "14.99000000",
    "25000.00000000": "29.99000000",
    "50000.00000000": "49.99000000",
    "100000.00000000": "69.99000000",
    "200000.00000000": "119.99000000",
  }),
  TWO_STEP: Object.freeze({
    "10000.00000000": "11.99000000",
    "25000.00000000": "23.99000000",
    "50000.00000000": "39.99000000",
    "100000.00000000": "55.99000000",
    "200000.00000000": "95.99000000",
  }),
});

export class RollingPriceError extends Error {
  readonly code: "ROLLING_PRICE_NOT_APPROVED" | "PRICE_CATALOG_CONTRADICTION";
  constructor(code: RollingPriceError["code"], detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "RollingPriceError";
    this.code = code;
  }
}

function canonicalPlan(plan: string): RollingPlan {
  if (plan !== "ONE_STEP" && plan !== "TWO_STEP")
    throw new RollingPriceError("ROLLING_PRICE_NOT_APPROVED", "unknown plan");
  return plan;
}

function canonicalSize(size: string): RollingAccountSize {
  let normalized: string;
  try {
    const parsed = decimalFromString(size);
    normalized = parsed.toFixed(8);
    if (!parsed.equals(normalized)) throw new Error("scale");
  } catch {
    throw new RollingPriceError("ROLLING_PRICE_NOT_APPROVED", "unknown size");
  }
  if (!ROLLING_ACCOUNT_SIZES.includes(normalized as RollingAccountSize))
    throw new RollingPriceError("ROLLING_PRICE_NOT_APPROVED", "unknown size");
  return normalized as RollingAccountSize;
}

/** The approved unit price (price per week) for the plan and size. Throws for anything unapproved. */
export function approvedUnitPrice(plan: string, size: string): string {
  return APPROVED_EVALUATION_PRICES[canonicalPlan(plan)][canonicalSize(size)];
}

export interface PriceVersionRow {
  readonly plan: string;
  /** `NUMERIC(24,8)` text, e.g. `"10000.00000000"`. */
  readonly accountSize: string;
  readonly version: number;
  /** `NUMERIC(24,8)` text, e.g. `"14.99000000"`. */
  readonly unitPrice: string;
}

/**
 * Version 1 must equal the approved constant exactly (as a decimal value). A later version is
 * accepted when its plan/size are offered and its price is finite and strictly positive (D14: only a
 * versioned publication changes a price). Anything else throws `PRICE_CATALOG_CONTRADICTION`.
 */
export function assertPriceRowMatchesApproved(row: PriceVersionRow): void {
  let plan: RollingPlan;
  let size: RollingAccountSize;
  try {
    plan = canonicalPlan(row.plan);
    size = canonicalSize(row.accountSize);
  } catch {
    throw new RollingPriceError("PRICE_CATALOG_CONTRADICTION", "plan or size not offered");
  }
  if (!Number.isSafeInteger(row.version) || row.version < 1)
    throw new RollingPriceError("PRICE_CATALOG_CONTRADICTION", "version invalid");
  let price;
  try {
    price = decimalFromString(row.unitPrice);
  } catch {
    throw new RollingPriceError("PRICE_CATALOG_CONTRADICTION", "price not a decimal");
  }
  if (!price.isFinite() || !price.greaterThan(0))
    throw new RollingPriceError("PRICE_CATALOG_CONTRADICTION", "price not positive");
  if (row.version === 1 && !price.equals(APPROVED_EVALUATION_PRICES[plan][size]))
    throw new RollingPriceError("PRICE_CATALOG_CONTRADICTION", "version 1 differs from approved");
}
