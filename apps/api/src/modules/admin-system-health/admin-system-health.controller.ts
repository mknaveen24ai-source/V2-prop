import { Controller, Get, Req } from "@nestjs/common";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { AdminAuthService } from "../auth/admin/index.js";
import { parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { AdminSystemHealthService } from "./admin-system-health.service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@AdminRoute()
@Controller("admin/system-health")
export class AdminSystemHealthController {
  constructor(
    private readonly health: AdminSystemHealthService,
    private readonly auth: AdminAuthService,
  ) {}

  @Get()
  async read(@Req() request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    await this.auth.authorize(principal, "SYSTEM_HEALTH_READ");
    return {
      data: await this.health.read(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
