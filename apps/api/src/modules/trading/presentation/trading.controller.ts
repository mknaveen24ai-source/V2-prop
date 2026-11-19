import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Patch,
  Query,
  Req,
} from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { z } from "zod";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { assertCsrf } from "../../../platform/security/origin-csrf.js";
import { headerValue, parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { TradingService } from "../application/trading.service.js";
import {
  orderListQuerySchema,
  placeOrderSchema,
  closePositionSchema,
  modifyProtectionSchema,
  type ModifyProtectionRequest,
  publicTradingAccountIdSchema,
  tradeHistoryQuerySchema,
  traderAnalyticsQuerySchema,
  type TradeHistoryQuery,
  type TraderAnalyticsQuery,
  type OrderListQuery,
  type PlaceOrderRequest,
  type ClosePositionRequest,
} from "./trading.schemas.js";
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
@Controller("trading")
export class TradingController {
  private readonly config = loadApiConfig();

  constructor(
    @Inject(TradingService) private readonly trading: TradingService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
  ) {}

  private async principal(request: HttpRequest) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    return this.auth.authenticate(access);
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

  @Get("accounts")
  async accounts(@Req() request: HttpRequest) {
    const principal = await this.principal(request);
    return envelope(request, await this.trading.listAccounts(principal.subjectId));
  }

  @Get("symbols")
  async symbols(@Req() request: HttpRequest) {
    await this.principal(request);
    return envelope(request, this.trading.listSymbols());
  }

  @Get("accounts/:accountId/entitlement")
  async entitlement(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Query("symbol", new ZodValidationPipe(z.string().regex(/^[A-Z0-9]{3,20}$/))) symbol: string,
    @Req() request: HttpRequest,
  ) {
    const p = await this.principal(request);
    return envelope(request, await this.trading.entitlement(p.subjectId, accountId, symbol));
  }

  @Get("accounts/:accountId/snapshot")
  async snapshot(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.trading.snapshot(principal.subjectId, accountId));
  }

  @Post("accounts/:accountId/orders")
  @HttpCode(202)
  async place(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Body(new ZodValidationPipe(placeOrderSchema)) input: PlaceOrderRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    if (idempotencyKey === undefined || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    }
    return envelope(
      request,
      await this.trading.place({
        userId: principal.subjectId,
        publicAccountId: accountId,
        clientCommandId: idempotencyKey,
        orderType: input.orderType,
        side: input.side,
        symbol: input.symbol,
        requestedVolume: input.requestedVolume,
        ...(input.requestedPrice === undefined ? {} : { requestedPrice: input.requestedPrice }),
        ...(input.stopLoss === undefined ? {} : { stopLoss: input.stopLoss }),
        ...(input.takeProfit === undefined ? {} : { takeProfit: input.takeProfit }),
      }),
    );
  }

  @Get("accounts/:accountId/orders")
  async orders(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Query(new ZodValidationPipe(orderListQuerySchema)) query: OrderListQuery,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.trading.listOrders(principal.subjectId, accountId, {
        limit: query.limit,
        ...(query.status === undefined ? {} : { status: query.status }),
      }),
    );
  }

  @Post("accounts/:accountId/orders/:orderId/cancel")
  @HttpCode(200)
  async cancel(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Param("orderId", new ZodValidationPipe(z.string().uuid())) orderId: string,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    return envelope(request, await this.trading.cancel(principal.subjectId, accountId, orderId));
  }

  @Get("accounts/:accountId/positions")
  async positions(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(request, await this.trading.listPositions(principal.subjectId, accountId));
  }

  @Get("accounts/:accountId/trade-history")
  async tradeHistory(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Query(new ZodValidationPipe(tradeHistoryQuerySchema)) query: TradeHistoryQuery,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.trading.listTradeHistory(principal.subjectId, accountId, {
        limit: query.limit,
        offset: query.offset,
        ...(query.symbol === undefined ? {} : { symbol: query.symbol }),
        ...(query.side === undefined ? {} : { side: query.side }),
        ...(query.from === undefined ? {} : { from: query.from }),
        ...(query.to === undefined ? {} : { to: query.to }),
      }),
    );
  }

  @Get("accounts/:accountId/analytics")
  async analytics(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Query(new ZodValidationPipe(traderAnalyticsQuerySchema)) query: TraderAnalyticsQuery,
    @Req() request: HttpRequest,
  ) {
    const principal = await this.principal(request);
    return envelope(
      request,
      await this.trading.getAnalytics(principal.subjectId, accountId, {
        ...(query.symbol === undefined ? {} : { symbol: query.symbol }),
        ...(query.from === undefined ? {} : { from: query.from }),
        ...(query.to === undefined ? {} : { to: query.to }),
      }),
    );
  }

  @Post("accounts/:accountId/positions/:positionId/close")
  @HttpCode(200)
  async closePosition(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Param("positionId", new ZodValidationPipe(z.string().uuid())) positionId: string,
    @Body(new ZodValidationPipe(closePositionSchema)) input: ClosePositionRequest,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    if (idempotencyKey === undefined || !/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    }
    return envelope(
      request,
      await this.trading.closePosition(
        principal.subjectId,
        accountId,
        positionId,
        idempotencyKey,
        input.volume,
      ),
    );
  }
  @Patch("accounts/:accountId/positions/:positionId/protection")
  async modifyProtection(
    @Param("accountId", new ZodValidationPipe(publicTradingAccountIdSchema)) accountId: string,
    @Param("positionId", new ZodValidationPipe(z.string().uuid())) positionId: string,
    @Body(new ZodValidationPipe(modifyProtectionSchema)) input: ModifyProtectionRequest,
    @Headers("idempotency-key") key: string | undefined,
    @Req() request: HttpRequest,
  ) {
    this.assertMutation(request);
    const principal = await this.principal(request);
    if (key === undefined || !/^[A-Za-z0-9._:-]{1,128}$/.test(key))
      throw new Error("IDEMPOTENCY_KEY_REQUIRED");
    return envelope(
      request,
      await this.trading.modifyProtection(principal.subjectId, accountId, positionId, key, {
        ...(input.stopLoss === undefined ? {} : { stopLoss: input.stopLoss }),
        ...(input.takeProfit === undefined ? {} : { takeProfit: input.takeProfit }),
      }),
    );
  }
}
