import { Controller, Get, Header, Inject, Param, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../platform/security/auth-surface.js";
import { parseCookies, type BrowserRequest } from "../auth/shared/index.js";
import { AdminAuthService, assertAdminPrincipal } from "../auth/admin/index.js";
import { TraderAuthService } from "../auth/trader/index.js";
import { publicTradingAccountIdSchema } from "../trading/presentation/trading.schemas.js";
import { AccountLifecycleReadService } from "./account-lifecycle-read.service.js";
import { AdminRoute, TraderRoute } from "../../platform/security/route-audience.js";

const batchQuerySchema = z
  .object({
    accountId: z
      .union([publicTradingAccountIdSchema, z.array(publicTradingAccountIdSchema).min(1).max(100)])
      .transform((value) => (typeof value === "string" ? [value] : value))
      .refine((value) => new Set(value).size === value.length),
  })
  .strict();
interface Request extends BrowserRequest {
  readonly requestId?: string;
}
const envelope = (request: Request, data: unknown) => ({
  data,
  meta: { requestId: request.requestId ?? "unknown" },
});

@TraderRoute()
@Controller("trading")
export class TraderAccountLifecycleReadController {
  constructor(
    @Inject(AccountLifecycleReadService) private readonly reads: AccountLifecycleReadService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
  ) {}
  private async principal(request: Request) {
    const token = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (!token) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(token);
    if (principal.surface !== "TRADER") throw new Error("AUTHENTICATION_REQUIRED");
    return principal;
  }
  @Get("accounts/:accountId/lifecycle")
  @Header("cache-control", "no-store")
  async owned(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Req() request: Request,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.reads.readOwned(principal.subjectId, accountId));
  }
  @Get("account-lifecycles")
  @Header("cache-control", "no-store")
  async batch(
    @Query(new ZodValidationPipe(batchQuerySchema)) query: z.infer<typeof batchQuerySchema>,
    @Req() request: Request,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.reads.readOwnedMany(principal.subjectId, query.accountId));
  }
}

@AdminRoute()
@Controller("admin/accounts")
export class AdminAccountLifecycleReadController {
  constructor(
    @Inject(AccountLifecycleReadService) private readonly reads: AccountLifecycleReadService,
    @Inject(AdminAuthService) private readonly auth: AdminAuthService,
  ) {}
  @Get(":id/lifecycle")
  @Header("cache-control", "no-store")
  async detail(
    @Param("id", new ZodValidationPipe(z.string().uuid())) id: string,
    @Req() request: Request,
  ) {
    const token = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (!token) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(token);
    assertAdminPrincipal(principal);
    await this.auth.authorize(principal, "ACCOUNT_OPERATIONS_READ");
    return envelope(request, await this.reads.readAdmin(id));
  }
}
