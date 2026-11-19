import { Body, Controller, Get, Headers, Inject, Param, Post, Query, Req } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { AdminAudit } from "../../../platform/audit/index.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import {
  AdminAuthService,
  assertAdminPrincipal,
  assertSuperAdmin,
  type AdminPermission,
} from "../../auth/admin/index.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { FraudScanService } from "../../fraud/index.js";
import { PayoutProceedService } from "../application/payout-proceed-service.js";
import {
  DrizzleCompetitionPrizePayoutService,
  DrizzleUniversalPayoutService,
} from "../infrastructure/index.js";
import {
  markPayoutPaidSchema,
  payoutEligibilityQuerySchema,
  payoutTransitionSchema,
  payoutProceedSchema,
  requestCompetitionPrizePayoutSchema,
  requestUniversalPayoutSchema,
  type MarkPayoutPaidRequest,
  type PayoutEligibilityQuery,
  type PayoutTransitionRequest,
  type PayoutProceedRequest,
  type RequestCompetitionPrizePayout,
  type RequestUniversalPayout,
} from "./payout-api.schemas.js";
import { AdminRoute, TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

function envelope(request: HttpRequest, data: unknown) {
  return { data, meta: { requestId: request.requestId ?? "unknown" } };
}

function assertIdempotencyKey(value: string | undefined): string {
  if (value === undefined || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) {
    throw new Error("IDEMPOTENCY_KEY_REQUIRED");
  }
  return value;
}

@TraderRoute()
@Controller("payouts")
export class TraderPayoutApiController {
  private readonly config = loadApiConfig();

  constructor(
    private readonly payouts: DrizzleUniversalPayoutService,
    private readonly competitionPrizes: DrizzleCompetitionPrizePayoutService,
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

  @Get("eligibility")
  async eligibility(
    @Query(new ZodValidationPipe(payoutEligibilityQuerySchema)) query: PayoutEligibilityQuery,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.payouts.eligibility(principal.subjectId, query.fundedAccountId, new Date()),
    );
  }

  @Get()
  async history(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.payouts.listForTrader(principal.subjectId));
  }

  @Get("competition-prizes")
  async competitionPrizeHistory(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.competitionPrizes.listForTrader(principal.subjectId));
  }

  @Post("competition-prizes")
  async createCompetitionPrizePayout(
    @Body(new ZodValidationPipe(requestCompetitionPrizePayoutSchema))
    input: RequestCompetitionPrizePayout,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.traderAuth.rateLimitRequest("payout-request", request.ip, principal.subjectId);
    const passwordReentryVerified = await this.traderAuth.verifyPasswordReentry(
      principal.subjectId,
      input.password,
      { ip: request.ip, sessionId: principal.sessionId },
    );
    return envelope(
      request,
      await this.competitionPrizes.request({
        userId: principal.subjectId,
        awardId: input.awardId,
        destination: input.destination,
        idempotencyKey: assertIdempotencyKey(idempotencyKey),
        passwordReentryVerified,
        requestedAt: new Date(),
        clientIp: request.ip,
      }),
    );
  }

  @Post()
  async create(
    @Body(new ZodValidationPipe(requestUniversalPayoutSchema)) input: RequestUniversalPayout,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    await this.traderAuth.rateLimitRequest("payout-request", request.ip, principal.subjectId);
    const passwordReentryVerified = await this.traderAuth.verifyPasswordReentry(
      principal.subjectId,
      input.password,
      { ip: request.ip, sessionId: principal.sessionId },
    );
    return envelope(
      request,
      await this.payouts.request({
        userId: principal.subjectId,
        fundedAccountId: input.fundedAccountId,
        requestedAmount: input.requestedAmount,
        destination: input.destination,
        idempotencyKey: assertIdempotencyKey(idempotencyKey),
        passwordReentryVerified,
        requestedAt: new Date(),
        clientIp: request.ip,
      }),
    );
  }
}

