import { Module } from "@nestjs/common";
import { AccountLifecycleService } from "./account-lifecycle-service.js";
import { InternalAccountLifecycleController } from "./internal-account-lifecycle.controller.js";

/**
 * Staged and NOT imported by app.module.ts: Phase 9 registers it in one change (design 5.1).
 * Phase 9 deletes the app-module-staged-lifecycle.test.ts guard when it registers this module.
 */
@Module({
  controllers: [InternalAccountLifecycleController],
  providers: [AccountLifecycleService],
})
export class AccountLifecycleModule {}
