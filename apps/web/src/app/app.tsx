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
