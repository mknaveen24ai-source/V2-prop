import { Body, Controller, Delete, Get, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit, AdminAuditExempt } from "../../../platform/audit/index.js";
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
import { AdminRoute, Public } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown): Readonly<Record<string, unknown>> {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@AdminRoute()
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

  @Public(
    "Admin password login: the handler checks the credentials and issues the pre-auth cookie.",
  )
  @Post("login")
  @AdminAuditExempt(
    "Password step of login: unauthenticated by definition; success and failure are recorded durably in security_events (ADMIN_PASSWORD_VERIFIED / ADMIN_PASSWORD_LOGIN_FAILED).",
  )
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

  @Public(
    "Second-factor step of admin login: the handler checks the pre-auth cookie, CSRF and the code.",
  )
  @Post("verify-2fa")
  @AdminAuditExempt(
    "Second-factor step of login: recorded durably in security_events (ADMIN_TOTP_VERIFIED, ADMIN_RECOVERY_CODE_USED, ADMIN_SECOND_FACTOR_FAILED).",
  )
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

  @Public(
    "Runs after the admin access session expired: the handler checks the refresh cookie and CSRF.",
  )
  @Post("refresh")
  @AdminAuditExempt(
    "Routine refresh-token rotation of the caller's own session; reuse is recorded in security_events (ADMIN_REFRESH_REUSE_DETECTED).",
  )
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
  @AdminAudit({ action: "ADMIN_SESSION_LOGOUT", targetType: "ADMIN_SESSION" })
  async logout(@Req() request: HttpRequest, @Res({ passthrough: true }) response: BrowserResponse) {
    this.assertMutation(request);
    await this.auth.logout(await this.principal(request));
    this.clearSession(response);
    return envelope(request, { loggedOut: true });
  }

  @Post("logout-all")
  @AdminAuditExempt(
    "Revokes the caller's own sessions; recorded in the same transaction as security_events ADMIN_LOGOUT_ALL.",
  )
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
  @AdminAudit({
    action: "ADMIN_SESSION_REVOKE",
    targetType: "ADMIN_SESSION",
    targetParam: "sessionId",
  })
  async revokeSession(
    @Param("sessionId", new ZodValidationPipe(z.string().uuid())) sessionId: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    await this.auth.revokeSession(await this.principal(request), sessionId);
    return envelope(request, { revoked: true });
  }

  @Post("reauth")
  @AdminAuditExempt(
    "Issues a short-lived re-authentication proof (kept in Redis, no database state); success is recorded in security_events (ADMIN_REAUTH_SUCCESS) and every action that consumes a proof is audited.",
  )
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
