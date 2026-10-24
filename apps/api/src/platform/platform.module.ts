import { Global, Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { AdminAuditInterceptor } from "./audit/admin-audit.interceptor.js";
import { RuntimeClients } from "./infrastructure/runtime-clients.js";

@Global()
@Module({
  providers: [RuntimeClients, { provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor }],
  exports: [RuntimeClients],
})
export class PlatformModule {}
