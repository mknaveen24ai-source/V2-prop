import { lazy, Suspense, type ReactNode } from "react";
import { Route, Routes } from "react-router-dom";
import { ForgotPasswordRoute } from "../routes/forgot-password-route";
import { LandingRoute } from "../routes/landing-route";
import { LoginRoute } from "../routes/login-route";
import { NotFoundRoute } from "../routes/not-found-route";
import { RegisterRoute } from "../routes/register-route";
import { ResetPasswordRoute } from "../routes/reset-password-route";
import { TraderShellRoute } from "../routes/trader-shell-route";
import { VerifyEmailRoute } from "../routes/verify-email-route";

const ChallengeCatalogRoute = lazy(() =>
  import("../routes/challenge-catalog-route").then((module) => ({
    default: module.ChallengeCatalogRoute,
  })),
);
const ChallengeCheckoutRoute = lazy(() =>
  import("../routes/challenge-checkout-route").then((module) => ({
    default: module.ChallengeCheckoutRoute,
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

function CommerceRouteFallback() {
  return (
    <div
      className="flex min-h-dvh items-center justify-center bg-background p-6 text-sm font-semibold text-foreground-secondary"
      role="status"
      aria-live="polite"
    >
      Loading secure trader workspace…
    </div>
  );
}

function commerceRoute(element: ReactNode) {
  return <Suspense fallback={<CommerceRouteFallback />}>{element}</Suspense>;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingRoute />} />
      <Route path="/login" element={<LoginRoute />} />
      <Route path="/register" element={<RegisterRoute />} />
      <Route path="/verify-email" element={<VerifyEmailRoute />} />
      <Route path="/forgot-password" element={<ForgotPasswordRoute />} />
      <Route path="/reset-password" element={<ResetPasswordRoute />} />
      <Route path="/app" element={<TraderShellRoute />} />
      <Route path="/app/profile" element={commerceRoute(<ProfileRoute />)} />
      <Route path="/app/profile/security" element={commerceRoute(<SecurityRoute />)} />
      <Route path="/app/support" element={commerceRoute(<SupportRoute />)} />
      <Route path="/app/support/new" element={commerceRoute(<SupportNewRoute />)} />
      <Route path="/app/support/:ticketId" element={commerceRoute(<SupportTicketRoute />)} />
      <Route path="/app/trading" element={commerceRoute(<TradingTerminalRoute />)} />
      <Route path="/app/challenges" element={commerceRoute(<ChallengeCatalogRoute />)} />
      <Route
        path="/app/challenges/:productId/checkout"
        element={commerceRoute(<ChallengeCheckoutRoute />)}
      />
      <Route path="/app/checkouts/:checkoutId" element={commerceRoute(<PaymentStatusRoute />)} />
      <Route path="*" element={<NotFoundRoute />} />
    </Routes>
  );
}
