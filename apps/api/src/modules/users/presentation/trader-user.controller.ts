import { Body, Controller, Get, Inject, Patch, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { UserApiService } from "../application/user-api.service.js";
import { updateProfileSchema, type UpdateProfileRequest } from "./user-api.schemas.js";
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
@Controller("me")
export class TraderUserController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(UserApiService) private readonly users: UserApiService,
    @Inject(TraderAuthService) private readonly traderAuth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.traderAuth.authenticate(access);
  }

  @Get()
  async me(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.users.me(principal.subjectId));
  }

  @Get("profile")
  async profile(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.users.profile(principal.subjectId));
  }

  @Patch("profile")
  async updateProfile(
    @Body(new ZodValidationPipe(updateProfileSchema)) input: UpdateProfileRequest,
    @Req() request: HttpRequest,
  ) {
    const cookies = parseCookies(request.headers["cookie"]);
    assertCsrf({
      origin: headerValue(request.headers["origin"]),
      allowedOrigins: this.config.corsAllowedOrigins,
      cookieToken: cookies[this.config.cookies.csrfCookieName],
      headerToken: headerValue(request.headers["x-csrf-token"]),
    });
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.users.updateProfile(principal.subjectId, {
        ...(input.firstName === undefined ? {} : { firstName: input.firstName }),
        ...(input.lastName === undefined ? {} : { lastName: input.lastName }),
        ...(input.countryCode === undefined ? {} : { countryCode: input.countryCode }),
        ...(input.marketingConsent === undefined
          ? {}
          : { marketingConsent: input.marketingConsent }),
      }),
    );
  }

  @Get("security")
  async security(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.users.security(principal.subjectId));
  }
}
