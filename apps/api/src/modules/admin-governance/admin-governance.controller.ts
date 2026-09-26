import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { assertAllowedOrigin, assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminAuthService, type AdminReauthScope } from "../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  adminListFiltersSchema,
  adminReasonSchema,
  breakGlassActivationSchema,
  globalOrderHaltSchema,
  balancePreviewSchema,
  forceSetBalanceSchema,
  auditFiltersSchema,
  changeAdminAccessSchema,
  createAdminSchema,
  governanceDecisionSchema,
  governanceFiltersSchema,
  governanceRequestSchema,
  invitationCompleteSchema,
  invitationSetupSchema,
  type AdminListFilters,
  type AdminReasonInput,
  type AuditFilters,
  type ChangeAdminAccessInput,
  type CreateAdminInput,
  type GovernanceDecisionInput,
  type GovernanceFilters,
  type GovernanceRequestInput,
  type InvitationCompleteInput,
  type InvitationSetupInput,
} from "./admin-governance.schemas.js";
import { AdminGovernanceService } from "./admin-governance.service.js";
import { AdminBreakGlassService } from "./admin-break-glass.service.js";
import { AdminBalanceService } from "./admin-balance.service.js";
import { AdminPrivilegedActionPolicy } from "./admin-privileged-action.policy.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

