import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import {
  KycOrphanReconciler,
  createKycReconciliationDatabase,
} from "./infrastructure/kyc-orphan-reconciler.js";
import { DrizzleKycService } from "./infrastructure/index.js";
import { KycDocumentStore, KycFileStartupCheck } from "./infrastructure/kyc-document-store.js";
import { AdminKycApiController } from "./presentation/admin-kyc-api.controller.js";
import { TraderKycApiController } from "./presentation/trader-kyc-api.controller.js";

@Module({
  imports: [AuthModule],
  controllers: [TraderKycApiController, AdminKycApiController],
  providers: [
    {
      provide: KycOrphanReconciler,
      useFactory: () =>
        new KycOrphanReconciler(
          createKycReconciliationDatabase(loadApiConfig().database.url),
          undefined,
          true,
        ),
    },
    {
      provide: DrizzleKycService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new DrizzleKycService(clients.database),
    },
    {
      // KYC-FILES: refuses start when none of the newest sealed KYC files decrypts.
      provide: KycFileStartupCheck,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => {
        const kyc = loadApiConfig().dataProtection.kyc;
        return new KycFileStartupCheck(
          clients.database,
          new KycDocumentStore(kyc.keyring, kyc.storageRoot),
        );
      },
    },
  ],
})
export class ComplianceModule {}
