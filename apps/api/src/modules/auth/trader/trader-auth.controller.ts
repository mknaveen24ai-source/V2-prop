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
  emailSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  tokenSchema,
  type LoginInput,
  type RegisterInput,
  type ResetPasswordInput,
} from "./trader-auth.schemas.js";
import { TraderAuthService, normalizeEmail } from "./trader-auth.service.js";
import { Public, TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown): Readonly<Record<string, unknown>> {
  return Object.freeze({
    data,
    meta: Object.freeze({ requestId: request.requestId ?? "unknown" }),
  });
}

@TraderRoute()
@Controller("auth")
export class TraderAuthController {
  private readonly config = loadApiConfig();

  constructor(@Inject(TraderAuthService) private readonly auth: TraderAuthService) {}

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
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
  }

  private setSession(
    response: BrowserResponse,
    session: Awaited<ReturnType<TraderAuthService["login"]>>,
  ): void {
    response.cookie(
      AUTH_COOKIES.TRADER.access,
      session.accessToken,
      cookieOptions(this.config.cookies.secure, session.expiresIn),
    );
    response.cookie(
      AUTH_COOKIES.TRADER.refresh,
      session.refreshCredential,
      cookieOptions(this.config.cookies.secure, this.config.auth.trader.sessionTtlSeconds),
    );
    issueCsrf(response, this.config.cookies.csrfCookieName, this.config.cookies.secure);
  }

  private clearSession(response: BrowserResponse): void {
    const options = cookieOptions(this.config.cookies.secure, 0);
    response.clearCookie(AUTH_COOKIES.TRADER.access, options);
    response.clearCookie(AUTH_COOKIES.TRADER.refresh, options);
    clearCsrf(response, this.config.cookies.csrfCookieName, this.config.cookies.secure);
  }

  @Public("Visitors create a trader account here; no session exists yet.")
  @Post("register")
  async register(
    @Body(new ZodValidationPipe(registerSchema)) input: RegisterInput,
    @Req() request: HttpRequest,
  ) {
    await this.auth.rateLimitRequest("register", request.ip, normalizeEmail(input.email));
    return envelope(
      request,
      await this.auth.register(input, {
        ip: request.ip,
        userAgent: headerValue(request.headers["user-agent"]),
      }),
    );
  }

  @Public("The emailed one-time verification token proves the request; no session exists yet.")
  @Post("verify-email")
  async verifyEmail(
    @Body(new ZodValidationPipe(tokenSchema)) input: { token: string },
    @Req() request: HttpRequest,
  ) {
    await this.auth.rateLimitRequest("verify-email", request.ip);
    return envelope(request, await this.auth.verifyEmail(input.token));
  }

  @Public("A trader whose email is not verified asks for a new link; no session exists yet.")
  @Post("resend-verification")
  async resendVerification(
    @Body(new ZodValidationPipe(emailSchema)) input: { email: string },
    @Req() request: HttpRequest,
  ) {
    await this.auth.rateLimitRequest(
      "verification-resend",
      request.ip,
      normalizeEmail(input.email),
    );
    return envelope(request, await this.auth.resendVerification(input.email));
  }

  @Public("Trader password login: the handler checks the credentials and issues the session.")
  @Post("login")
  async login(
    @Body(new ZodValidationPipe(loginSchema)) input: LoginInput,
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    await this.auth.rateLimit("login", request.ip ?? "unknown", input.email.toLowerCase());
    const session = await this.auth.login(input, {
      ip: request.ip,
      userAgent: headerValue(request.headers["user-agent"]),
    });
    this.setSession(response, session);
    return envelope(request, { authenticated: true });
  }

  @Public(
    "Runs after the trader access session expired: the handler checks the refresh cookie and CSRF.",
  )
  @Post("refresh")
  async refresh(
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    const credential = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.refresh];
    if (credential === undefined) throw new Error("REFRESH_INVALID");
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

  @Public("A trader who cannot log in asks for a password reset email; no session exists.")
  @Post("forgot-password")
  async forgotPassword(
    @Body(new ZodValidationPipe(emailSchema)) input: { email: string },
    @Req() request: HttpRequest,
  ) {
    await this.auth.rateLimitRequest("forgot-password", request.ip, normalizeEmail(input.email));
    return envelope(request, await this.auth.forgotPassword(input.email));
  }

  @Public("The emailed one-time reset token proves the request; no session exists.")
  @Post("reset-password")
  async resetPassword(
    @Body(new ZodValidationPipe(resetPasswordSchema)) input: ResetPasswordInput,
    @Req() request: HttpRequest,
    @Res({ passthrough: true }) response: BrowserResponse,
  ) {
    await this.auth.rateLimitRequest("reset-password", request.ip);
    const result = await this.auth.resetPassword(input);
    this.clearSession(response);
    return envelope(request, result);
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
}
