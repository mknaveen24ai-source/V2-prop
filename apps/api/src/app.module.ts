import { NewsCalendarModule } from "./modules/news-calendar/news-calendar.module.js";
import { Module, type MiddlewareConsumer, type NestModule } from "@nestjs/common";
import { APP_FILTER, APP_GUARD } from "@nestjs/core";
import { AuthModule } from "./modules/auth/auth.module.js";
import { CommerceModule } from "./modules/commerce/commerce.module.js";
import { ChallengeModule } from "./modules/challenges/challenge.module.js";
import { ApiErrorFilter } from "./platform/http/api-error.filter.js";
import {
  AuthorityBootGate,
  AuthorityGenerationGuard,
  AuthorityGenerationMonitor,
} from "./platform/http/authority-generation.guard.js";
import { RequestIdMiddleware } from "./platform/http/request-id.middleware.js";
import { AdminTotpKeySelfTestBootGate } from "./platform/security/admin-totp-key-self-test.js";
import { DataKeySelfTestBootGate } from "./platform/security/data-key-self-test.js";
import { PlatformModule } from "./platform/platform.module.js";
import { SupportModule } from "./modules/support/support.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { RealtimeAuthModule } from "./modules/realtime/realtime-auth.module.js";
import { TradingModule } from "./modules/trading/trading.module.js";
import { RouteAudienceGuard } from "./platform/security/route-audience.guard.js";
import { ComplianceModule } from "./modules/compliance/compliance.module.js";
import { FundedModule } from "./modules/funded/funded.module.js";
import { PayoutsModule } from "./modules/payouts/payouts.module.js";
import { AdminInsightsModule } from "./modules/admin-insights/admin-insights.module.js";
import { AdminGovernanceModule } from "./modules/admin-governance/admin-governance.module.js";
import { CompetitionModule } from "./modules/competitions/competition.module.js";
import { AdminSystemHealthModule } from "./modules/admin-system-health/admin-system-health.module.js";
import { AccountOperationsModule } from "./modules/account-operations/account-operations.module.js";
import { RiskHoldsModule } from "./modules/risk-holds/risk-holds.module.js";
import { HealthModule } from "./modules/health/health.module.js";
import { PoliciesModule } from "./modules/policies/policies.module.js";
import { FraudModule } from "./modules/fraud/fraud.module.js";
import { PrivacyModule } from "./modules/privacy/privacy.module.js";
import { AccountLifecycleModule } from "./modules/account-lifecycle/account-lifecycle.module.js";
import { AdminAffiliateConfigModule } from "./modules/affiliates/admin-affiliate-config.module.js";
import { AffiliateModule } from "./modules/affiliates/affiliate.module.js";
import { AdminSubscriptionPriceModule } from "./modules/billing/admin-subscription-price.module.js";

@Module({
  imports: [
    NewsCalendarModule,
    PlatformModule,
    AuthModule,
    CommerceModule,
    ChallengeModule,
    SupportModule,
    UsersModule,
    RealtimeAuthModule,
    TradingModule,
    ComplianceModule,
    FundedModule,
    PayoutsModule,
    AdminInsightsModule,
    AdminGovernanceModule,
    CompetitionModule,
    AdminSystemHealthModule,
    AccountOperationsModule,
    RiskHoldsModule,
    HealthModule,
    PoliciesModule,
    FraudModule,
    PrivacyModule,
    // Route order matters: `AffiliateModule` (static `GET /admin/affiliates/withdrawals`) must be
    // scanned before `AdminAffiliateConfigModule` (`GET /admin/affiliates/:id`); the cutover
    // integration test proves the static route wins.
    AffiliateModule,
    AdminAffiliateConfigModule,
    AdminSubscriptionPriceModule,
    AccountLifecycleModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: ApiErrorFilter },
    // A-01: default deny; every route declares its audience (route-audience-coverage.test.ts).
    { provide: APP_GUARD, useClass: RouteAudienceGuard },
    // Phase 9 owner-generation fence (design 3): the process refuses to boot unless the database
    // generation is LIVE, and a guarded mutation is refused with 503 once it is not.
    AuthorityGenerationMonitor,
    AuthorityBootGate,
    // DB-02: the process refuses to boot when the configured KYC key cannot read its own data.
    DataKeySelfTestBootGate,
    AdminTotpKeySelfTestBootGate, // S-15: refuses to boot when the admin TOTP keys cannot read seeds.
    { provide: APP_GUARD, useClass: AuthorityGenerationGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes("*");
  }
}
