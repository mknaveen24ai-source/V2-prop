import { Module } from "@nestjs/common";
import { AccountLifecycleService } from "./account-lifecycle-service.js";
import { InternalAccountLifecycleController } from "./internal-account-lifecycle.controller.js";

/**
 * Account lifecycle sweep module (Phase 3, registered by `app.module.ts` in Phase 9): serves
 * `POST /internal/account-lifecycle/sweep`, the durable expiry and terminal-marker sweep that replaced
 * the legacy calendar expiry in the internal reconciliation.
 */
@Module({
  controllers: [InternalAccountLifecycleController],
  providers: [AccountLifecycleService],
})
export class AccountLifecycleModule {}
