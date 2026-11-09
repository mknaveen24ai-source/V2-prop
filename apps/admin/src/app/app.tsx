import { NewsCalendarRoute } from "../routes/news-calendar-route";
import { CouponsRoute } from "../routes/coupons-route";
import {
  ChallengeReviewsQueueRoute,
  ChallengeReviewDetailRoute,
} from "../routes/challenge-reviews-route";
import { useCallback, useEffect } from "react";
import { Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { AdminApiError, sessions } from "../lib/admin-api";
import { ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { AdminShell } from "../components/admin-shell";
import { LoginRoute } from "../routes/login-route";
import { InvitationRoute } from "../routes/invitation-route";
import { DashboardRoute } from "../routes/dashboard-route";
import { TradersRoute } from "../routes/traders-route";
import { TraderDetailRoute } from "../routes/trader-detail-route";
import { EvaluationJourneyRoute } from "../routes/evaluation-journey-route";
import { PhaseWorkspaceRoute } from "../routes/phase-workspace-route";
import { TraderTradesRoute } from "../routes/trader-trades-route";
import { PaymentReviewsRoute } from "../routes/payment-reviews-route";
import { PaymentDetailRoute } from "../routes/payment-detail-route";
import { SecurityRoute } from "../routes/security-route";
import { InventoryRoute } from "../routes/inventory-route";
import { KycQueueRoute, KycDetailRoute } from "../routes/kyc-route";
import { PoliciesRoute } from "../routes/policies-route";
import { FundedRoute } from "../routes/funded-route";
import { PayoutsRoute } from "../routes/payouts-route";
import { RiskFlagsRoute } from "../routes/risk-flags-route";
import { PrivacyRoute } from "../routes/privacy-route";
import { BundlesRoute } from "../routes/bundles-route";
import { WeeklyTierAnalyticsRoute } from "../routes/weekly-tier-analytics-route";
import { AuditRoute } from "../routes/audit-route";
import { AuditLogRoute } from "../routes/audit-log-route";
import { AdminUsersRoute } from "../routes/admin-users-route";
import { GovernanceRoute } from "../routes/governance-route";
import { BreakGlassRoute } from "../routes/break-glass-route";
import { BalanceAdjustmentRoute } from "../routes/balance-adjustment-route";
import { CompetitionsRoute } from "../routes/competitions-route";
import { CompetitionDetailRoute } from "../routes/competition-detail-route";
import { AffiliateManagementRoute } from "../routes/affiliate-management-route";
import { AffiliateProfileRoute } from "../routes/affiliate-profile-route";
import { AffiliateCodeRoute } from "../routes/affiliate-code-route";
import { SubscriptionPricesRoute } from "../routes/subscription-prices-route";
import { AnalyticsRoute } from "../routes/analytics-route";
import { AnalyticsMetricRoute } from "../routes/analytics-metric-route";
import { SystemHealthRoute } from "../routes/system-health-route";
import { BillingRoute } from "../routes/billing-route";
import { AccountsRoute } from "../routes/accounts-route";
import { AccountDetailRoute } from "../routes/account-detail-route";

function AuthenticatedLayout() {
  const navigate = useNavigate();
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await sessions(signal);
      } catch (error) {
        if (error instanceof AdminApiError && (error.status === 401 || error.status === 403))
          void navigate("/login", { replace: true });
        throw error;
      }
    },
    [navigate],
  );
  const resource = useResource(load);
  useEffect(() => {
    const ended = () => {
      void navigate("/login", { replace: true });
    };
    window.addEventListener("admin:session-ended", ended);
    return () => window.removeEventListener("admin:session-ended", ended);
  }, [navigate]);
  if (resource.loading || resource.error || resource.data === null)
    return (
      <main className="mx-auto flex min-h-dvh max-w-lg items-center p-6">
        <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
          <div />
        </ResourcePanel>
      </main>
    );
  return (
    <AdminShell>
      <Outlet />
    </AdminShell>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/invitation" element={<InvitationRoute />} />
      <Route element={<AuthenticatedLayout />}>
        <Route path="/" element={<DashboardRoute />} />
        <Route path="/traders" element={<TradersRoute />} />
        <Route path="/traders/:id" element={<TraderDetailRoute />} />
        <Route path="/traders/:traderId/trades" element={<TraderTradesRoute />} />
        <Route
          path="/traders/:traderId/evaluations/:challengeId"
          element={<EvaluationJourneyRoute />}
        />
        <Route
          path="/traders/:traderId/evaluations/:challengeId/phases/:phaseNumber/attempts/:attemptId"
          element={<PhaseWorkspaceRoute />}
        />
        <Route path="/accounts" element={<AccountsRoute />} />
        <Route path="/accounts/:id" element={<AccountDetailRoute />} />
        <Route path="/payment-reviews" element={<PaymentReviewsRoute />} />
        <Route path="/payment-reviews/:paymentId" element={<PaymentDetailRoute />} />
        <Route path="/security" element={<SecurityRoute />} />
        <Route path="/billing" element={<BillingRoute />} />
        <Route path="/news-calendar" element={<NewsCalendarRoute />} />
        <Route path="/coupons" element={<CouponsRoute />} />
        <Route path="/inventory" element={<InventoryRoute />} />
        <Route path="/challenge-reviews" element={<ChallengeReviewsQueueRoute />} />
        <Route path="/challenge-reviews/:attemptId" element={<ChallengeReviewDetailRoute />} />
        <Route path="/kyc" element={<KycQueueRoute />} />
        <Route path="/kyc/:caseId" element={<KycDetailRoute />} />
        <Route path="/policies" element={<PoliciesRoute />} />
        <Route path="/funded" element={<FundedRoute />} />
        <Route path="/payouts" element={<PayoutsRoute />} />
        <Route path="/risk-flags" element={<RiskFlagsRoute />} />
        <Route path="/privacy" element={<PrivacyRoute />} />
        <Route path="/bundles" element={<BundlesRoute />} />
        <Route path="/analytics/weekly-tiers" element={<WeeklyTierAnalyticsRoute />} />
        <Route path="/analytics/metrics/:metricId" element={<AnalyticsMetricRoute />} />
        <Route path="/analytics" element={<AnalyticsRoute />} />
        <Route path="/system-health" element={<SystemHealthRoute />} />
        <Route path="/audit" element={<AuditRoute />} />
        <Route path="/audit-log" element={<AuditLogRoute />} />
        <Route path="/admin-users" element={<AdminUsersRoute />} />
        <Route path="/governance" element={<GovernanceRoute />} />
        <Route path="/operations/break-glass" element={<BreakGlassRoute />} />
        <Route path="/operations/break-glass/balance" element={<BalanceAdjustmentRoute />} />
        <Route path="/competitions" element={<CompetitionsRoute />} />
        <Route path="/competitions/:competitionId" element={<CompetitionDetailRoute />} />
        <Route path="/affiliates" element={<AffiliateManagementRoute />} />
        <Route path="/affiliates/codes/:codeId" element={<AffiliateCodeRoute />} />
        <Route path="/affiliates/:affiliateId" element={<AffiliateProfileRoute />} />
        <Route path="/subscription-prices" element={<SubscriptionPricesRoute />} />
      </Route>
      <Route
        path="*"
        element={
          <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6">
            <h1 className="text-2xl font-semibold">Page not found</h1>
            <a href="/" className="text-sm underline">
              Return to overview
            </a>
          </div>
        }
      />
    </Routes>
  );
}
