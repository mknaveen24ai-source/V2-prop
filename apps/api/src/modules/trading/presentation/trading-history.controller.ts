import { Controller, Get, Inject, Param, Query, Req } from "@nestjs/common";
import { AUTH_COOKIES } from "../../../platform/security/auth-surface.js";
import { ZodValidationPipe } from "../../../platform/http/zod-validation.pipe.js";
import { parseCookies, type BrowserRequest } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { TradingHistoryService } from "../application/trading-history.service.js";
import {
  historicalBarsQuerySchema,
  historicalSymbolSchema,
  type HistoricalBarsRequestQuery,
} from "./trading.schemas.js";
import { TraderRoute } from "../../../platform/security/route-audience.js";

interface HttpRequest extends BrowserRequest {
  readonly requestId?: string;
}

@TraderRoute()
@Controller("trading")
export class TradingHistoryController {
  constructor(
    @Inject(TradingHistoryService) private readonly history: TradingHistoryService,
    @Inject(TraderAuthService) private readonly auth: TraderAuthService,
  ) {}

  @Get("symbols/:symbol/bars")
  async bars(
    @Param("symbol", new ZodValidationPipe(historicalSymbolSchema)) symbol: string,
    @Query(new ZodValidationPipe(historicalBarsQuerySchema)) query: HistoricalBarsRequestQuery,
    @Req() request: HttpRequest,
  ) {
    const access = parseCookies(request.headers["cookie"])[AUTH_COOKIES.TRADER.access];
    if (access === undefined) throw new Error("AUTHENTICATION_REQUIRED");
    const principal = await this.auth.authenticate(access);
    const data = await this.history.getBars(principal.subjectId, {
      symbol,
      interval: query.interval,
      limit: query.limit,
    });
    return { data, meta: { requestId: request.requestId ?? "unknown" } };
  }
}
