import { Module } from "@nestjs/common";
import { RealtimeRevocationService } from "../../platform/security/realtime-revocation.service.js";
import { AdminAuthController, AdminAuthService } from "./admin/index.js";
import { AUTH_TOKEN_DELIVERY, ConfiguredAuthTokenDelivery } from "./shared/index.js";
import { SupportAuthController, SupportAuthService } from "./support/index.js";
import { TraderAuthController, TraderAuthService } from "./trader/index.js";

@Module({
  controllers: [TraderAuthController, AdminAuthController, SupportAuthController],
  providers: [
    { provide: RealtimeRevocationService, useFactory: () => new RealtimeRevocationService() },
    TraderAuthService,
    AdminAuthService,
    SupportAuthService,
    { provide: AUTH_TOKEN_DELIVERY, useClass: ConfiguredAuthTokenDelivery },
  ],
  exports: [
    TraderAuthService,
    AdminAuthService,
    SupportAuthService,
    AUTH_TOKEN_DELIVERY,
    RealtimeRevocationService,
  ],
})
export class AuthModule {}
