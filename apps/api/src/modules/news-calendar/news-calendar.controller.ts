import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { ManualNewsCalendar } from "@propfirm/database";
import {
  newsDraftSchema,
  newsPublishSchema,
  newsWeekSchema,
  type NewsDraft,
  type NewsPublish,
} from "@propfirm/contracts";
import { loadApiConfig } from "@propfirm/config/server";
import { AdminAudit, recordAdminAuditEvent } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { AdminRoute } from "../../platform/security/route-audience.js";
const week = new ZodValidationPipe(newsWeekSchema);
const offset = new ZodValidationPipe(z.coerce.number().int().min(0).max(100000).default(0));
@AdminRoute()
@Controller("admin/news-calendar")
export class NewsCalendarController {
  private readonly config = loadApiConfig();
  constructor(
    @Inject(ManualNewsCalendar) private readonly calendar: ManualNewsCalendar,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}
  private async principal(req: BrowserRequest, mutation = false) {
    const cookies = parseCookies(req.headers["cookie"]);
    if (mutation)
      assertCsrf({
        origin: headerValue(req.headers["origin"]),
        allowedOrigins: this.config.corsAllowedOrigins,
        cookieToken: cookies[this.config.cookies.csrfCookieName],
        headerToken: headerValue(req.headers["x-csrf-token"]),
      });
    const access = cookies[AUTH_COOKIES.ADMIN.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, mutation ? "NEWS_CALENDAR_MANAGE" : "NEWS_CALENDAR_READ");
    return principal;
  }
  @Get()
  async list(@Query("offset", offset) page: number, @Req() req: BrowserRequest) {
    await this.principal(req);
    return { data: await this.calendar.list(page) };
  }
  @Get("upcoming")
  async upcoming(@Req() req: BrowserRequest) {
    await this.principal(req);
    return { data: await this.calendar.upcoming() };
  }
  @Post("draft")
  @AdminAudit({ action: "NEWS_CALENDAR_DRAFT_SAVE", targetType: "NEWS_CALENDAR_WEEK" })
  async save(
    @Body(new ZodValidationPipe(newsDraftSchema)) input: NewsDraft,
    @Req() req: BrowserRequest,
  ) {
    const p = await this.principal(req, true);
    return {
      data: await this.calendar.save(input, p.subjectId, (transaction, change) =>
        recordAdminAuditEvent(transaction, {
          targetId: change.weekStart,
          after: { action: change.action, version: change.version, reason: change.reason },
        }).then(() => undefined),
      ),
    };
  }
  @Get(":week/review")
  async review(@Param("week", week) start: string, @Req() req: BrowserRequest) {
    await this.principal(req);
    return { data: await this.calendar.review(start) };
  }
  @Get(":week/history")
  async history(
    @Param("week", week) start: string,
    @Query("offset", offset) page: number,
    @Req() req: BrowserRequest,
  ) {
    await this.principal(req);
    return { data: await this.calendar.history(start, page) };
  }
  @Post(":week/publish")
  @AdminAudit({
    action: "NEWS_CALENDAR_PUBLISH",
    targetType: "NEWS_CALENDAR_WEEK",
    targetParam: "week",
  })
  async publish(
    @Param("week", week) start: string,
    @Body(new ZodValidationPipe(newsPublishSchema)) input: NewsPublish,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() req: BrowserRequest,
  ) {
    const p = await this.principal(req, true);
    if (!proof) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, p, "NEWS_CALENDAR_PUBLISH");
    return {
      data: await this.calendar.publish(start, input, p.subjectId, (transaction, change) =>
        recordAdminAuditEvent(transaction, {
          targetId: change.weekStart,
          after: { action: change.action, version: change.version, reason: change.reason },
        }).then(() => undefined),
      ),
    };
  }
}
