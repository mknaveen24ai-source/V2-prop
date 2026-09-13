import { Route, Routes } from "react-router-dom";
import { LandingRoute } from "../routes/landing-route";
import { NotFoundRoute } from "../routes/not-found-route";
import { TraderShellRoute } from "../routes/trader-shell-route";

export function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingRoute />} />
      <Route path="/app" element={<TraderShellRoute />} />
      <Route path="*" element={<NotFoundRoute />} />
    </Routes>
  );
}
