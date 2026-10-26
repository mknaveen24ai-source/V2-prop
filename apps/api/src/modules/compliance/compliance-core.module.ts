import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { AuthModule } from "../auth/auth.module.js";
import { GEO_IP_RESOLVER, type GeoIpResolver } from "./domain/geo-ip-resolver.js";
import { COMPLIANCE_GATES } from "./infrastructure/compliance-gates.js";
import { createComplianceGates } from "./infrastructure/payout-compliance-check.js";

/** F-03: the shared country / age / screening gates (one instance, one IP-country resolver). */
@Module({
  imports: [AuthModule],
  providers: [
    {
      provide: COMPLIANCE_GATES,
      inject: [GEO_IP_RESOLVER],
      useFactory: (geoIp: GeoIpResolver) => createComplianceGates(loadApiConfig(), { geoIp }),
    },
  ],
  exports: [COMPLIANCE_GATES],
})
export class ComplianceCoreModule {}
