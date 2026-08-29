import { Module } from "@nestjs/common";
import { AuthModule } from "./modules/auth/auth.module.js";
import { UsersModule } from "./modules/users/users.module.js";
import { StaffAuthModule } from "./modules/staff-auth/staff-auth.module.js";
import { StaffManagementModule } from "./modules/staff-management/staff-management.module.js";
import { PermissionsModule } from "./modules/permissions/permissions.module.js";
import { AccountsModule } from "./modules/accounts/accounts.module.js";
import { ChallengesModule } from "./modules/challenges/challenges.module.js";
import { TradingModule } from "./modules/trading/trading.module.js";
import { RiskModule } from "./modules/risk/risk.module.js";
import { AnalyticsModule } from "./modules/analytics/analytics.module.js";
import { CompetitionsModule } from "./modules/competitions/competitions.module.js";
import { KycModule } from "./modules/kyc/kyc.module.js";
import { PaymentsModule } from "./modules/payments/payments.module.js";
import { PayoutsModule } from "./modules/payouts/payouts.module.js";
import { FinanceModule } from "./modules/finance/finance.module.js";
import { CertificatesModule } from "./modules/certificates/certificates.module.js";
import { NotificationsModule } from "./modules/notifications/notifications.module.js";
import { SupportModule } from "./modules/support/support.module.js";
import { TransparencyModule } from "./modules/transparency/transparency.module.js";
import { AuditModule } from "./modules/audit/audit.module.js";
import { SystemModule } from "./modules/system/system.module.js";

@Module({
  imports: [
    AuthModule,
    UsersModule,
    StaffAuthModule,
    StaffManagementModule,
    PermissionsModule,
    AccountsModule,
    ChallengesModule,
    TradingModule,
    RiskModule,
    AnalyticsModule,
    CompetitionsModule,
    KycModule,
    PaymentsModule,
    PayoutsModule,
    FinanceModule,
    CertificatesModule,
    NotificationsModule,
    SupportModule,
    TransparencyModule,
    AuditModule,
    SystemModule,
  ],
})
export class AppModule {}