@AdminRoute()
@Controller("admin/payouts")
export class AdminPayoutApiController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(DrizzleUniversalPayoutService) private readonly payouts: DrizzleUniversalPayoutService,
    @Inject(DrizzleCompetitionPrizePayoutService)
    private readonly competitionPrizes: DrizzleCompetitionPrizePayoutService,
    @Inject(AdminAuthService) private readonly adminAuth: AdminAuthService,
    @Inject(FraudScanService) private readonly fraudScan: FraudScanService,
    @Inject(PayoutProceedService) private readonly payoutProceed: PayoutProceedService,
  ) {}

  private async principal(request: HttpRequest, permission: AdminPermission) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.ADMIN.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.adminAuth.authenticate(access);
    assertAdminPrincipal(principal);
    await this.adminAuth.authorize(principal, permission);
    return principal;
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

  @Get()
  async queue(@Req() request: HttpRequest) {
    await this.principal(request, "PAYOUTS_READ");
    return envelope(request, await this.payouts.adminQueue());
  }

  @Get("competition-prizes")
  async competitionPrizeQueue(@Req() request: HttpRequest) {
    await this.principal(request, "PAYOUTS_READ");
    return envelope(request, await this.competitionPrizes.adminQueue());
  }

  @Get(":payoutId/proceed-preview")
  async proceedPreview(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Req() request: HttpRequest,
  ) {
    await this.principal(request, "PAYOUTS_READ");
    return envelope(request, await this.payoutProceed.preview(payoutId));
  }

  @Post(":payoutId/proceed")
  @AdminAudit({ action: "PAYOUT_PROCEED", targetType: "PAYOUT", targetParam: "payoutId" })
  async proceed(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Body(new ZodValidationPipe(payoutProceedSchema)) input: PayoutProceedRequest,
    @Headers("idempotency-key") key: string | undefined,
    @Headers("x-admin-reauth-proof") proof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYOUTS_PROCEED");
    await this.adminAuth.rateLimit("payout-proceed", principal.subjectId);
    const idempotencyKey = assertIdempotencyKey(key);
    if (proof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.adminAuth.consumeReauthProof(proof, principal, "PAYOUT_PROCEED");
    return envelope(
      request,
      await this.payoutProceed.proceed({
        payoutId,
        adminId: principal.subjectId,
        idempotencyKey,
        expectedPayoutVersion: BigInt(input.expectedPayoutVersion),
        expectedLifecycleVersion: BigInt(input.expectedLifecycleVersion),
        reason: input.reason,
      }),
    );
  }

  @Post("competition-prizes/:payoutId/transition")
  @AdminAudit({
    action: "COMPETITION_PRIZE_PAYOUT_TRANSITION",
    targetType: "PAYOUT",
    targetParam: "payoutId",
  })
  async transitionCompetitionPrize(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Body(new ZodValidationPipe(payoutTransitionSchema)) input: PayoutTransitionRequest,
    @Headers("x-admin-reauth-proof") reauthProof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYOUTS_MANAGE");
    if (input.action === "MARK_PROCESSING") assertSuperAdmin(principal);
    if (input.action === "APPROVE" || input.action === "MARK_PROCESSING") {
      if (reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
      await this.adminAuth.consumeReauthProof(reauthProof, principal, "PAYOUT_PROVIDER_SEND");
    }
    // F-01/F-02: flags exist before the release gate runs (fails closed when the scan cannot run).
    if (input.action === "APPROVE" || input.action === "MARK_PROCESSING")
      await this.fraudScan.scanForPayout(payoutId);
    return envelope(
      request,
      await this.competitionPrizes.transition({
        payoutId,
        expectedVersion: BigInt(input.expectedVersion),
        adminId: principal.subjectId,
        action: input.action,
        reason: input.reason,
        at: new Date(),
      }),
    );
  }

  @Post("competition-prizes/:payoutId/paid")
  @AdminAudit({
    action: "COMPETITION_PRIZE_PAYOUT_MARK_PAID",
    targetType: "PAYOUT",
    targetParam: "payoutId",
  })
  async competitionPrizePaid(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Body(new ZodValidationPipe(markPayoutPaidSchema)) input: MarkPayoutPaidRequest,
    @Headers("x-admin-reauth-proof") reauthProof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYOUTS_MANAGE");
    assertSuperAdmin(principal);
    if (reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.adminAuth.consumeReauthProof(reauthProof, principal, "PAYOUT_MARK_PAID");
    await this.fraudScan.scanForPayout(payoutId);
    return envelope(
      request,
      await this.competitionPrizes.markPaid({
        payoutId,
        expectedVersion: BigInt(input.expectedVersion),
        adminId: principal.subjectId,
        provider: input.provider,
        providerReference: input.providerReference,
        providerIdempotencyKey: input.providerIdempotencyKey,
        assetQuantity: input.assetQuantity,
        btcUsdRate: input.btcUsdRate,
        at: new Date(),
      }),
    );
  }

  @Post(":payoutId/transition")
  @AdminAudit({ action: "PAYOUT_TRANSITION", targetType: "PAYOUT", targetParam: "payoutId" })
  async transition(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Body(new ZodValidationPipe(payoutTransitionSchema)) input: PayoutTransitionRequest,
    @Headers("x-admin-reauth-proof") reauthProof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYOUTS_MANAGE");
    if (input.action === "MARK_PROCESSING") {
      assertSuperAdmin(principal);
      if (reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
      await this.adminAuth.consumeReauthProof(reauthProof, principal, "PAYOUT_PROVIDER_SEND");
    }
    if (input.action === "APPROVE" || input.action === "MARK_PROCESSING")
      await this.fraudScan.scanForPayout(payoutId);
    return envelope(
      request,
      await this.payouts.transition({
        payoutId,
        expectedVersion: BigInt(input.expectedVersion),
        adminId: principal.subjectId,
        action: input.action,
        reason: input.reason,
        at: new Date(),
      }),
    );
  }

  @Post(":payoutId/paid")
  @AdminAudit({ action: "PAYOUT_MARK_PAID", targetType: "PAYOUT", targetParam: "payoutId" })
  async paid(
    @Param("payoutId", new ZodValidationPipe(z.string().uuid())) payoutId: string,
    @Body(new ZodValidationPipe(markPayoutPaidSchema)) input: MarkPayoutPaidRequest,
    @Headers("x-admin-reauth-proof") reauthProof: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request, "PAYOUTS_MANAGE");
    assertSuperAdmin(principal);
    if (reauthProof === undefined) throw new Error("ADMIN_REAUTH_PROOF_REQUIRED");
    await this.adminAuth.consumeReauthProof(reauthProof, principal, "PAYOUT_MARK_PAID");
    await this.fraudScan.scanForPayout(payoutId);
    return envelope(
      request,
      await this.payouts.markPaid({
        payoutId,
        expectedVersion: BigInt(input.expectedVersion),
        adminId: principal.subjectId,
        provider: input.provider,
        providerReference: input.providerReference,
        providerIdempotencyKey: input.providerIdempotencyKey,
        assetQuantity: input.assetQuantity,
        btcUsdRate: input.btcUsdRate,
        at: new Date(),
      }),
    );
  }
}
