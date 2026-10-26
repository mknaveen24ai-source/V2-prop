import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { FraudScanService } from "./fraud-scan.service.js";
import { InternalFraudController } from "./internal-fraud.controller.js";
import { PayoutRiskFlagsController, RiskFlagsController } from "./risk-flags.controller.js";
import { RiskFlagsService } from "./risk-flags.service.js";

@Module({
  imports: [AuthModule],
  controllers: [RiskFlagsController, PayoutRiskFlagsController, InternalFraudController],
  providers: [
    RiskFlagsService,
    {
      provide: FraudScanService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new FraudScanService(clients),
    },
  ],
  exports: [FraudScanService],
})
export class FraudModule {}
