import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Inject,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import { InternalServiceGuard } from "../../../platform/security/internal-service.guard.js";
import { loadApiConfig } from "@propfirm/config/server";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { RealtimeTicketService } from "../application/realtime-ticket.service.js";
import { InternalRoute, TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

function internalAuthenticationError(): Error & { code: string } {
  const error = new Error("Internal service authentication failed") as Error & { code: string };
  error.code = "INTERNAL_AUTHENTICATION_FAILED";
  return error;
}

@TraderRoute()
@Controller("realtime")
export class RealtimeAuthController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
    @Inject(RealtimeTicketService) private readonly tickets: RealtimeTicketService,
  ) {}

  @Post("ticket")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async issue(@Req() request: HttpRequest) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const access = cookies[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    await this.auth.rateLimit("realtime-ticket", principal.subjectId, principal.sessionId);
    return envelope(request, await this.tickets.issue(principal));
  }
}

@InternalRoute()
@UseGuards(InternalServiceGuard)
@Controller("internal/realtime/tickets")
export class InternalRealtimeTicketController {
  private readonly config = loadApiConfig();

  constructor(@Inject(RealtimeTicketService) private readonly tickets: RealtimeTicketService) {}

  @Post("consume")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async consume(
    @Body(
      new ZodValidationPipe(z.object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict()),
    )
    input: { ticket: string },
    @Headers("authorization") authorization: string | undefined,
    @Headers("origin") origin: string | undefined,
  ) {
    // Defence in depth: InternalServiceGuard (S-13) authenticates first; keep both rules identical.
    if (
      origin !== undefined ||
      !isInternalServiceAuthorized(authorization, this.config.internal.authSecret)
    ) {
      throw internalAuthenticationError();
    }
    return Object.freeze({ data: await this.tickets.consume(input.ticket) });
  }

  @Post("validate")
  @HttpCode(200)
  @Header("cache-control", "no-store")
  async validate(
    @Body(
      new ZodValidationPipe(
        z
          .object({
            userId: z.string().uuid(),
            sessionId: z.string().uuid(),
            tokenVersion: z
              .string()
              .regex(/^[0-9]+$/)
              .max(20),
          })
          .strict(),
      ),
    )
    input: { userId: string; sessionId: string; tokenVersion: string },
    @Headers("authorization") authorization: string | undefined,
    @Headers("origin") origin: string | undefined,
  ) {
    // Defence in depth: InternalServiceGuard (S-13) authenticates first; keep both rules identical.
    if (
      origin !== undefined ||
      !isInternalServiceAuthorized(authorization, this.config.internal.authSecret)
    ) {
      throw internalAuthenticationError();
    }
    return Object.freeze({ data: await this.tickets.validate(input) });
  }
}
