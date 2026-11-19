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
import { AdminAudit, AdminAuditExempt } from "../../platform/audit/index.js";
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
import { AdminRoute, Public } from "../../platform/security/route-audience.js";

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

@AdminRoute()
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
  @AdminAudit({ action: "BREAK_GLASS_ACTIVATE", targetType: "BREAK_GLASS_SESSION" })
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
  @AdminAudit({ action: "BREAK_GLASS_REVOKE", targetType: "BREAK_GLASS_SESSION" })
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
  @AdminAudit({ action: "GLOBAL_ORDER_HALT_CHANGE", targetType: "GLOBAL_ORDER_HALT" })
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
  @AdminAuditExempt(
    "Read-only balance preview (no write); the executed adjustment is audited by FORCE_SET_BALANCE.",
  )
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
  @AdminAudit({ action: "FORCE_SET_BALANCE", targetType: "TRADING_ACCOUNT", targetParam: "id" })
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
  @AdminAudit({ action: "ADMIN_USER_CREATE", targetType: "ADMIN_IDENTITY" })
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
  @AdminAudit({
    action: "ADMIN_USER_CHANGE_ACCESS",
    targetType: "ADMIN_IDENTITY",
    targetParam: "id",
  })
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
  @AdminAudit({ action: "ADMIN_USER_DISABLE", targetType: "ADMIN_IDENTITY", targetParam: "id" })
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
  @AdminAudit({ action: "ADMIN_USER_ENABLE", targetType: "ADMIN_IDENTITY", targetParam: "id" })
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
  @AdminAudit({
    action: "ADMIN_USER_REVOKE_SESSIONS",
    targetType: "ADMIN_IDENTITY",
    targetParam: "id",
  })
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

  @Public(
    "An invited admin has no account yet: the handler checks the invitation token and the origin.",
  )
  @Post("invitations/setup")
  @AdminAudit({ action: "ADMIN_INVITATION_TOTP_ENROLLMENT_START", targetType: "ADMIN_INVITATION" })
  async setupInvitation(
    @Body(new ZodValidationPipe(invitationSetupSchema)) input: InvitationSetupInput,
    @Req() request: HttpRequest,
  ) {
    assertAllowedOrigin(headerValue(request.headers["origin"]), this.config.corsAllowedOrigins);
    return envelope(request, await this.governance.setupInvitation(input));
  }

  @Public(
    "An invited admin has no account yet: the handler checks the invitation token and the origin.",
  )
  @Post("invitations/complete")
  @AdminAudit({ action: "ADMIN_INVITATION_COMPLETE", targetType: "ADMIN_INVITATION" })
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
  @AdminAudit({ action: "GOVERNANCE_REQUEST", targetType: "GOVERNANCE_REQUEST" })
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
  @AdminAudit({ action: "GOVERNANCE_DECIDE", targetType: "GOVERNANCE_REQUEST", targetParam: "id" })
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
