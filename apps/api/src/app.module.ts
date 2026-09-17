import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AuthModule } from "./modules/auth/auth.module.js";
import { CommerceModule } from "./modules/commerce/commerce.module.js";
import { ChallengeModule } from "./modules/challenges/challenge.module.js";
import { ApiErrorFilter } from "./platform/http/api-error.filter.js";
import { RequestIdMiddleware } from "./platform/http/request-id.middleware.js";
import { PlatformModule } from "./platform/platform.module.js";
import { SupportModule } from "./modules/support/support.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { RealtimeAuthModule } from "./modules/realtime/realtime-auth.module.js";
import { TradingModule } from "./modules/trading/trading.module.js";

@Module({
  imports: [
    PlatformModule,
    AuthModule,
    CommerceModule,
    ChallengeModule,
    SupportModule,
    UsersModule,
    RealtimeAuthModule,
    TradingModule,
  ],
  providers: [{ provide: APP_FILTER, useClass: ApiErrorFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes("*");
  }
}
