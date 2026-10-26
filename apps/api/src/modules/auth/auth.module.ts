import { Module } from "@nestjs/common";
import { GEO_IP_RESOLVER, NoneGeoIpResolver } from "../compliance/domain/index.js";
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
    // F-03 (D-43): the IP-country source is not chosen yet; gates use it only when it answers.
    { provide: GEO_IP_RESOLVER, useValue: new NoneGeoIpResolver() },
  ],
  exports: [
    TraderAuthService,
    AdminAuthService,
    SupportAuthService,
    AUTH_TOKEN_DELIVERY,
    RealtimeRevocationService,
    GEO_IP_RESOLVER,
  ],
})
export class AuthModule {}
