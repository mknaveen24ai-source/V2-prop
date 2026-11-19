import { Body, Controller, Delete, Get, Inject, Param, Post, Query, Req } from "@nestjs/common";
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
import { PolicyService } from "../application/index.js";
import {
  adminPolicyQuerySchema,
  createPolicyDraftSchema,
  publishPolicySchema,
  type AdminPolicyQuery,
  type CreatePolicyDraftRequest,
  type PublishPolicyRequest,
} from "./policy-api.schemas.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return { data, meta: { requestId: request.requestId ?? "unknown" } };
}

const idSchema = z.string().uuid();

@AdminRoute()
@Controller("admin/policies")
export class AdminPolicyApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(PolicyService) private readonly policies: PolicyService,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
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
  async list(
    @Query(new ZodValidationPipe(adminPolicyQuerySchema)) query: AdminPolicyQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "POLICIES_MANAGE");
    return envelope(request, await this.policies.adminList(query.type));
  }

  @Get(":id")
  async detail(
    @Param("id", new ZodValidationPipe(idSchema)) id: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "POLICIES_MANAGE");
    return envelope(request, await this.policies.adminGet(id));
  }

  @Post()
  @AdminAudit({ action: "POLICY_DRAFT_CREATE", targetType: "POLICY_DOCUMENT" })
  async createDraft(
    @Body(new ZodValidationPipe(createPolicyDraftSchema)) input: CreatePolicyDraftRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "POLICIES_MANAGE");
    return envelope(
      request,
      await this.policies.createDraft({ ...input, adminId: principal.subjectId }),
    );
  }

  @Delete(":id")
  @AdminAudit({ action: "POLICY_DRAFT_DISCARD", targetType: "POLICY_DOCUMENT", targetParam: "id" })
  async discard(
    @Param("id", new ZodValidationPipe(idSchema)) id: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.principal(request, "POLICIES_MANAGE");
    return envelope(request, await this.policies.discardDraft(id));
  }

  @Post(":id/publish")
  @AdminAudit({ action: "POLICY_PUBLISH", targetType: "POLICY_DOCUMENT", targetParam: "id" })
  async publish(
    @Param("id", new ZodValidationPipe(idSchema)) id: string,
    @Body(new ZodValidationPipe(publishPolicySchema)) input: PublishPolicyRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.principal(request, "POLICIES_MANAGE");
    return envelope(request, await this.policies.publish({ id, effectiveAt: input.effectiveAt }));
  }
}
