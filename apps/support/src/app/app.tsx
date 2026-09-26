import { useCallback, useEffect } from "react";
import { Outlet, Route, Routes, useNavigate } from "react-router-dom";
import { SupportApiError } from "../lib/api-client";
import { sessions } from "../lib/support-api";
import { useResource } from "../hooks/use-resource";
import { ResourcePanel } from "../components/ui";
import { SupportShell } from "../components/support-shell";
import { LoginRoute } from "../routes/login-route";
import { QueuesRoute } from "../routes/queues-route";
import { TicketsRoute } from "../routes/tickets-route";
import { TicketDetailRoute } from "../routes/ticket-detail-route";
import { SecurityRoute } from "../routes/security-route";
import { SupportCompetitionsRoute } from "../routes/competitions-route";

function AuthenticatedLayout() {
  const navigate = useNavigate();
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await sessions(signal);
      } catch (error) {
        if (error instanceof SupportApiError && (error.status === 401 || error.status === 403))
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
    window.addEventListener("support:session-ended", ended);
    return () => window.removeEventListener("support:session-ended", ended);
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
    <SupportShell>
      <Outlet />
    </SupportShell>
  );
}
export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginRoute />} />
      <Route element={<AuthenticatedLayout />}>
        <Route path="/" element={<QueuesRoute />} />
        <Route path="/tickets" element={<TicketsRoute />} />
        <Route path="/tickets/:id" element={<TicketDetailRoute />} />
        <Route path="/security" element={<SecurityRoute />} />
        <Route path="/competitions" element={<SupportCompetitionsRoute />} />
      </Route>
      <Route
        path="*"
        element={
          <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6">
            <h1 className="text-2xl font-semibold">Page not found</h1>
            <a href="/" className="underline">
              Return to overview
            </a>
          </main>
        }
      />
    </Routes>
  );
}
