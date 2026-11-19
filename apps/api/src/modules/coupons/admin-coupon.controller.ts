import { AdminAudit, AdminAuditExempt } from "../../platform/audit/index.js";
import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { loadApiConfig } from "@propfirm/config/server";
import { decimalFromString } from "@propfirm/shared/decimal";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { CouponService } from "./coupon-service.js";
import { couponEstimateSchema, couponListSchema } from "./coupon.schemas.js";
import { AdminRoute } from "../../platform/security/route-audience.js";
const uuid = new ZodValidationPipe(postgresUuidSchema);
const action = z
  .object({ version: z.string().regex(/^\d+$/), reason: z.string().trim().min(3).max(1000) })
  .strict();
@AdminRoute()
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
      ).rows,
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
  /**
   * Phase 10: campaigns are created and edited only on `admin/coupons/rolling`. A pre-cutover
   * calendar campaign is history; deactivating it is the only write left on this controller.
   * The privilege gate is the one the retired `save()` applied: a campaign that was free (100%
   * percentage, or an estimate that prices any product at zero) still needs a Super Admin and a
   * single-use `COUPON_FREE_GRANT` re-authentication proof before it can be changed. The retired
   * `COUPON_FUNDED_UNLOCK` proof scope no longer exists, so a stored FUNDED_UNLOCK campaign uses
   * the same `COUPON_FREE_GRANT` scope.
   */
  @Post(":id/deactivate")
  @AdminAudit({ action: "COUPON_DEACTIVATE", targetType: "COUPON", targetParam: "id" })
  async deactivate(
    @Param("id", uuid) id: string,
    @Body(new ZodValidationPipe(action)) input: z.infer<typeof action>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    const p = await this.principal(req, true);
    const { campaign: c } = await this.coupons.detail(id);
    const free =
      (c.discount_type === "PERCENTAGE" && decimalFromString(c.discount_value).eq(100)) ||
      (c.terms !== null &&
        (
          await this.coupons.estimate({
            discountType: c.discount_type,
            discountValue: c.discount_value,
            // A stored calendar campaign may carry the retired FUNDED_UNLOCK purpose; pricing only
            // reads the product scope, so the purposes are narrowed to the rolling shape.
            terms: {
              ...c.terms,
              purposes: c.terms.purposes.filter(
                (v): v is "SUBSCRIPTION_PURCHASE" | "SUBSCRIPTION_RENEWAL" => v !== "FUNDED_UNLOCK",
              ),
            },
          })
        ).some((row) => row.free));
    if (free) {
      this.auth.authorizeSuperAdmin(p);
      if (!proof) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
      await this.auth.consumeReauthProof(proof, p, "COUPON_FREE_GRANT");
    }
    return { data: await this.coupons.deactivateCalendarCampaign(id, input, p.subjectId) };
  }
}
