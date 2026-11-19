/**
 * Rolling billing HTTP surface (PV-ROLLING-MODEL-002 design 4.4, 6): trader purchase, renewal,
 * quote and code-entry routes, and the Admin release of a held receipt.
 *
 * Registered at the Phase 9 cutover through `RollingBillingModule`; the legacy billing controller
 * was unregistered then and deleted in Phase 10, so no route is shared with a legacy handler.
 *
 * Trader routes keep the legacy gates: trader cookie, CSRF/Origin, checkout and coupon rate limits,
 * `Idempotency-Key`, the checkout policy acceptance and the jurisdiction gate. The server prices
 * everything; the client sends no amount except `expectedNetAmount`, which the server compares.
 */
import {
  Body,
  Controller,
  Headers,
  HttpException,
  Inject,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { withTransaction } from "@propfirm/database";
import { z } from "zod";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import {
  RedisSecurityCoordinator,
  assertRateLimit,
  rateLimitFingerprint,
} from "../../platform/security/redis-security.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { COMPLIANCE_GATES, type ComplianceGates } from "../compliance/infrastructure/index.js";
import { AffiliateAdminCommandRunner } from "../affiliates/affiliate-admin-command.js";
import {
  AffiliateAttributionError,
  AffiliateAttributionService,
  normalizeAffiliateCode,
} from "../affiliates/affiliate-attribution-service.js";
import { toHttpError } from "../affiliates/affiliate-http-errors.js";
import { AffiliatePricingService } from "../affiliates/affiliate-pricing-service.js";
import { IDEMPOTENCY_KEY_PATTERN, adminReason } from "../affiliates/affiliate.schemas.js";
import {
  CouponService,
  rollingCouponWriteSchema,
  type RollingCouponWrite,
} from "../coupons/coupon-service.js";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { PolicyService } from "../policies/application/index.js";
import { checkoutAcceptanceRequired } from "../policies/domain/index.js";
import { RollingBillingError, type IssueResult } from "./billing-port.js";
import { RollingBillingService } from "./rolling-billing-service.js";
import { AdminRoute, TraderRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown, replayed = false) {
  return Object.freeze({
    data,
    meta: Object.freeze({
      requestId: request.requestId ?? "unknown",
      ...(replayed ? { replayed: true } : {}),
    }),
  });
}

// ---------------------------------------------------------------------------------------------
// Schemas (`.strict()`: no client-supplied owner, price, plan, size or discount)
// ---------------------------------------------------------------------------------------------

const weeks = z.number().int().min(1).max(10_000);
const netAmount = z.string().regex(/^(?:0|[1-9]\d*)\.\d{8}$/);
const couponCode = z.string().trim().min(3).max(64);
const couponVersion = z.string().regex(/^\d+$/);
const affiliateCode = z.string().trim().min(1).max(100);

export const rollingPurchaseSchema = z
  .object({
    productId: postgresUuidSchema,
    weeks,
    affiliateCode: affiliateCode.optional(),
    couponCode: couponCode.optional(),
    couponVersion: couponVersion.optional(),
    /** The net the client last confirmed; a different server net answers `BILLING_STALE_PREVIEW`. */
    expectedNetAmount: netAmount.optional(),
    // D-49: the single "Terms, Refund Policy and Risk Disclosure" checkbox, exactly true.
    acceptCheckoutPolicies: z.boolean().optional(),
  })
  .strict();
export type RollingPurchaseInput = z.infer<typeof rollingPurchaseSchema>;

/**
 * Paid Funded activation (T11, D5): the trader names only their own Funded shell. There is no
 * `couponCode` (a Funded activation is never discounted by a coupon and never free, D5/D9), so a
 * coupon field fails validation; the plan, size and origin price come from the server.
 */
export const rollingFundedActivationSchema = z
  .object({
    fundedAccountId: postgresUuidSchema,
    weeks,
    affiliateCode: affiliateCode.optional(),
    /** The net the client last confirmed; a different server net answers `BILLING_STALE_PREVIEW`. */
    expectedNetAmount: netAmount.optional(),
    // D-49: the single "Terms, Refund Policy and Risk Disclosure" checkbox, exactly true.
    acceptCheckoutPolicies: z.boolean().optional(),
  })
  .strict();
export type RollingFundedActivationInput = z.infer<typeof rollingFundedActivationSchema>;

export const rollingRenewalSchema = z
  .object({
    weeks,
    couponCode: couponCode.optional(),
    couponVersion: couponVersion.optional(),
    expectedNetAmount: netAmount.optional(),
  })
  .strict();
export type RollingRenewalInput = z.infer<typeof rollingRenewalSchema>;

export const rollingQuoteSchema = z
  .object({
    productId: postgresUuidSchema.optional(),
    subscriptionId: postgresUuidSchema.optional(),
    weeks,
    affiliateCode: affiliateCode.optional(),
  })
  .strict()
  .refine((value) => (value.productId === undefined) !== (value.subscriptionId === undefined), {
    message: "Provide exactly one of productId or subscriptionId",
  });
export type RollingQuoteInput = z.infer<typeof rollingQuoteSchema>;

export const attributionEntrySchema = z.object({ code: affiliateCode }).strict();
export type AttributionEntryInput = z.infer<typeof attributionEntrySchema>;

export const releaseHeldReceiptSchema = z.object({ reason: adminReason }).strict();
export type ReleaseHeldReceiptInput = z.infer<typeof releaseHeldReceiptSchema>;

const uuid = new ZodValidationPipe(postgresUuidSchema);

/** Maps an `IssueResult` to the response; a refusal is a public 409 (never a 2xx with no obligation). */
function issued(request: HttpRequest, result: IssueResult) {
  if (result.outcome === "ISSUED") return envelope(request, result.obligation);
  if (result.reason === "STALE_PREVIEW")
    throw new HttpException(
      {
        code: "BILLING_STALE_PREVIEW",
        message: "The price changed; confirm the new amount",
        details: { net: result.net ?? null },
      },
      409,
    );
  throw new HttpException(
    { code: "ACCOUNT_TERMINAL", message: "The account is closed and cannot be renewed" },
    409,
  );
}

// ---------------------------------------------------------------------------------------------
// Trader routes
// ---------------------------------------------------------------------------------------------

@TraderRoute()
@Controller("billing")
export class RollingBillingController {
  private readonly config = loadApiConfig();
  private readonly attribution = new AffiliateAttributionService();

  constructor(
    @Inject(RollingBillingService) private readonly billing: RollingBillingService,
    @Inject(AffiliatePricingService) private readonly pricing: AffiliatePricingService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
    // Required on purpose (as in `BillingPaymentController`): a module that composes this controller
    // without them fails at boot instead of silently skipping the checkout country gate or the
    // acceptance record.
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(COMPLIANCE_GATES) private readonly gates: ComplianceGates,
    @Inject(PolicyService) private readonly policies: PolicyService,
  ) {}

  private async principal(request: HttpRequest) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const access = cookies[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
  }

  private async rate(namespace: string, userId: string, maximum = 30): Promise<void> {
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      namespace,
      rateLimitFingerprint(userId),
      maximum,
      60,
    );
  }

  private idempotencyKey(value: string | undefined): string {
    if (value === undefined || !value.trim() || value.length > 200)
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return value;
  }

  @Post("subscriptions")
  async purchase(
    @Body(new ZodValidationPipe(rollingPurchaseSchema)) input: RollingPurchaseInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.auth.rateLimitRequest("checkout", request.ip, principal.subjectId);
    const idempotencyKey = this.idempotencyKey(key);
    if (input.acceptCheckoutPolicies !== true) throw checkoutAcceptanceRequired();
    await this.gates.assertCheckoutAllowed(this.clients.database, {
      userId: principal.subjectId,
      ip: request.ip,
    });
    if (input.couponCode !== undefined) await this.rate("coupon", principal.subjectId);
    // L-03 / D-49: evidence of the versions the buyer accepted, recorded when the purchase is submitted.
    await this.policies.recordCheckoutAcceptances(principal.subjectId, true, {
      ip: request.ip,
      userAgent: headerValue(request.headers["user-agent"]),
    });
    try {
      return issued(
        request,
        await this.billing.issue({
          userId: principal.subjectId,
          kind: "PURCHASE",
          productId: input.productId,
          weeks: input.weeks,
          idempotencyKey,
          ...(input.affiliateCode === undefined ? {} : { affiliateCode: input.affiliateCode }),
          ...(input.couponCode === undefined ? {} : { couponCode: input.couponCode }),
          ...(input.couponVersion === undefined ? {} : { couponVersion: input.couponVersion }),
          ...(input.expectedNetAmount === undefined
            ? {}
            : { expectedNetAmount: input.expectedNetAmount }),
        }),
      );
    } catch (error: unknown) {
      throw toHttpError(error, "BILLING");
    }
  }

  /**
   * Paid Funded activation (T11). Same checkout gates as `purchase` (rate limit, Idempotency-Key,
   * D-49 acceptance, jurisdiction gate, acceptance evidence). The service resolves the Funded
   * shell's owner and refuses another user's shell with `SUBSCRIPTION_NOT_FOUND` (404), so the
   * trader can only pay for their own account.
   */
  @Post("funded-activations")
  async fundedActivation(
    @Body(new ZodValidationPipe(rollingFundedActivationSchema)) input: RollingFundedActivationInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.auth.rateLimitRequest("checkout", request.ip, principal.subjectId);
    const idempotencyKey = this.idempotencyKey(key);
    if (input.acceptCheckoutPolicies !== true) throw checkoutAcceptanceRequired();
    await this.gates.assertCheckoutAllowed(this.clients.database, {
      userId: principal.subjectId,
      ip: request.ip,
    });
    await this.policies.recordCheckoutAcceptances(principal.subjectId, true, {
      ip: request.ip,
      userAgent: headerValue(request.headers["user-agent"]),
    });
    try {
      return issued(
        request,
        await this.billing.issue({
          userId: principal.subjectId,
          kind: "FUNDED_ACTIVATION",
          fundedAccountId: input.fundedAccountId,
          weeks: input.weeks,
          idempotencyKey,
          ...(input.affiliateCode === undefined ? {} : { affiliateCode: input.affiliateCode }),
          ...(input.expectedNetAmount === undefined
            ? {}
            : { expectedNetAmount: input.expectedNetAmount }),
        }),
      );
    } catch (error: unknown) {
      throw toHttpError(error, "BILLING");
    }
  }

  @Post("subscriptions/:id/renewals")
  async renewal(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(rollingRenewalSchema)) input: RollingRenewalInput,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    const idempotencyKey = this.idempotencyKey(key);
    if (input.couponCode !== undefined) await this.rate("coupon", principal.subjectId);
    try {
      return issued(
        request,
        await this.billing.issue({
          userId: principal.subjectId,
          kind: "RENEWAL",
          subscriptionId: id,
          weeks: input.weeks,
          idempotencyKey,
          ...(input.couponCode === undefined ? {} : { couponCode: input.couponCode }),
          ...(input.couponVersion === undefined ? {} : { couponVersion: input.couponVersion }),
          ...(input.expectedNetAmount === undefined
            ? {}
            : { expectedNetAmount: input.expectedNetAmount }),
        }),
      );
    } catch (error: unknown) {
      throw toHttpError(error, "BILLING");
    }
  }

  /**
   * Read-only server quote: list price, the bound affiliate discount, net payable and commission
   * basis, priced by the same services as issuance (steps 5 to 8) without a write. Coupons are
   * quoted by the existing coupon preview; an issuance with a different net answers
   * `BILLING_STALE_PREVIEW` with the server net.
   */
  @Post("quotes")
  async quote(
    @Body(new ZodValidationPipe(rollingQuoteSchema)) input: RollingQuoteInput,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.rate("quote", principal.subjectId);
    try {
      const target =
        input.productId !== undefined
          ? await this.purchaseTarget(input.productId)
          : await this.renewalTarget(principal.subjectId, input.subscriptionId!);
      const now = new Date();
      const code = await this.quoteCode(principal.subjectId, input.affiliateCode, now);
      return envelope(
        request,
        await this.pricing.preview({
          plan: target.plan,
          size: target.size,
          weeks: input.weeks,
          purpose: target.purpose,
          affiliateCodeId: code,
          now,
        }),
      );
    } catch (error: unknown) {
      throw toHttpError(error, "BILLING");
    }
  }

  @Post("attribution")
  async attributionEntry(
    @Body(new ZodValidationPipe(attributionEntrySchema)) input: AttributionEntryInput,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.rate("affiliate-code", principal.subjectId);
    try {
      const result = await this.billing.recordAttribution(principal.subjectId, input.code);
      return envelope(request, {
        recorded: result.recorded,
        recordedAt: result.period.recordedAt,
        expiresAt: result.period.expiresAt,
      });
    } catch (error: unknown) {
      throw toHttpError(error, "BILLING");
    }
  }

  // ------------------------------------------------------------------ quote helpers (reads only)

  private async purchaseTarget(productId: string) {
    const row = (
      await this.clients.database.query<{ account_size: string; challenge_type: string }>(
        `SELECT p.account_size::text AS account_size, p.challenge_type
           FROM challenge_products p JOIN challenge_models m ON m.id = p.model_id
          WHERE p.id = $1 AND p.status = 'ACTIVE' AND p.billing_kind = 'WEEKLY' AND m.status = 'ACTIVE'`,
        [productId],
      )
    ).rows[0];
    if (row === undefined) throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    // OI-14: saleability is catalog status (the query above), not a plan literal.
    if (row.challenge_type !== "ONE_STEP" && row.challenge_type !== "TWO_STEP")
      throw new RollingBillingError("WEEKLY_PRODUCT_NOT_SALEABLE");
    return {
      plan: row.challenge_type,
      size: sizeText(row.account_size),
      purpose: "PURCHASE" as const,
    };
  }

  private async renewalTarget(userId: string, subscriptionId: string) {
    const row = (
      await this.clients.database.query<{
        plan: string | null;
        account_size: string;
        scope: string | null;
        expired: boolean;
      }>(
        `SELECT plan, account_size::text AS account_size, scope,
                paid_through <= public.prop_venturas_risk_now() AS expired
           FROM weekly_subscriptions WHERE id = $1 AND user_id = $2`,
        [subscriptionId, userId],
      )
    ).rows[0];
    if (row === undefined) throw new RollingBillingError("SUBSCRIPTION_NOT_FOUND");
    if (row.plan === null || row.scope === null)
      throw new RollingBillingError("SUBSCRIPTION_NOT_ROLLING");
    return {
      plan: row.plan,
      size: sizeText(row.account_size),
      purpose:
        row.scope === "FUNDED" && row.expired ? ("REACTIVATION" as const) : ("RENEWAL" as const),
    };
  }

  /** The code that would be bound now: an explicit valid code first, else the stored attribution. */
  private async quoteCode(
    userId: string,
    explicit: string | undefined,
    now: Date,
  ): Promise<string | null> {
    if (explicit !== undefined) {
      const row = (
        await this.clients.database.query<{ id: string }>(
          `SELECT c.id FROM affiliate_codes c JOIN affiliate_profiles p ON p.id = c.affiliate_id
            WHERE c.code_normalized = $1 AND c.status = 'ACTIVE' AND p.status = 'ACTIVE'
              AND p.user_id <> $2`,
          [normalizeAffiliateCode(explicit), userId],
        )
      ).rows[0];
      if (row === undefined) throw new AffiliateAttributionError("AFFILIATE_CODE_INVALID");
      return row.id;
    }
    const period = await withTransaction(this.clients.database.pool, (tx) =>
      this.attribution.currentPeriod(tx, userId, now),
    );
    return period?.affiliateCodeId ?? null;
  }
}

