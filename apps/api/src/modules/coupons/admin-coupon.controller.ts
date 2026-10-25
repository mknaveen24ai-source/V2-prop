import { AdminAudit, AdminAuditExempt } from "../../platform/audit/index.js";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { WeeklyBillingCalendar } from "@propfirm/shared/time";
import { challengeModelDisplayName } from "@propfirm/shared/challenge-products";
import { randomBytes } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { z } from "zod";
import { loadApiConfig } from "@propfirm/config/server";
import { decimalFromString } from "@propfirm/shared/decimal";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { CouponService } from "./coupon-service.js";
import {
  couponEstimateSchema,
  couponListSchema,
  couponWriteSchema,
  type CouponWrite,
} from "./coupon.schemas.js";
const uuid = new ZodValidationPipe(postgresUuidSchema);
const action = z
  .object({ version: z.string().regex(/^\d+$/), reason: z.string().trim().min(3).max(1000) })
  .strict();
@Controller("admin/coupons")
export class AdminCouponController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(CouponService) private readonly coupons: CouponService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}
  private async principal(request: BrowserRequest, mutation = false) {
    const cookies = parseCookies(request.headers["cookie"]);
    if (mutation)
      assertCsrf({
        origin: headerValue(request.headers["origin"]),
        allowedOrigins: this.config.corsAllowedOrigins,
        cookieToken: cookies[this.config.cookies.csrfCookieName],
        headerToken: headerValue(request.headers["x-csrf-token"]),
      });
    const access = cookies[AUTH_COOKIES.ADMIN.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    const p = await this.auth.authenticate(access);
    assertAdminPrincipal(p);
    await this.auth.authorize(p, mutation ? "PRODUCTS_MANAGE" : "PRODUCTS_READ");
    return p;
  }
  private async save(
    request: BrowserRequest,
    input: CouponWrite,
    proof: string | undefined,
    id?: string,
  ) {
    const p = await this.principal(request, true);
    const free =
      (decimalFromString(input.discountValue).eq(100) && input.discountType === "PERCENTAGE") ||
      (await this.coupons.estimate(input)).some((p) => p.free);
    if (free) {
      this.auth.authorizeSuperAdmin(p);
      if (!proof) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
      await this.auth.consumeReauthProof(
        proof,
        p,
        input.terms.purposes.includes("FUNDED_UNLOCK")
          ? "COUPON_FUNDED_UNLOCK"
          : "COUPON_FREE_GRANT",
      );
    }
    return { data: await this.coupons.write(input, p.subjectId, free, id) };
  }
  @Get()
  async list(
    @Query(new ZodValidationPipe(couponListSchema)) input: z.infer<typeof couponListSchema>,
    @Req() req: BrowserRequest,
  ) {
    await this.principal(req);
    return { data: await this.coupons.list(input) };
  }
  @Post("estimate")
  @AdminAuditExempt(
    "Read-only coupon price estimate carried as POST for the coupon body; it writes nothing.",
  )
  async estimate(
    @Body(new ZodValidationPipe(couponEstimateSchema)) input: z.infer<typeof couponEstimateSchema>,
    @Req() req: BrowserRequest,
  ) {
    await this.principal(req, true);
    return { data: await this.coupons.estimate(input) };
  }
  @Get("analytics")
  async analytics(@Req() req: BrowserRequest) {
    await this.principal(req);
    return {
      data: (
        await this.coupons.database.query(
          `SELECT count(*)::text redemptions,COALESCE(sum(r.discount_amount),0)::text discounted,COALESCE(sum(r.final_amount) FILTER(WHERE d.payment_id IS NOT NULL),0)::text net_paid,count(d.grant_id)::text free_grants FROM coupon_billing_redemptions d JOIN coupon_reservations r ON r.id=d.reservation_id`,
          [],
        )
      ).rows[0],
    };
  }
  @Get("catalog")
  async catalog(@Req() req: BrowserRequest) {
    await this.principal(req);
    return {
      data: (
        await this.coupons.database.query<{
          readonly id: string;
          readonly account_size: string;
          readonly base_price: string;
          readonly model_name: string;
        }>(
          `SELECT p.id,p.account_size,p.base_price,m.model_name FROM challenge_products p JOIN challenge_models m ON m.id=p.model_id WHERE p.status='ACTIVE' AND m.status='ACTIVE' AND p.billing_kind='WEEKLY' AND p.challenge_type='ONE_STEP' ORDER BY p.account_size`,
          [],
        )
      ).rows.map((row) => ({
        ...row,
        model_name: challengeModelDisplayName(row.model_name),
      })),
    };
  }
  @Get(":id")
  async detail(@Param("id", uuid) id: string, @Req() req: BrowserRequest) {
    await this.principal(req);
    return { data: await this.coupons.detail(id) };
  }
  @Get(":id/audit")
  async audit(
    @Param("id", uuid) id: string,
    @Query("page", new ZodValidationPipe(z.coerce.number().int().min(0).max(100000).default(0)))
    page: number,
    @Req() req: BrowserRequest,
  ) {
    await this.principal(req);
    return { data: await this.coupons.history(id, "audit", page) };
  }
  @Get(":id/redemptions")
  async redemptions(
    @Param("id", uuid) id: string,
    @Query("page", new ZodValidationPipe(z.coerce.number().int().min(0).max(100000).default(0)))
    page: number,
    @Req() req: BrowserRequest,
  ) {
    await this.principal(req);
    return { data: await this.coupons.history(id, "redemptions", page) };
  }
  @Post()
  @AdminAudit({ action: "COUPON_CREATE", targetType: "COUPON" })
  create(
    @Body(new ZodValidationPipe(couponWriteSchema)) input: CouponWrite,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    return this.save(req, input, proof);
  }
  @Patch(":id")
  @AdminAudit({ action: "COUPON_UPDATE", targetType: "COUPON", targetParam: "id" })
  edit(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(couponWriteSchema)) input: CouponWrite,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    return this.save(req, input, proof, id);
  }
  private async change(
    id: string,
    input: z.infer<typeof action>,
    req: BrowserRequest,
    proof: string | undefined,
    kind: "activate" | "deactivate" | "duplicate",
  ) {
    await this.principal(req, true);
    const { campaign: c } = await this.coupons.detail(id);
    const now = new Date();
    const nextMonday = new Date(
      new WeeklyBillingCalendar({ now: () => now }).weekStart(now).getTime() + 7 * 86400000,
    );
    const write: CouponWrite = {
      code: kind === "duplicate" ? randomBytes(12).toString("hex").toUpperCase() : c.code_display,
      campaignName: kind === "duplicate" ? `${c.campaign_name} copy` : c.campaign_name,
      description: c.description,
      discountType: c.discount_type,
      discountValue: c.discount_value,
      active: kind === "activate",
      draft: kind === "duplicate",
      weeklyPeriodStart:
        kind === "duplicate" ? nextMonday.toISOString() : c.weekly_period_start.toISOString(),
      startsAt:
        kind === "duplicate"
          ? new Date(nextMonday.getTime() - 2 * 86400000).toISOString()
          : c.starts_at!.toISOString(),
      expiresAt: kind === "duplicate" ? nextMonday.toISOString() : c.expires_at!.toISOString(),
      globalUsageLimit: c.global_usage_limit === null ? null : Number(c.global_usage_limit),
      budget: c.budget,
      terms: c.terms!,
      version: input.version,
      reason: input.reason,
    };
    if (c.version !== input.version) throw new Error("COUPON_VERSION_CONFLICT");
    return this.save(req, write, proof, kind === "duplicate" ? undefined : id);
  }
  @Post(":id/activate")
  @AdminAudit({ action: "COUPON_ACTIVATE", targetType: "COUPON", targetParam: "id" })
  activate(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(action)) input: z.infer<typeof action>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    return this.change(id, input, req, proof, "activate");
  }
  @Post(":id/deactivate")
  @AdminAudit({ action: "COUPON_DEACTIVATE", targetType: "COUPON", targetParam: "id" })
  deactivate(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(action)) input: z.infer<typeof action>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    return this.change(id, input, req, proof, "deactivate");
  }
  @Post(":id/duplicate")
  @AdminAudit({ action: "COUPON_DUPLICATE", targetType: "COUPON", targetParam: "id" })
  duplicate(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(action)) input: z.infer<typeof action>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    return this.change(id, input, req, proof, "duplicate");
  }
}
