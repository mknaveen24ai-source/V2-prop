import { Controller, Get, Inject, Query, Req } from "@nestjs/common";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  adminAnalyticsFiltersSchema,
  type AdminAnalyticsFilters,
} from "./admin-analytics.schemas.js";
import { AdminAnalyticsService } from "./admin-analytics.service.js";
import { AdminInsightsService } from "./admin-insights.service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@AdminRoute()
@Controller("admin/insights")
export class AdminInsightsController {
  constructor(
    @Inject(AdminInsightsService) private readonly insights: AdminInsightsService,
    @Inject(AdminAnalyticsService) private readonly analytics: AdminAnalyticsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    return principal;
  }

  @Get("overview")
  async overview(@Req() request: HttpRequest) {
    await this.auth.authorize(await this.principal(request), "ANALYTICS_READ");
    return {
      data: await this.insights.overview(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Get("weekly-tiers")
  async weeklyTiers(@Req() request: HttpRequest) {
    await this.auth.authorize(await this.principal(request), "ANALYTICS_READ");
    return {
      data: await this.insights.weeklyTiers(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Get("analytics")
  async readAnalytics(
    @Query(new ZodValidationPipe(adminAnalyticsFiltersSchema)) filters: AdminAnalyticsFilters,
    @Req() request: HttpRequest,
  ) {
    await this.auth.authorize(await this.principal(request), "ANALYTICS_READ");
    return {
      data: await this.analytics.read(filters),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
