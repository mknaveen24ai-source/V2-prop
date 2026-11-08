import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AccountOperationsController } from "./account-operations.controller.js";
import { AccountOperationsService } from "./account-operations.service.js";
import { BoundaryDayReleaseController } from "./boundary-day-release.controller.js";
import { BoundaryDayReleaseService } from "./boundary-day-release.service.js";

@Module({
  imports: [AuthModule],
  controllers: [AccountOperationsController, BoundaryDayReleaseController],
  providers: [AccountOperationsService, BoundaryDayReleaseService],
})
export class AccountOperationsModule {}
