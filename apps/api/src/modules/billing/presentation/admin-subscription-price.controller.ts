import {
  Body,
  Controller,
  Get,
  Headers,
  HttpException,
  Inject,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import {
  subscriptionPricePublishRequestSchema,
  type SubscriptionPricePublishRequest,
} from "@propfirm/contracts/admin-operations";
import { rollingPlanSchema } from "@propfirm/contracts/common";
import { z } from "zod";
import { AdminAudit, recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES, type SessionPrincipal } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { toHttpError } from "../../affiliates/affiliate-http-errors.js";
import { IDEMPOTENCY_KEY_PATTERN } from "../../affiliates/affiliate.schemas.js";
import {
  AdminSubscriptionPricePublisher,
  toPublishResult,
} from "../admin-subscription-price-publisher.js";
import { SubscriptionPriceService } from "../subscription-price-service.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

/**
 * Whether a separately approved price policy exists (founder policy, design 4.6, D14). Provided by
 * `AdminSubscriptionPriceModule` as `{ publicationAuthorized: false }`: the ten approved prices are
 * read now, and POST /admin/billing/prices refuses with `BILLING_PRICE_PUBLICATION_NOT_AUTHORIZED`
 * after authentication and permission but BEFORE a reauth proof is consumed or anything is written.
 */
export const SUBSCRIPTION_PRICE_PUBLICATION_POLICY = Symbol(
  "SUBSCRIPTION_PRICE_PUBLICATION_POLICY",
);
export interface SubscriptionPricePublicationPolicy {
  readonly publicationAuthorized: boolean;
}

const accountSize = new ZodValidationPipe(z.string().regex(/^\d{1,12}\.\d{8}$/));
const plan = new ZodValidationPipe(rollingPlanSchema);
const envelope = (request: HttpRequest, data: unknown, replayed = false) => ({
  data,
  meta: { requestId: request.requestId ?? "unknown", ...(replayed ? { replayed: true } : {}) },
});

/** Staged Admin price catalog (PRODUCTS_READ / PRODUCTS_MANAGE + `SUBSCRIPTION_PRICE_PUBLISH`). */
@AdminRoute()
@Controller("admin/billing/prices")
export class AdminSubscriptionPriceController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(SubscriptionPriceService) private readonly prices: SubscriptionPriceService,
    @Inject(AdminSubscriptionPricePublisher)
    private readonly publisher: AdminSubscriptionPricePublisher,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
    @Inject(SUBSCRIPTION_PRICE_PUBLICATION_POLICY)
    private readonly policy: SubscriptionPricePublicationPolicy,
  ) {}

  private async principal(
    request: HttpRequest,
    permission: AdminPermission,
  ): Promise<SessionPrincipal> {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, permission);
    return principal;
  }

  @Get()
  async list(@Req() request: HttpRequest) {
    await this.principal(request, "PRODUCTS_READ");
    try {
      return envelope(request, (await this.prices.listEffective()).map(toPublishResult));
    } catch (error) {
      throw toHttpError(error, "BILLING");
    }
  }

  @Get(":plan/:size/history")
  async history(
    @Param("plan", plan) planName: string,
    @Param("size", accountSize) size: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "PRODUCTS_READ");
    try {
      const rows = await this.prices.history(planName, size);
      return envelope(
        request,
        rows.map((row) => ({ ...toPublishResult(row), status: row.status })),
      );
    } catch (error) {
      throw toHttpError(error, "BILLING");
    }
  }

  @Post()
  @AdminAudit({ action: "SUBSCRIPTION_PRICE_PUBLISH", targetType: "SUBSCRIPTION_PRICE" })
  async publish(
    @Body(new ZodValidationPipe(subscriptionPricePublishRequestSchema))
    body: SubscriptionPricePublishRequest,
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
    const principal = await this.principal(request, "PRODUCTS_MANAGE");
    if (!this.policy.publicationAuthorized)
      throw new HttpException(
        {
          code: "BILLING_PRICE_PUBLICATION_NOT_AUTHORIZED",
          message: "Price publication requires a separately approved price policy",
        },
        409,
      );
    if (key === undefined || !IDEMPOTENCY_KEY_PATTERN.test(key))
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, principal, "SUBSCRIPTION_PRICE_PUBLISH");
    try {
      const outcome = await this.publisher.publish(body, key, {
        adminId: principal.subjectId,
        recordAudit: async (tx, after) => {
          if (!(await recordAdminAuditEvent(tx, { targetId: null, after })))
            throw new Error("ADMIN_AUDIT_CONTEXT_MISSING");
        },
        recordReplay: async (tx) => {
          await recordAdminAuditEvent(tx, { targetId: null, after: { idempotentReplay: true } });
        },
      });
      return envelope(request, outcome.result, outcome.replayed);
    } catch (error) {
      throw toHttpError(error, "BILLING");
    }
  }
}
