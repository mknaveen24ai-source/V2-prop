import { Module } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { AuthModule } from "../auth/auth.module.js";
import { AdminSystemHealthController } from "./admin-system-health.controller.js";
import { AdminSystemHealthDatabaseProbe } from "./admin-system-health-database-probe.js";
import { AdminSystemHealthService } from "./admin-system-health.service.js";

@Module({
  imports: [AuthModule],
  controllers: [AdminSystemHealthController],
  providers: [
    {
      provide: AdminSystemHealthDatabaseProbe,
      useFactory: () => {
        const config = loadApiConfig();
        return new AdminSystemHealthDatabaseProbe(
          config.database.url,
          config.internal.requestTimeoutMilliseconds,
        );
      },
    },
    AdminSystemHealthService,
  ],
})
export class AdminSystemHealthModule {}
