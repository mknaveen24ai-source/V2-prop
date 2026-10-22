import { Body, Controller, Delete, Get, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  clearCsrf,
  cookieOptions,
  headerValue,
  issueCsrf,
  parseCookies,
  type BrowserRequest,
  type BrowserResponse,
} from "../shared/index.js";
import {
  adminLoginSchema,
  adminReauthSchema,
  adminSecondFactorSchema,
  type AdminLoginInput,
  type AdminReauthInput,
  type AdminSecondFactorInput,
} from "./admin-auth.schemas.js";
import { AdminAuthService } from "./admin-auth.service.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown): Readonly<Record<string, unknown>> {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@Controller("admin/auth")
export class AdminAuthController {
  private readonly config = loadApiConfig();

  constructor(@Inject(AdminAuthService) private readonly auth: AdminAuthService) {}

  private assertMutation(request: HttpRequest): void {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
  }

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
  }

  private setSession(
    response: BrowserResponse,
    session: Awaited<ReturnType<AdminAuthService["verifySecondFactor"]>>,
  ): void {
    response.cookie(
      AUTH_COOKIES.ADMIN.access,
      session.accessToken,
      cookieOptions(this.config.cookies.secure, session.expiresIn),
    );
    response.cookie(
      AUTH_COOKIES.ADMIN.refresh,
      session.refreshCredential,
      cookieOptions(this.config.cookies.secure, this.config.auth.admin.sessionTtlSeconds),
    );
    response.clearCookie(AUTH_COOKIES.ADMIN.preauth, cookieOptions(this.config.cookies.secure, 0));
    issueCsrf(response, this.config.cookies.csrfCookieName, this.config.cookies.secure);
  }

  private clearSession(response: BrowserResponse): void {
    const options = cookieOptions(this.config.cookies.secure, 0);
    response.clearCookie(AUTH_COOKIES.ADMIN.access, options);
    response.clearCookie(AUTH_COOKIES.ADMIN.refresh, options);
    response.clearCookie(AUTH_COOKIES.ADMIN.preauth, options);
    clearCsrf(response, this.config.cookies.csrfCookieName, this.config.cookies.secure);
  }

  @Post("login")
  async login(
    @Body(new ZodValidationPipe(adminLoginSchema)) input: AdminLoginInput,
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    await this.auth.rateLimit("login", request.ip ?? "unknown", input.email.toLowerCase());
    const challenge = await this.auth.login(input);
    if (challenge.adminId === this.config.auth.admin.localPasswordOnlyAdminId) {
      const session = await this.auth.completeLocalPasswordLogin(challenge.preauthCredential);
      this.setSession(response, session);
      return envelope(request, { twoFactorRequired: false, authenticated: true });
    }
    response.cookie(
      AUTH_COOKIES.ADMIN.preauth,
      challenge.preauthCredential,
      cookieOptions(this.config.cookies.secure, this.config.auth.admin.preauthTtlSeconds),
    );
    issueCsrf(response, this.config.cookies.csrfCookieName, this.config.cookies.secure);
    return envelope(request, {
      twoFactorRequired: challenge.twoFactorRequired,
      challengeExpiresAt: challenge.challengeExpiresAt,
    });
  }

  @Post("verify-2fa")
  async verifySecondFactor(
    @Body(new ZodValidationPipe(adminSecondFactorSchema)) input: AdminSecondFactorInput,
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    this.assertMutation(request);
    const credential = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.preauth];
    if (credential === undefined) throw new Error("ADMIN_PREAUTH_INVALID");
    await this.auth.rateLimit("verify-2fa", request.ip ?? "unknown", credential);
    const session = await this.auth.verifySecondFactor(credential, input);
    this.setSession(response, session);
    return envelope(request, { authenticated: true });
  }

  @Post("refresh")
  async refresh(
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    const credential = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.refresh];
    if (credential === undefined) throw new Error("ADMIN_REFRESH_INVALID");
    this.assertMutation(request);
    await this.auth.rateLimit("refresh", request.ip ?? "unknown", credential);
    const session = await this.auth.refresh(credential);
    this.setSession(response, session);
    return envelope(request, { refreshed: true });
  }

  @Post("logout")
  async logout(@Req() request: HttpRequest, @Res({ passthrough: true }) response: BrowserResponse) {
    this.assertMutation(request);
    await this.auth.logout(await this.principal(request));
    this.clearSession(response);
    return envelope(request, { loggedOut: true });
  }

  @Post("logout-all")
  async logoutAll(
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    this.assertMutation(request);
    await this.auth.logoutAll(await this.principal(request));
    this.clearSession(response);
    return envelope(request, { loggedOut: true });
  }

  @Get("sessions")
  async sessions(@Req() request: HttpRequest) {
    return envelope(request, await this.auth.listSessions(await this.principal(request)));
  }

  @Delete("sessions/:sessionId")
  async revokeSession(
    @Param("sessionId", new ZodValidationPipe(z.string().uuid())) sessionId: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.auth.revokeSession(await this.principal(request), sessionId);
    return envelope(request, { revoked: true });
  }

  @Post("reauth")
  async reauthenticate(
    @Body(new ZodValidationPipe(adminReauthSchema)) input: AdminReauthInput,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.auth.rateLimit(
      "reauth",
      request.ip ?? "unknown",
      principal.subjectId,
      principal.sessionId,
    );
    const result = await this.auth.reauthenticate(principal, input);
    return envelope(request, {
      reauthenticated: true,
      proof: result.proof,
      scope: result.scope,
      expiresAt: result.expiresAt,
    });
  }
}
