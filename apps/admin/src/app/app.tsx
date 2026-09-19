import { useCallback, useEffect } from "react";
import { Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { AdminApiError, sessions } from "../lib/admin-api";
import { ResourcePanel } from "../components/ui";
import { useResource } from "../hooks/use-resource";
import { AdminShell } from "../components/admin-shell";
import { LoginRoute } from "../routes/login-route";
import { DashboardRoute } from "../routes/dashboard-route";
import { TradersRoute } from "../routes/traders-route";
import { TraderDetailRoute } from "../routes/trader-detail-route";
import { PaymentReviewsRoute } from "../routes/payment-reviews-route";
import { PaymentDetailRoute } from "../routes/payment-detail-route";
import { SecurityRoute } from "../routes/security-route";

function AuthenticatedLayout() {
  const navigate = useNavigate();
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await sessions(signal);
      } catch (error) {
        if (error instanceof AdminApiError && error.status === 401)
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
      <Route element={<AuthenticatedLayout />}>
        <Route path="/" element={<DashboardRoute />} />
        <Route path="/traders" element={<TradersRoute />} />
        <Route path="/traders/:id" element={<TraderDetailRoute />} />
        <Route path="/payment-reviews" element={<PaymentReviewsRoute />} />
        <Route path="/payment-reviews/:paymentId" element={<PaymentDetailRoute />} />
        <Route path="/security" element={<SecurityRoute />} />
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
