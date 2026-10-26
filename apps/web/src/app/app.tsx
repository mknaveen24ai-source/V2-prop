import { lazy, Suspense, type ReactNode } from "react";
import { Route, Routes, Navigate } from "react-router-dom";
import { NotFoundRoute } from "../routes/not-found-route";
import { PolicyAcceptanceGate } from "../components/policy-acceptance-gate";

const LandingRoute = lazy(() =>
  import("../routes/landing-route").then((module) => ({ default: module.LandingRoute })),
);
const LoginRoute = lazy(() =>
  import("../routes/login-route").then((module) => ({ default: module.LoginRoute })),
);
const RegisterRoute = lazy(() =>
  import("../routes/register-route").then((module) => ({ default: module.RegisterRoute })),
);
const VerifyEmailRoute = lazy(() =>
  import("../routes/verify-email-route").then((module) => ({ default: module.VerifyEmailRoute })),
);
const ForgotPasswordRoute = lazy(() =>
  import("../routes/forgot-password-route").then((module) => ({
    default: module.ForgotPasswordRoute,
  })),
);
const ResetPasswordRoute = lazy(() =>
  import("../routes/reset-password-route").then((module) => ({
    default: module.ResetPasswordRoute,
  })),
);
const TraderShellRoute = lazy(() =>
  import("../routes/trader-shell-route").then((module) => ({ default: module.TraderShellRoute })),
);

const ChallengeCatalogRoute = lazy(() =>
  import("../routes/challenge-catalog-route").then((module) => ({
    default: module.ChallengeCatalogRoute,
  })),
);
const ChallengeCheckoutRoute = lazy(() =>
  import("../routes/weekly-checkout-route").then((module) => ({
    default: module.WeeklyCheckoutRoute,
  })),
);
const PaymentStatusRoute = lazy(() =>
  import("../routes/payment-status-route").then((module) => ({
    default: module.PaymentStatusRoute,
  })),
);
const ProfileRoute = lazy(() =>
  import("../routes/profile-route").then((module) => ({ default: module.ProfileRoute })),
);
const SecurityRoute = lazy(() =>
  import("../routes/security-route").then((module) => ({ default: module.SecurityRoute })),
);
const PrivacyRoute = lazy(() =>
  import("../routes/privacy-route").then((module) => ({ default: module.PrivacyRoute })),
);
const SupportRoute = lazy(() =>
  import("../routes/support-route").then((module) => ({ default: module.SupportRoute })),
);
const SupportNewRoute = lazy(() =>
  import("../routes/support-new-route").then((module) => ({ default: module.SupportNewRoute })),
);
const SupportTicketRoute = lazy(() =>
  import("../routes/support-ticket-route").then((module) => ({
    default: module.SupportTicketRoute,
  })),
);
const TradingTerminalRoute = lazy(() =>
  import("../routes/trading-terminal-route").then((module) => ({
    default: module.TradingTerminalRoute,
  })),
);
const TradeHistoryRoute = lazy(() =>
  import("../routes/trade-history-route").then((module) => ({ default: module.TradeHistoryRoute })),
);
const AnalyticsRoute = lazy(() =>
  import("../routes/analytics-route").then((module) => ({ default: module.AnalyticsRoute })),
);
const SubscriptionsRoute = lazy(() =>
  import("../routes/subscriptions-route").then((m) => ({ default: m.SubscriptionsRoute })),
);
const BillingPaymentRoute = lazy(() =>
  import("../routes/billing-payment-route").then((m) => ({ default: m.BillingPaymentRoute })),
);
const AffiliateRoute = lazy(() =>
  import("../routes/affiliate-route").then((m) => ({ default: m.AffiliateRoute })),
);
const KycRoute = lazy(() =>
  import("../routes/kyc-route").then((module) => ({ default: module.KycRoute })),
);
const FundedRoute = lazy(() =>
  import("../routes/funded-route").then((module) => ({ default: module.FundedRoute })),
);
const PolicyRoute = lazy(() =>
  import("../routes/policy-route").then((module) => ({ default: module.PolicyRoute })),
);
const PayoutsRoute = lazy(() =>
  import("../routes/payouts-route").then((module) => ({ default: module.PayoutsRoute })),
);
const CompetitionsRoute = lazy(() =>
  import("../routes/competitions-route").then((module) => ({
    default: module.CompetitionsRoute,
  })),
);
const CompetitionDetailRoute = lazy(() =>
  import("../routes/competition-detail-route").then((module) => ({
    default: module.CompetitionDetailRoute,
  })),
);
const CompetitionLeaderboardRoute = lazy(() =>
  import("../routes/competition-leaderboard-route").then((module) => ({
    default: module.CompetitionLeaderboardRoute,
  })),
);

