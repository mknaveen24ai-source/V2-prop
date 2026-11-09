/**
 * Staged Admin subscription price module (PV-ROLLING-MODEL-002 Phase 8, design 4.6).
 *
 * Composes only the price controller, `SubscriptionPriceService` and the atomic publisher. It does
 * NOT import `RollingBillingModule`, so no sale controller or worker is registered. Publication is
 * gated by `SUBSCRIPTION_PRICE_PUBLICATION_POLICY` (`publicationAuthorized: false`) until the
 * coordinator verifies a separately approved price change; the ten approved prices are readable now.
 */
import { Module } from "@nestjs/common";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AuthModule } from "../auth/auth.module.js";
import { AdminSubscriptionPricePublisher } from "./admin-subscription-price-publisher.js";
import {
  AdminSubscriptionPriceController,
  SUBSCRIPTION_PRICE_PUBLICATION_POLICY,
} from "./presentation/admin-subscription-price.controller.js";
import { SubscriptionPriceService } from "./subscription-price-service.js";

@Module({
  imports: [AuthModule],
  controllers: [AdminSubscriptionPriceController],
  providers: [
    {
      provide: SubscriptionPriceService,
      inject: [RuntimeClients],
      useFactory: (clients: RuntimeClients) => new SubscriptionPriceService(clients.database),
    },
    AdminSubscriptionPricePublisher,
    { provide: SUBSCRIPTION_PRICE_PUBLICATION_POLICY, useValue: { publicationAuthorized: false } },
  ],
})
export class AdminSubscriptionPriceModule {}
