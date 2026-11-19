import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit, AdminAuditExempt } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import {
  SupportAuthService,
  type SupportPermission,
} from "../../auth/support/support-auth.service.js";
import { SupportWorkspaceService } from "../application/support-workspace.service.js";
import {
  escalationSchema,
  messageSchema,
  optionalReasonSchema,
  supportTicketFiltersSchema,
  supportTicketSearchSchema,
  transferSchema,
  type EscalationRequest,
  type MessageRequest,
  type OptionalReasonRequest,
  type SupportTicketFilters,
  type SupportTicketSearch,
  type TransferRequest,
} from "./support.schemas.js";
import { SupportRoute } from "../../../platform/security/route-audience.js";

const accountLifecyclePageSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(512).optional(),
  })
  .strict();
type AccountLifecyclePage = z.infer<typeof accountLifecyclePageSchema>;

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@SupportRoute()
@Controller("support-agent")
export class SupportAgentController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(SupportWorkspaceService) private readonly support: SupportWorkspaceService,
    @Inject(SupportAuthService) private readonly supportAuth: SupportAuthService,
  ) {}

  private async authorize(request: HttpRequest, permission: SupportPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.SUPPORT.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.supportAuth.authenticate(access);
    await this.supportAuth.authorize(principal, permission);
    return principal;
  }

  private assertMutation(request: HttpRequest): void {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[AUTH_COOKIES.SUPPORT.csrf],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
  }

  private idempotencyKey(value: string | undefined): string {
    if (value === undefined || value.trim().length === 0)
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return value.trim();
  }

  @Get("queues")
  async queues(@Req() request: HttpRequest) {
    const principal = await this.authorize(request, "ticket.list");
    return envelope(request, await this.support.queues(principal.subjectId));
  }

  @Get("tickets")
  async tickets(
    @Query(new ZodValidationPipe(supportTicketFiltersSchema)) filters: SupportTicketFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.authorize(request, "ticket.list");
    const canReadUserContext = await this.supportAuth.hasPermission(principal, "context.user.read");
    if (filters.userId !== undefined && !canReadUserContext) {
      await this.supportAuth.authorize(principal, "context.user.read");
    }
    return envelope(
      request,
      await this.support.listSupportTickets({
        agentId: principal.subjectId,
        limit: filters.limit,
        ...(filters.status === undefined ? {} : { status: [filters.status] }),
        ...(filters.category === undefined ? {} : { category: [filters.category] }),
        ...(filters.priority === undefined ? {} : { priority: [filters.priority] }),
        ...(filters.owner === undefined ? {} : { ownerId: filters.owner }),
        ...(filters.userId === undefined ? {} : { userId: filters.userId }),
        ...(filters.from === undefined ? {} : { from: filters.from }),
        ...(filters.to === undefined ? {} : { to: filters.to }),
        canReadUserContext,
      }),
    );
  }

  @Post("tickets/search")
  @AdminAuditExempt(
    "Read-only ticket search carried as POST for the query body; it changes no state.",
  )
  async search(
    @Body(new ZodValidationPipe(supportTicketSearchSchema)) input: SupportTicketSearch,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.list");
    const canReadUserContext = await this.supportAuth.hasPermission(principal, "context.user.read");
    if (input.userId !== undefined && !canReadUserContext) {
      await this.supportAuth.authorize(principal, "context.user.read");
    }
    return envelope(
      request,
      await this.support.listSupportTickets({
        agentId: principal.subjectId,
        limit: input.limit,
        ...(input.query === undefined ? {} : { query: input.query }),
        ...(input.status === undefined ? {} : { status: input.status }),
        ...(input.category === undefined ? {} : { category: input.category }),
        ...(input.priority === undefined ? {} : { priority: input.priority }),
        ...(input.ownerId === undefined ? {} : { ownerId: input.ownerId }),
        ...(input.userId === undefined ? {} : { userId: input.userId }),
        ...(input.from === undefined ? {} : { from: input.from }),
        ...(input.to === undefined ? {} : { to: input.to }),
        canReadUserContext,
      }),
    );
  }

  @Get("tickets/:id")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.authorize(request, "ticket.read");
    const canReadUserContext = await this.supportAuth.hasPermission(principal, "context.user.read");
    return envelope(
      request,
      await this.support.supportTicket(principal.subjectId, id, canReadUserContext),
    );
  }

  /** Safe lifecycle context page (read-only); `null` without `context.user.read`. */
  @Get("tickets/:id/account-lifecycles")
  async accountLifecycles(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Query(new ZodValidationPipe(accountLifecyclePageSchema)) query: AccountLifecyclePage,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.authorize(request, "ticket.read");
    const canReadUserContext = await this.supportAuth.hasPermission(principal, "context.user.read");
    return envelope(
      request,
      await this.support.supportAccountLifecycles(principal.subjectId, id, canReadUserContext, {
        limit: query.limit,
        cursor: query.cursor ?? null,
      }),
    );
  }

  @Post("tickets/:id/claim")
  @AdminAudit({ action: "SUPPORT_TICKET_CLAIM", targetType: "SUPPORT_TICKET", targetParam: "id" })
  async claim(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(z.object({}).strict())) _input: Record<string, never>,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.claim");
    return envelope(request, await this.support.claim(principal.subjectId, id));
  }

  @Post("tickets/:id/release")
  @AdminAudit({ action: "SUPPORT_TICKET_RELEASE", targetType: "SUPPORT_TICKET", targetParam: "id" })
  async release(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(optionalReasonSchema)) input: OptionalReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.release");
    return envelope(
      request,
      await this.support.release(principal.subjectId, id, input.reason ?? null),
    );
  }

  @Post("tickets/:id/transfer")
  @AdminAudit({
    action: "SUPPORT_TICKET_CHANGE_OWNER",
    targetType: "SUPPORT_TICKET",
    targetParam: "id",
  })
  async transfer(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(transferSchema)) input: TransferRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const permission: SupportPermission =
      input.action === "REASSIGN"
        ? "support.supervisor.reassign_any"
        : input.action === "OVERRIDE"
          ? "support.supervisor.override_owner"
          : "ticket.transfer_allowed";
    const principal = await this.authorize(request, permission);
    return envelope(
      request,
      await this.support.changeOwner({
        agentId: principal.subjectId,
        ticketId: id,
        toAgentId: input.toAgentId,
        action: input.action,
        reason: input.reason ?? null,
      }),
    );
  }

  @Post("tickets/:id/messages")
  @AdminAudit({ action: "SUPPORT_TICKET_REPLY", targetType: "SUPPORT_TICKET", targetParam: "id" })
  async message(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(messageSchema)) input: MessageRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.reply");
    return envelope(
      request,
      await this.support.addSupportMessage({
        agentId: principal.subjectId,
        ticketId: id,
        clientMessageId: this.idempotencyKey(idempotencyKey),
        body: input.message,
        internal: false,
      }),
    );
  }

  @Post("tickets/:id/internal-notes")
  @AdminAudit({
    action: "SUPPORT_TICKET_INTERNAL_NOTE",
    targetType: "SUPPORT_TICKET",
    targetParam: "id",
  })
  async internalNote(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(messageSchema)) input: MessageRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.internal_note");
    return envelope(
      request,
      await this.support.addSupportMessage({
        agentId: principal.subjectId,
        ticketId: id,
        clientMessageId: this.idempotencyKey(idempotencyKey),
        body: input.message,
        internal: true,
      }),
    );
  }

  @Post("tickets/:id/escalate")
  @AdminAudit({
    action: "SUPPORT_TICKET_ESCALATE",
    targetType: "SUPPORT_TICKET",
    targetParam: "id",
  })
  async escalate(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(escalationSchema)) input: EscalationRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.escalate");
    return envelope(
      request,
      await this.support.escalate(principal.subjectId, id, input.reason, input.summary),
    );
  }

  @Post("tickets/:id/resolve")
  @AdminAudit({ action: "SUPPORT_TICKET_RESOLVE", targetType: "SUPPORT_TICKET", targetParam: "id" })
  async resolve(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(optionalReasonSchema)) input: OptionalReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.resolve");
    return envelope(
      request,
      await this.support.resolve(principal.subjectId, id, input.reason ?? null),
    );
  }

  @Post("tickets/:id/reopen")
  @AdminAudit({ action: "SUPPORT_TICKET_REOPEN", targetType: "SUPPORT_TICKET", targetParam: "id" })
  async reopen(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(optionalReasonSchema)) input: OptionalReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.authorize(request, "ticket.reopen");
    return envelope(
      request,
      await this.support.reopenSupportTicket(principal.subjectId, id, input.reason ?? null),
    );
  }
}
