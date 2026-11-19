import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../platform/audit/index.js";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES, type SessionPrincipal } from "../../platform/security/auth-surface.js";
import { assertCsrf } from "../../platform/security/origin-csrf.js";
import { AdminPrivilegedActionPolicy } from "../admin-governance/admin-privileged-action.policy.js";
import { AdminAuthService } from "../auth/admin/admin-auth.service.js";
import type { AdminPermission } from "../auth/admin/admin-permissions.js";
import { headerValue, parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import {
  adminActionSchema,
  competitionListQuerySchema,
  correctEntrySchema,
  createTestParticipantSchema,
  createCompetitionSchema,
  disqualifyEntrySchema,
  updateCompetitionSchema,
  type AdminCompetitionAction,
  type CompetitionListQuery,
  type CorrectEntryInput,
  type CreateCompetitionInput,
  type CreateTestParticipantInput,
  type DisqualifyEntryInput,
  type UpdateCompetitionInput,
} from "./competition.schemas.js";
import { CompetitionService } from "./competition.service.js";
import { AdminRoute } from "../../platform/security/route-audience.js";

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
@Controller("admin/competitions")
export class AdminCompetitionsController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly competitions: CompetitionService,
    private readonly auth: AdminAuthService,
    private readonly privilegedActions: AdminPrivilegedActionPolicy,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    await this.auth.authorize(principal, permission);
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

  private context(request: HttpRequest, principal: SessionPrincipal) {
    return Object.freeze({
      adminId: principal.subjectId,
      actorRole: principal.role === "SUPER_ADMIN" ? ("SUPER_ADMIN" as const) : ("ADMIN" as const),
      requestId: request.requestId ?? "unknown",
      correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
    });
  }

  private async privileged(request: HttpRequest, proof: string | undefined, reason: string) {
    this.assertMutation(request);
    const principal = await this.principal(request, "COMPETITIONS_MANAGE");
    await this.privilegedActions.authorize({
      principal,
      proof,
      scope: "COMPETITION_GOVERNANCE",
      reason,
      requestId: request.requestId ?? "unknown",
      correlationId: headerValue(request.headers["x-correlation-id"]) ?? null,
    });
    return principal;
  }

  private async scopedGovernance(request: HttpRequest, proof: string | undefined, reason: string) {
    this.assertMutation(request);
    const principal = await this.principal(request, "COMPETITIONS_MANAGE");
    if (reason.trim().length < 3) throw new Error("ADMIN_REASON_REQUIRED");
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.auth.consumeReauthProof(proof, principal, "COMPETITION_GOVERNANCE");
    return principal;
  }

  @Get()
  async list(
    @Query(new ZodValidationPipe(competitionListQuerySchema)) query: CompetitionListQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "COMPETITIONS_READ");
    return envelope(request, await this.competitions.listForAdmin(query));
  }

  @Post()
  @AdminAudit({ action: "COMPETITION_CREATE", targetType: "COMPETITION" })
  async create(
    @Body(new ZodValidationPipe(createCompetitionSchema)) input: CreateCompetitionInput,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "COMPETITIONS_MANAGE");
    return envelope(
      request,
      await this.competitions.create(input, this.context(request, principal)),
    );
  }

  @Get(":competitionId")
  async detail(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "COMPETITIONS_READ");
    return envelope(request, await this.competitions.detail(competitionId, true));
  }

  @Get(":competitionId/health")
  async health(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "COMPETITIONS_READ");
    return envelope(request, await this.competitions.operationsHealth(competitionId));
  }

  @Patch(":competitionId")
  @AdminAudit({
    action: "COMPETITION_UPDATE",
    targetType: "COMPETITION",
    targetParam: "competitionId",
  })
  async update(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Body(new ZodValidationPipe(updateCompetitionSchema)) input: UpdateCompetitionInput,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "COMPETITIONS_MANAGE");
    return envelope(
      request,
      await this.competitions.update(competitionId, input, this.context(request, principal)),
    );
  }

  @Post(":competitionId/open-registration")
  @AdminAudit({
    action: "COMPETITION_OPEN_REGISTRATION",
    targetType: "COMPETITION",
    targetParam: "competitionId",
  })
  async openRegistration(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Body(new ZodValidationPipe(adminActionSchema)) input: AdminCompetitionAction,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.scopedGovernance(request, proof, input.reason);
    return envelope(
      request,
      await this.competitions.openRegistration(
        competitionId,
        input,
        this.context(request, principal),
      ),
    );
  }

  @Get(":competitionId/participants")
  async participants(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "COMPETITIONS_READ");
    return envelope(request, await this.competitions.participants(competitionId));
  }

  @Post(":competitionId/test-participants")
  @AdminAudit({
    action: "COMPETITION_TEST_PARTICIPANT_CREATE",
    targetType: "COMPETITION",
    targetParam: "competitionId",
  })
  async createTestParticipant(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Body(new ZodValidationPipe(createTestParticipantSchema)) input: CreateTestParticipantInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.privileged(request, proof, input.reason);
    return envelope(
      request,
      await this.competitions.createTestParticipant(
        competitionId,
        input,
        this.context(request, principal),
      ),
    );
  }

  @Get(":competitionId/reconciliation")
  async reconciliation(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "COMPETITIONS_READ");
    return envelope(request, await this.competitions.reconciliationIssues(competitionId));
  }

  @Get(":competitionId/rewards")
  async rewards(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "COMPETITIONS_READ");
    return envelope(request, await this.competitions.rewards(competitionId));
  }

  @Post(":competitionId/cancel")
  @AdminAudit({
    action: "COMPETITION_CANCEL",
    targetType: "COMPETITION",
    targetParam: "competitionId",
  })
  async cancel(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Body(new ZodValidationPipe(adminActionSchema)) input: AdminCompetitionAction,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.privileged(request, proof, input.reason);
    return envelope(
      request,
      await this.competitions.cancel(competitionId, input, this.context(request, principal)),
    );
  }

  @Post(":competitionId/actions/:action")
  @AdminAudit({
    action: "COMPETITION_ACTION",
    targetType: "COMPETITION",
    targetParam: "competitionId",
  })
  async action(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Param(
      "action",
      new ZodValidationPipe(
        z.enum(["START", "END", "FINALIZE", "REBUILD_RANKING", "FULFILL_REWARDS", "RECONCILE"]),
      ),
    )
    action: "START" | "END" | "FINALIZE" | "REBUILD_RANKING" | "FULFILL_REWARDS" | "RECONCILE",
    @Body(new ZodValidationPipe(adminActionSchema)) input: AdminCompetitionAction,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal =
      action === "REBUILD_RANKING" || action === "RECONCILE"
        ? await this.scopedGovernance(request, proof, input.reason)
        : await this.privileged(request, proof, input.reason);
    return envelope(
      request,
      await this.competitions.enqueueAction(
        competitionId,
        action,
        input,
        this.context(request, principal),
      ),
    );
  }

  @Post(":competitionId/entries/:entryId/disqualify")
  @AdminAudit({
    action: "COMPETITION_ENTRY_DISQUALIFY",
    targetType: "COMPETITION_ENTRY",
    targetParam: "entryId",
  })
  async disqualify(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Param("entryId", new ZodValidationPipe(uuid)) entryId: string,
    @Body(new ZodValidationPipe(disqualifyEntrySchema)) input: DisqualifyEntryInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.privileged(request, proof, input.reason);
    return envelope(
      request,
      await this.competitions.disqualify(
        competitionId,
        entryId,
        input,
        this.context(request, principal),
      ),
    );
  }

  @Post(":competitionId/entries/:entryId/correct")
  @AdminAudit({
    action: "COMPETITION_ENTRY_CORRECT",
    targetType: "COMPETITION_ENTRY",
    targetParam: "entryId",
  })
  async correct(
    @Param("competitionId", new ZodValidationPipe(uuid)) competitionId: string,
    @Param("entryId", new ZodValidationPipe(uuid)) entryId: string,
    @Body(new ZodValidationPipe(correctEntrySchema)) input: CorrectEntryInput,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.privileged(request, proof, input.reason);
    return envelope(
      request,
      await this.competitions.correct(
        competitionId,
        entryId,
        input,
        this.context(request, principal),
      ),
    );
  }
}
