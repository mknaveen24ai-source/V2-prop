import { Controller, Get, Req } from "@nestjs/common";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { AdminAuthService, assertAdminPrincipal } from "../../auth/admin/index.js";
import { parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { DrizzleBundleAdministration } from "../infrastructure/index.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@AdminRoute()
@Controller("admin/bundles")
export class AdminBundleApiController {
  constructor(
    private readonly bundles: DrizzleBundleAdministration,
    private readonly adminAuth: AdminAuthService,
  ) {}

  @Get()
  async list(@Req() request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.adminAuth.authorize(principal, "BUNDLES_READ");
    return { data: await this.bundles.list(), meta: { requestId: request.requestId ?? "unknown" } };
  }
}
