import { Route, Routes } from "react-router-dom";
import { ForgotPasswordRoute } from "../routes/forgot-password-route";
import { LandingRoute } from "../routes/landing-route";
import { LoginRoute } from "../routes/login-route";
import { NotFoundRoute } from "../routes/not-found-route";
import { RegisterRoute } from "../routes/register-route";
import { ResetPasswordRoute } from "../routes/reset-password-route";
import { TraderShellRoute } from "../routes/trader-shell-route";
import { VerifyEmailRoute } from "../routes/verify-email-route";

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
      <Route path="*" element={<NotFoundRoute />} />
    </Routes>
  );
}
