/**
 * Read-only quote preview of a rolling invoice (PV-ROLLING-MODEL-002 design 4.4 steps 5-8, 6).
 *
 * Mirrors issuance without writing and without locks: published unit price (validated against the
 * approved catalog), gross = unit x weeks, the affiliate discount resolution for the attributed code
 * (or none), net and the commission basis (the net, D11). Used by the Admin preview route and the
 * trader quote; the issuing transaction repeats the same steps under its locks, so a preview can be
 * stale and `expectedNetAmount` guards that at issuance.
 *
 * No external call is made here.
 */
import type { DatabaseClient } from "@propfirm/database";
import { grossAmount, moneyFromString, moneyToString } from "@propfirm/shared/pricing";
import {
  AffiliateDiscountService,
  type ResolveForIssuanceInput,
} from "./affiliate-discount-service.js";
import type {
  AffiliateDiscountPurpose,
  AffiliateDiscountResolution,
} from "./affiliate-discount-policy.js";
import { publishedPrice } from "../billing/subscription-price-service.js";

export interface PricingPreviewInput {
  readonly plan: string;
  readonly size: string;
  readonly weeks: number;
  readonly purpose: AffiliateDiscountPurpose;
  /** The attributed code (via `AffiliateAttributionService.currentPeriod`), or `null`. */
  readonly affiliateCodeId: string | null;
  readonly now: Date;
}

export interface PricingPreview {
  readonly plan: string;
  readonly size: string;
  readonly weeks: number;
  readonly priceVersionId: string;
  readonly priceVersion: number;
  readonly unitPrice: string;
  readonly gross: string;
  readonly discount: AffiliateDiscountResolution;
  readonly net: string;
  /** D11: commission basis = net USD collected after the bound discount. */
  readonly commissionBasis: string;
  readonly policyBlockedReason: "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED" | null;
}

export class AffiliatePricingService {
  private readonly discounts: AffiliateDiscountService;

  constructor(private readonly database: DatabaseClient) {
    this.discounts = new AffiliateDiscountService(database);
  }

  async preview(input: PricingPreviewInput): Promise<PricingPreview> {
    const price = await publishedPrice(this.database, input.plan, input.size);
    const gross = grossAmount(price.unitPrice, input.weeks);
    const resolveInput: ResolveForIssuanceInput = {
      affiliateCodeId: input.affiliateCodeId,
      plan: input.plan,
      size: price.accountSize,
      purpose: input.purpose,
      gross,
      now: input.now,
    };
    const discount = await this.discounts.resolveForPreview(this.database, resolveInput);
    const net = moneyToString(moneyFromString(discount.net));
    return Object.freeze({
      plan: input.plan,
      size: price.accountSize,
      weeks: input.weeks,
      priceVersionId: price.id,
      priceVersion: price.version,
      unitPrice: price.unitPrice,
      gross,
      discount,
      net,
      commissionBasis: net,
      policyBlockedReason:
        input.purpose === "PURCHASE" && input.weeks > 1 && input.affiliateCodeId === null
          ? "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED"
          : null,
    });
  }
}
