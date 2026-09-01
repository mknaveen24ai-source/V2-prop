import { Module } from "@nestjs/common";
import { AdminAuthController, AdminAuthService } from "./admin/index.js";
import { AUTH_TOKEN_DELIVERY, DeferredAuthTokenDelivery } from "./shared/index.js";
import { TraderAuthController, TraderAuthService } from "./trader/index.js";

@Module({
  controllers: [TraderAuthController, AdminAuthController],
  providers: [
    TraderAuthService,
    AdminAuthService,
    { provide: AUTH_TOKEN_DELIVERY, useClass: DeferredAuthTokenDelivery },
  ],
})
export class AuthModule {}
