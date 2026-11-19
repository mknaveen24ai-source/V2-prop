import { Controller, Get, Inject, Query, Req } from "@nestjs/common";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { AdminAuthService } from "../auth/admin/index.js";
import { parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  adminAuditEventFiltersSchema,
  type AdminAuditEventFilters,
} from "./admin-audit-events.schemas.js";
import { AdminAuditEventsService } from "./admin-audit-events.service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

/** Read-only administrative audit trail. Requires the AUDIT_READ permission; there is no write,
 * edit or delete surface, and the table itself refuses UPDATE, DELETE and TRUNCATE. */
@AdminRoute()
@Controller("admin/audit-events")
export class AdminAuditEventsController {
  constructor(
    @Inject(AdminAuditEventsService) private readonly events: AdminAuditEventsService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(adminAuditEventFiltersSchema)) filters: AdminAuditEventFilters,
    @Req() request: HttpRequest,
  ) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    await this.auth.authorize(principal, "AUDIT_READ");
    return Object.freeze({
      data: await this.events.list(filters),
      meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
    });
  }
}
