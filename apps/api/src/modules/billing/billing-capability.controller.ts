import { Controller, Get, Inject, Req } from "@nestjs/common";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { AdminRoute, TraderRoute } from "../../platform/security/route-audience.js";

interface AdminHttpRequest extends BrowserRequest {
  readonly requestId?: string;
}
import { TraderAuthService } from "../auth/trader/index.js";
import { BillingCapabilityService } from "./billing-capability-service.js";

/**
 * `GET /billing/capabilities` (Trader session): what the rolling model may do now (design 6).
 * Read-only: the answer is a read of the owner generation row and the catalog, never a stored flag.
 */
@TraderRoute()
@Controller("billing")
export class BillingCapabilityController {
  constructor(
    @Inject(BillingCapabilityService) private readonly capabilities: BillingCapabilityService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
  ) {}

  @Get("capabilities")
  async read(@Req() request: BrowserRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    await this.auth.authenticate(access);
    return { data: await this.capabilities.read() };
  }
}

/** `GET /admin/billing/capabilities` (`PAYMENTS_READ`): the same read, in the Admin envelope with `meta.requestId`. */
@AdminRoute()
@Controller("admin/billing")
export class AdminBillingCapabilityController {
  constructor(
    @Inject(BillingCapabilityService) private readonly capabilities: BillingCapabilityService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get("capabilities")
  async read(@Req() request: AdminHttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (!access) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, "PAYMENTS_READ");
    // Admin convention: every Admin body carries `meta.requestId` (the Admin client requires it).
    return {
      data: await this.capabilities.read(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