function RouteFallback() {
  return (
    <div
      className="flex min-h-dvh items-center justify-center bg-background p-6 text-sm font-semibold text-foreground-secondary"
      role="status"
      aria-live="polite"
    >
      Loading Prop Venturas…
    </div>
  );
}

function deferredRoute(element: ReactNode) {
  return <Suspense fallback={<RouteFallback />}>{element}</Suspense>;
}

export function App() {
  return (
    <>
      <PolicyAcceptanceGate />
      <Routes>
        <Route path="/" element={deferredRoute(<LandingRoute />)} />
        <Route path="/legal/:slug" element={deferredRoute(<PolicyRoute />)} />
        <Route path="/login" element={deferredRoute(<LoginRoute />)} />
        <Route path="/register" element={deferredRoute(<RegisterRoute />)} />
        <Route path="/verify-email" element={deferredRoute(<VerifyEmailRoute />)} />
        <Route path="/forgot-password" element={deferredRoute(<ForgotPasswordRoute />)} />
        <Route path="/reset-password" element={deferredRoute(<ResetPasswordRoute />)} />
        <Route path="/app" element={deferredRoute(<TraderShellRoute />)} />
        <Route path="/app/profile" element={deferredRoute(<ProfileRoute />)} />
        <Route path="/app/profile/security" element={deferredRoute(<SecurityRoute />)} />
        <Route path="/app/profile/privacy" element={deferredRoute(<PrivacyRoute />)} />
        <Route path="/app/support" element={deferredRoute(<SupportRoute />)} />
        <Route path="/app/support/new" element={deferredRoute(<SupportNewRoute />)} />
        <Route path="/app/support/:ticketId" element={deferredRoute(<SupportTicketRoute />)} />
        <Route path="/app/trading" element={deferredRoute(<TradingTerminalRoute />)} />
        <Route path="/app/trade-history" element={deferredRoute(<TradeHistoryRoute />)} />
        <Route path="/app/analytics" element={deferredRoute(<AnalyticsRoute />)} />
        <Route path="/app/challenges" element={deferredRoute(<ChallengeCatalogRoute />)} />
        <Route path="/app/bundles" element={<Navigate to="/app/challenges" replace />} />
        <Route path="/app/subscriptions" element={deferredRoute(<SubscriptionsRoute />)} />
        <Route path="/app/affiliates" element={deferredRoute(<AffiliateRoute />)} />
        <Route
          path="/app/billing/payments/:paymentId"
          element={deferredRoute(<BillingPaymentRoute />)}
        />
        <Route path="/app/kyc" element={deferredRoute(<KycRoute />)} />
        <Route path="/app/funded" element={deferredRoute(<FundedRoute />)} />
        <Route path="/app/payouts" element={deferredRoute(<PayoutsRoute />)} />
        <Route path="/app/competitions" element={deferredRoute(<CompetitionsRoute />)} />
        <Route
          path="/app/competitions/:competitionId"
          element={deferredRoute(<CompetitionDetailRoute />)}
        />
        <Route
          path="/app/competitions/:competitionId/leaderboard"
          element={deferredRoute(<CompetitionLeaderboardRoute />)}
        />
        <Route
          path="/app/challenges/:productId/checkout"
          element={deferredRoute(<ChallengeCheckoutRoute />)}
        />
        <Route path="/app/checkouts/:checkoutId" element={deferredRoute(<PaymentStatusRoute />)} />
        <Route path="*" element={<NotFoundRoute />} />
      </Routes>
    </>
  );
}
