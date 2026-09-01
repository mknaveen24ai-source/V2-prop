import { Global, Module } from "@nestjs/common";
import { RuntimeClients } from "./infrastructure/runtime-clients.js";

@Global()
@Module({
  providers: [RuntimeClients],
  exports: [RuntimeClients],
})
export class PlatformModule {}
