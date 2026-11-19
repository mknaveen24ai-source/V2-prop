import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { SupportWorkspaceService } from "../application/support-workspace.service.js";
import {
  createTraderTicketSchema,
  messageSchema,
  optionalReasonSchema,
  traderTicketFiltersSchema,
  type CreateTraderTicketRequest,
  type MessageRequest,
  type OptionalReasonRequest,
  type TraderTicketFilters,
} from "./support.schemas.js";
import { TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@TraderRoute()
@Controller("support")
export class TraderSupportController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(SupportWorkspaceService) private readonly support: SupportWorkspaceService,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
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

  private idempotencyKey(value: string | undefined): string {
    if (value === undefined || value.trim().length === 0)
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return value.trim();
  }

  @Get("tickets")
  async list(
    @Query(new ZodValidationPipe(traderTicketFiltersSchema)) filters: TraderTicketFilters,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.support.listTraderTickets({
        userId: principal.subjectId,
        limit: filters.limit,
        ...(filters.status === undefined ? {} : { status: filters.status }),
        ...(filters.category === undefined ? {} : { category: filters.category }),
        ...(filters.from === undefined ? {} : { from: filters.from }),
        ...(filters.to === undefined ? {} : { to: filters.to }),
      }),
    );
  }

  @Post("tickets")
  async create(
    @Body(new ZodValidationPipe(createTraderTicketSchema)) input: CreateTraderTicketRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.support.createTraderTicket({
        userId: principal.subjectId,
        category: input.category,
        subject: input.subject,
        description: input.description,
        clientMessageId: this.idempotencyKey(idempotencyKey),
      }),
    );
  }

  @Get("tickets/:id")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.support.traderTicket(principal.subjectId, id));
  }

  @Post("tickets/:id/messages")
  async message(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(messageSchema)) input: MessageRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.support.addTraderMessage({
        userId: principal.subjectId,
        ticketId: id,
        clientMessageId: this.idempotencyKey(idempotencyKey),
        body: input.message,
      }),
    );
  }

  @Post("tickets/:id/reopen")
  async reopen(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Body(new ZodValidationPipe(optionalReasonSchema)) input: OptionalReasonRequest,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.support.reopenTraderTicket(principal.subjectId, id, input.reason ?? null),
    );
  }
}