const uuid = z.string().uuid();

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@Controller("admin")
export class AdminGovernanceController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(AdminGovernanceService) private readonly governance: AdminGovernanceService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
    @Inject(AdminPrivilegedActionPolicy)
    private readonly privilegedActions: AdminPrivilegedActionPolicy,
    @Inject(AdminBreakGlassService) private readonly breakGlass: AdminBreakGlassService,
    @Inject(AdminBalanceService) private readonly balance: AdminBalanceService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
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

  private async privileged(
    request: HttpRequest,
    proof: string | undefined,
    scope: AdminReauthScope,
    reason: string,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return this.privilegedActions.authorize({
      principal,
      proof,
      scope,
      reason,
      requestId: request.requestId ?? "unknown",
      correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
    });
  }

  @Get("break-glass")
  async breakGlassStatus(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    this.auth.authorizeSuperAdmin(principal);
    return envelope(
      request,
      await this.breakGlass.status({
        actorId: principal.subjectId,
        actorRole: "SUPER_ADMIN",
        sessionId: principal.sessionId,
        requestId: request.requestId ?? "unknown",
        correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
      }),
    );
  }

  @Post("break-glass/activate")
  async activateBreakGlass(
    @Body(new ZodValidationPipe(breakGlassActivationSchema))
    input: z.infer<typeof breakGlassActivationSchema>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(request, proof, "BREAK_GLASS_ACTIVATION", input.reason);
    return envelope(request, await this.breakGlass.activate(context, input.reason));
  }

  @Post("break-glass/revoke")
  async revokeBreakGlass(
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(request, proof, "BREAK_GLASS_ACTION", input.reason);
    return envelope(request, await this.breakGlass.revoke(context, input.reason));
  }

  @Get("break-glass/order-halt")
  async globalOrderHaltStatus(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    this.auth.authorizeSuperAdmin(principal);
    return envelope(request, await this.breakGlass.orderHaltStatus());
  }

  @Post("break-glass/order-halt")
  async changeGlobalOrderHalt(
    @Body(new ZodValidationPipe(globalOrderHaltSchema))
    input: z.infer<typeof globalOrderHaltSchema>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(request, proof, "BREAK_GLASS_ACTION", input.reason);
    await this.breakGlass.requireActive(context);
    return envelope(
      request,
      await this.breakGlass.setOrderHalt(context, {
        halted: input.confirmation === "HALT NEW ORDERS",
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
      }),
    );
  }

  @Post("break-glass/accounts/:id/balance-preview")
  async previewBalance(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(balancePreviewSchema)) input: z.infer<typeof balancePreviewSchema>,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    this.auth.authorizeSuperAdmin(principal);
    const context = {
      actorId: principal.subjectId,
      actorRole: "SUPER_ADMIN" as const,
      sessionId: principal.sessionId,
      requestId: request.requestId ?? "unknown",
      correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
    };
    await this.breakGlass.requireActive(context);
    return envelope(request, await this.balance.preview(id, input.targetBalance));
  }

  @Post("break-glass/accounts/:id/force-balance")
  async forceSetBalance(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(forceSetBalanceSchema))
    input: z.infer<typeof forceSetBalanceSchema>,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(request, proof, "BALANCE_ADJUSTMENT", input.reason);
    const breakGlassId = await this.breakGlass.requireActive(context);
    return envelope(
      request,
      await this.balance.execute(context, breakGlassId, id, {
        targetBalance: input.targetBalance,
        expectedBalance: input.expectedBalance,
        governanceRequestId: input.governanceRequestId,
        reason: input.reason,
        idempotencyKey: input.idempotencyKey,
        ...(input.reference === undefined ? {} : { reference: input.reference }),
      }),
    );
  }

  @Get("audit")
  async audit(
    @Query(new ZodValidationPipe(auditFiltersSchema)) filters: AuditFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.auth.authorize(principal, "AUDIT_READ");
    return envelope(request, await this.governance.listAudit(filters));
  }

  @Get("audit/:id")
  async auditDetail(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.auth.authorize(principal, "AUDIT_READ");
    return envelope(request, await this.governance.auditDetail(id));
  }

  @Get("admin-users")
  async admins(
    @Query(new ZodValidationPipe(adminListFiltersSchema)) filters: AdminListFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    this.auth.authorizeSuperAdmin(principal);
    return envelope(request, await this.governance.listAdmins(filters));
  }

  @Get("admin-users/:id")
  async admin(@Param("id", new ZodValidationPipe(uuid)) id: string, @Req() request: HttpRequest) {
    const principal = await this.principal(request);
    this.auth.authorizeSuperAdmin(principal);
    return envelope(request, await this.governance.adminDetail(id));
  }

  @Post("admin-users")
  async createAdmin(
    @Body(new ZodValidationPipe(createAdminSchema)) input: CreateAdminInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_IDENTITY_MANAGEMENT",
      input.reason,
    );
    return envelope(request, await this.governance.createAdmin(context, input));
  }

  @Patch("admin-users/:id/access")
  async changeAccess(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(changeAdminAccessSchema)) input: ChangeAdminAccessInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_IDENTITY_MANAGEMENT",
      input.reason,
    );
    return envelope(request, await this.governance.changeAccess(context, id, input));
  }

  @Post("admin-users/:id/disable")
  async disable(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_IDENTITY_MANAGEMENT",
      input.reason,
    );
    return envelope(request, await this.governance.disableAdmin(context, id, input));
  }

  @Post("admin-users/:id/enable")
  async enable(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_IDENTITY_MANAGEMENT",
      input.reason,
    );
    return envelope(request, await this.governance.enableAdmin(context, id, input));
  }

  @Post("admin-users/:id/revoke-sessions")
  async revokeSessions(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(adminReasonSchema)) input: AdminReasonInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_IDENTITY_MANAGEMENT",
      input.reason,
    );
    return envelope(request, await this.governance.revokeAdminSessions(context, id, input));
  }

  @Post("invitations/setup")
  async setupInvitation(
    @Body(new ZodValidationPipe(invitationSetupSchema)) input: InvitationSetupInput,
    @Req() request: HttpRequest,
  ) {
    assertAllowedOrigin(headerValue(request.headers["origin"]), this.config.corsAllowedOrigins);
    return envelope(request, await this.governance.setupInvitation(input));
  }

  @Post("invitations/complete")
  async completeInvitation(
    @Body(new ZodValidationPipe(invitationCompleteSchema)) input: InvitationCompleteInput,
    @Req() request: HttpRequest,
  ) {
    assertAllowedOrigin(headerValue(request.headers["origin"]), this.config.corsAllowedOrigins);
    return envelope(request, await this.governance.completeInvitation(input));
  }

  @Get("governance")
  async governanceRequests(
    @Query(new ZodValidationPipe(governanceFiltersSchema)) filters: GovernanceFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.auth.authorize(principal, "GOVERNANCE_READ");
    return envelope(request, await this.governance.listGovernance(filters));
  }

  @Post("governance")
  async requestGovernance(
    @Body(new ZodValidationPipe(governanceRequestSchema)) input: GovernanceRequestInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_GOVERNANCE_DECISION",
      input.reason,
    );
    return envelope(request, await this.governance.requestGovernance(context, input));
  }

  @Post("governance/:id/decision")
  async decideGovernance(
    @Param("id", new ZodValidationPipe(uuid)) id: string,
    @Body(new ZodValidationPipe(governanceDecisionSchema)) input: GovernanceDecisionInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const context = await this.privileged(
      request,
      proof,
      "ADMIN_GOVERNANCE_DECISION",
      input.reason,
    );
    return envelope(request, await this.governance.decideGovernance(context, id, input));
  }
}
