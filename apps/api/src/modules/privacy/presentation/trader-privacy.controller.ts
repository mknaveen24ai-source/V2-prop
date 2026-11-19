import { Body, Controller, Get, Header, Param, Post, Req, StreamableFile } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { PrivacyService } from "../infrastructure/privacy.service.js";
import {
  requestErasureSchema,
  requestExportSchema,
  type RequestErasure,
  type RequestExport,
} from "./privacy-api.schemas.js";
import { TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return { data, meta: { requestId: request.requestId ?? "unknown" } };
}

/**
 * L-02: the trader's own data-subject requests. The route root `/privacy/` stays reachable while
 * a re-acceptance of the legal documents is pending (the policy guard allowlists it), so a trader
 * can always export or ask for erasure.
 */
@TraderRoute()
@Controller("privacy")
export class TraderPrivacyController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly privacy: PrivacyService,
    private readonly traderAuth: TraderAuthService,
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

  private async reauthenticate(
    request: HttpRequest,
    principal: { subjectId: string; sessionId: string },
    password: string,
  ): Promise<void> {
    const verified = await this.traderAuth.verifyPasswordReentry(principal.subjectId, password, {
      ip: request.ip,
      sessionId: principal.sessionId,
    });
    if (!verified) throw new Error("PRIVACY_PASSWORD_REENTRY_REQUIRED");
  }

  private context(request: HttpRequest, sessionId: string) {
    return {
      ip: request.ip,
      userAgent: headerValue(request.headers["user-agent"]),
      sessionId,
    };
  }

  @Get("exports")
  async exports(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.privacy.listExports(principal.subjectId));
  }

  @Post("exports")
  async requestExport(
    @Body(new ZodValidationPipe(requestExportSchema)) input: RequestExport,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.traderAuth.rateLimitRequest("privacy-export", request.ip, principal.subjectId);
    await this.reauthenticate(request, principal, input.password);
    return envelope(
      request,
      await this.privacy.requestExport(
        principal.subjectId,
        this.context(request, principal.sessionId),
      ),
    );
  }

  /** Owner only, before the link expires. The file is decrypted on the way out and never cached. */
  @Get("exports/:exportId/download")
  @Header("cache-control", "no-store")
  async download(
    @Param("exportId", new ZodValidationPipe(z.string().uuid())) exportId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    await this.traderAuth.rateLimitRequest("privacy-download", request.ip, principal.subjectId);
    const file = await this.privacy.downloadExport(
      principal.subjectId,
      exportId,
      this.context(request, principal.sessionId),
    );
    return new StreamableFile(file.bytes, {
      type: "application/zip",
      disposition: `attachment; filename="${file.fileName}"`,
      length: file.bytes.length,
    });
  }

  @Get("erasure")
  async erasure(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.privacy.traderErasureStatus(principal.subjectId));
  }

  @Post("erasure")
  async requestErasure(
    @Body(new ZodValidationPipe(requestErasureSchema)) input: RequestErasure,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.traderAuth.rateLimitRequest("privacy-erasure", request.ip, principal.subjectId);
    await this.reauthenticate(request, principal, input.password);
    const created = await this.privacy.requestErasure({
      userId: principal.subjectId,
      requestedBy: "TRADER",
      note: input.note,
      context: this.context(request, principal.sessionId),
    });
    // The trader sees that it exists and where it stands, not the staff view of it.
    return envelope(request, {
      id: created.id,
      status: created.status,
      requestedAt: created.requestedAt,
    });
  }
}