function sizeText(value: string): string {
  return value.includes(".") ? value.replace(/\.0+$/, "") : value;
}

// ---------------------------------------------------------------------------------------------
// Admin routes
// ---------------------------------------------------------------------------------------------

@AdminRoute()
@Controller("admin/billing")
export class AdminRollingBillingController {
  private readonly config = loadApiConfig();
  private readonly commands: AffiliateAdminCommandRunner;

  constructor(
    @Inject(RollingBillingService) private readonly billing: RollingBillingService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
  ) {
    this.commands = new AffiliateAdminCommandRunner(clients, "billing-admin");
  }

  /**
   * Admin release of a held receipt (V02): the grant starts at the release instant. Needs
   * `PAYMENTS_REVIEW`, CSRF, a single-use `BILLING_RECEIPT_RELEASE` proof, a reason and an
   * `Idempotency-Key`; the audit event id is stored on the obligation.
   */
  @Post("obligations/:id/release-held-receipt")
  @AdminAudit({
    action: "BILLING_HELD_RECEIPT_RELEASE",
    targetType: "BILLING_OBLIGATION",
    targetParam: "id",
  })
  async releaseHeldReceipt(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(releaseHeldReceiptSchema)) body: ReleaseHeldReceiptInput,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const access = cookies[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, "PAYMENTS_REVIEW");
    await this.clients.connect();
    await assertRateLimit(
      new RedisSecurityCoordinator(this.clients.redis),
      "billing-admin",
      rateLimitFingerprint(principal.subjectId),
      30,
      60,
    );
    if (key === undefined || !IDEMPOTENCY_KEY_PATTERN.test(key))
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, principal, "BILLING_RECEIPT_RELEASE");
    const outcome = await this.commands.run({
      command: "release-held-receipt",
      adminId: principal.subjectId,
      idempotencyKey: key,
      fingerprint: { id, body },
      targetId: id,
      after: { reason: body.reason },
      execute: (actor) =>
        this.billing.releaseHeldReceipt(actor.adminId, id, {
          reason: body.reason,
          auditEventId: actor.auditEventId,
        }),
    });
    return envelope(request, outcome.result, outcome.replayed);
  }
}

