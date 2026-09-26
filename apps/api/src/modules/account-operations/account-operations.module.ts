import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AccountOperationsController } from "./account-operations.controller.js";
import { AccountOperationsService } from "./account-operations.service.js";

@Module({
  imports: [AuthModule],
  controllers: [AccountOperationsController],
  providers: [AccountOperationsService],
})
export class AccountOperationsModule {}
