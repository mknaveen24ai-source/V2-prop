import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AccountLifecycleReadService } from "./account-lifecycle-read.service.js";
import {
  AdminAccountLifecycleReadController,
  TraderAccountLifecycleReadController,
} from "./account-lifecycle-read.controller.js";

/** Safe reads only: importing this module never registers sweep or rolling financial commands. */
@Module({
  imports: [AuthModule],
  controllers: [TraderAccountLifecycleReadController, AdminAccountLifecycleReadController],
  providers: [AccountLifecycleReadService],
  exports: [AccountLifecycleReadService],
})
export class AccountLifecycleReadModule {}
