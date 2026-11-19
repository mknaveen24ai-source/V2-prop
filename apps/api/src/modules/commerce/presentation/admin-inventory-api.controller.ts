import { Body, Controller, Get, Param, Patch, Post, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { DrizzleInventoryAdministration } from "../infrastructure/index.js";
import {
  createInventoryWindowSchema,
  updateInventoryWindowSchema,
  type CreateInventoryWindowRequest,
  type UpdateInventoryWindowRequest,
} from "./admin-inventory-api.schemas.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@AdminRoute()
@Controller("admin/inventory")
export class AdminInventoryApiController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly inventory: DrizzleInventoryAdministration,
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

  private assertMutation(request: HttpRequest): void {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
  }

  @Get()
  async list(@Req() request: HttpRequest) {
    await this.principal(request, "INVENTORY_READ");
    return {
      data: await this.inventory.list(),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Post("windows")
  @AdminAudit({ action: "INVENTORY_WINDOW_CREATE", targetType: "INVENTORY_WINDOW" })
  async create(
    @Body(new ZodValidationPipe(createInventoryWindowSchema)) input: CreateInventoryWindowRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "INVENTORY_MANAGE");
    return {
      data: await this.inventory.create({
        ...input,
        adminId: principal.subjectId,
        createdAt: new Date(),
      }),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }

  @Patch("windows/:id")
  @AdminAudit({
    action: "INVENTORY_WINDOW_UPDATE",
    targetType: "INVENTORY_WINDOW",
    targetParam: "id",
  })
  async update(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(updateInventoryWindowSchema)) input: UpdateInventoryWindowRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "INVENTORY_MANAGE");
    return {
      data: await this.inventory.update({
        windowId: id,
        expectedVersion: input.expectedVersion,
        reason: input.reason,
        patch: input.patch,
        adminId: principal.subjectId,
        updatedAt: new Date(),
      }),
      meta: { requestId: request.requestId ?? "unknown" },
    };
  }
}
