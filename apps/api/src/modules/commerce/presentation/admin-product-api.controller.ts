import { Body, Controller, Get, Param, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { DrizzleProductAdministration } from "../infrastructure/index.js";
import {
  publishChallengeRuleSchema,
  type PublishChallengeRuleRequest,
} from "./admin-product-api.schemas.js";
import { postgresUuidSchema } from "./postgres-uuid.schema.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@Controller("admin/products")
export class AdminProductApiController {
  private readonly config = loadApiConfig();
  constructor(
    private readonly products: DrizzleProductAdministration,
    private readonly adminAuth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.adminAuth.authorize(principal, permission);
    return principal;
  }

  @Get()
  async list(@Req() request: HttpRequest) {
    await this.principal(request, "PRODUCTS_READ");
    return {
      data: await this.products.list(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post(":modelId/rules")
  async publish(
    @Param("modelId", new ZodValidationPipe(postgresUuidSchema)) modelId: string,
    @Body(new ZodValidationPipe(publishChallengeRuleSchema)) input: PublishChallengeRuleRequest,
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
    return {
      data: await this.products.publish(modelId, input, principal.subjectId, new Date()),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
