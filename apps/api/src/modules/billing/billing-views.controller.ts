import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { Controller, Get, Inject, Req, Query } from "@nestjs/common";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { BillingReadService } from "./billing-read-service.js";
import { TraderRoute } from "../../platform/security/route-audience.js";
@TraderRoute()
@Controller("billing")
export class BillingViewsController {
  constructor(
    @Inject(BillingReadService) private readonly reads: BillingReadService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
  ) {}
  private async principal(request: BrowserRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
  }
  @Get("dashboard")
  async dashboard(
    @Req() request: BrowserRequest,
    @Query("page", new ZodValidationPipe(z.coerce.number().int().min(0).max(10000).default(0)))
    page: number,
  ) {
    const p = await this.principal(request);
    return { data: await this.reads.dashboard(p.subjectId, page) };
  }
  @Get("affiliate")
  async affiliate(
    @Req() request: BrowserRequest,
    @Query("page", new ZodValidationPipe(z.coerce.number().int().min(0).max(10000).default(0)))
    page: number,
  ) {
    const p = await this.principal(request);
    return { data: await this.reads.affiliate(p.subjectId, page) };
  }
}
