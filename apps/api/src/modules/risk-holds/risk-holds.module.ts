import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { RiskHoldsController } from "./risk-holds.controller.js";
import { RiskHoldsService } from "./risk-holds.service.js";

@Module({
  imports: [AuthModule],
  controllers: [RiskHoldsController],
  providers: [RiskHoldsService],
})
export class RiskHoldsModule {}