/**
 * Creates a rolling coupon campaign (no Monday period; design 4.6). The legacy
 * `AdminCouponController` still requires `weeklyPeriodStart`, so this route is the only way a
 * rolling campaign can exist, and it lives in the unregistered `RollingBillingModule`.
 * A campaign that could make an invoice free needs a Super Admin and a `COUPON_FREE_GRANT` proof,
 * exactly like the legacy route; the service refuses it otherwise before writing anything.
 */
@AdminRoute()
@Controller("admin/coupons")
export class AdminRollingCouponController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(CouponService) private readonly coupons: CouponService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Post("rolling")
  @AdminAudit({ action: "COUPON_ROLLING_CREATE", targetType: "COUPON" })
  create(
    @Body(new ZodValidationPipe(rollingCouponWriteSchema)) input: RollingCouponWrite,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.save(request, input, proof);
  }

  /** Saves an existing rolling campaign (code, kind and period are immutable; version-fenced). */
  @Patch("rolling/:id")
  @AdminAudit({ action: "COUPON_ROLLING_UPDATE", targetType: "COUPON", targetParam: "id" })
  edit(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(rollingCouponWriteSchema)) input: RollingCouponWrite,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    return this.save(request, input, proof, id);
  }

  private async save(
    request: HttpRequest,
    input: RollingCouponWrite,
    proof: string | undefined,
    id?: string,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const access = cookies[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, "PRODUCTS_MANAGE");
    try {
      return envelope(
        request,
        await this.coupons.writeRolling(input, principal.subjectId, false, id),
      );
    } catch (error: unknown) {
      if (!(error instanceof Error) || error.message !== "COUPON_FREE_GRANT_APPROVAL_REQUIRED")
        throw error;
    }
    // The campaign could make an invoice free: Super Admin and a single-use proof, then retry.
    this.auth.authorizeSuperAdmin(principal);
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, principal, "COUPON_FREE_GRANT");
    return envelope(request, await this.coupons.writeRolling(input, principal.subjectId, true, id));
  }
}
