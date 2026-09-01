import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER } from "@nestjs/core";
import { AuthModule } from "./modules/auth/auth.module.js";
import { ApiErrorFilter } from "./platform/http/api-error.filter.js";
import { RequestIdMiddleware } from "./platform/http/request-id.middleware.js";
import { PlatformModule } from "./platform/platform.module.js";

@Module({
  imports: [PlatformModule, AuthModule],
  providers: [{ provide: APP_FILTER, useClass: ApiErrorFilter }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes("*");
  }
}
