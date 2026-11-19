import { Controller, Get, Header, Inject, Param, Query, Req } from "@nestjs/common";
import {
  adminTradeHistoryQuerySchema,
  type AdminTradeHistoryQuery,
} from "@propfirm/contracts/admin-operations";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import {
  AdminPhaseHistoryReadService,
  type AdminHistoryAccess,
} from "../application/admin-phase-history-read.service.js";
import { AdminRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

const uuid = new ZodValidationPipe(z.string().uuid());
const phaseNumber = new ZodValidationPipe(z.coerce.number().int().min(1).max(4));
const historyQuery = new ZodValidationPipe(adminTradeHistoryQuerySchema);

/**
 * Admin evaluation journey, phase/attempt workspace and cursor-paged trade history (design 4.2).
 * Read-only: no write, no sweep, no refresh. The route permission is checked first; sections that
 * need a further capability (ACCOUNT_OPERATIONS_READ, CHALLENGE_REVIEW_READ, AUDIT_READ) are
 * returned only when the caller holds it, so navigation never broadens access.
 */
@AdminRoute()
@Controller("admin")
export class AdminPhaseHistoryController {
  constructor(
    @Inject(AdminPhaseHistoryReadService) private readonly reads: AdminPhaseHistoryReadService,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.adminAuth.authorize(principal, permission);
    return principal;
  }

  private async holds(
    principal: Awaited<ReturnType<AdminPhaseHistoryController["principal"]>>,
    permission: AdminPermission,
  ): Promise<boolean> {
    try {
      await this.adminAuth.authorize(principal, permission);
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code === "ADMIN_PERMISSION_DENIED") return false;
      throw error;
    }
  }

  private async access(
    principal: Awaited<ReturnType<AdminPhaseHistoryController["principal"]>>,
  ): Promise<AdminHistoryAccess> {
    const [accountOperations, challengeReview, audit] = await Promise.all([
      this.holds(principal, "ACCOUNT_OPERATIONS_READ"),
      this.holds(principal, "CHALLENGE_REVIEW_READ"),
      this.holds(principal, "AUDIT_READ"),
    ]);
    return { accountOperations, challengeReview, audit };
  }

  private envelope(request: HttpRequest, data: unknown) {
    return { data, meta: { requestId: request.requestId ?? "unknown" } };
  }

  @Get("traders/:traderId/evaluations/:challengeId")
  @Header("cache-control", "no-store")
  async journey(
    @Param("traderId", uuid) traderId: string,
    @Param("challengeId", uuid) challengeId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request, "TRADER_360_READ");
    return this.envelope(
      request,
      await this.reads.journey(traderId, challengeId, await this.access(principal)),
    );
  }

  @Get("traders/:traderId/evaluations/:challengeId/phases/:phaseNumber/attempts/:attemptId")
  @Header("cache-control", "no-store")
  async workspace(
    @Param("traderId", uuid) traderId: string,
    @Param("challengeId", uuid) challengeId: string,
    @Param("phaseNumber", phaseNumber) phase: number,
    @Param("attemptId", uuid) attemptId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request, "TRADER_360_READ");
    return this.envelope(
      request,
      await this.reads.workspace(
        { traderId, challengeId, phaseNumber: phase, attemptId },
        await this.access(principal),
      ),
    );
  }

  /** Trader scope needs TRADER_360_READ and ACCOUNT_OPERATIONS_READ: it exposes account evidence. */
  @Get("traders/:traderId/trade-history")
  @Header("cache-control", "no-store")
  async traderHistory(
    @Param("traderId", uuid) traderId: string,
    @Query(historyQuery) query: AdminTradeHistoryQuery,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request, "TRADER_360_READ");
    await this.adminAuth.authorize(principal, "ACCOUNT_OPERATIONS_READ");
    return this.envelope(request, await this.reads.traderTradeHistory(traderId, query));
  }

  @Get("accounts/:accountId/trade-history")
  @Header("cache-control", "no-store")
  async accountHistory(
    @Param("accountId", uuid) accountId: string,
    @Query(historyQuery) query: AdminTradeHistoryQuery,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "ACCOUNT_OPERATIONS_READ");
    return this.envelope(request, await this.reads.accountTradeHistory(accountId, query));
  }
}
