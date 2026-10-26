import { Route, Routes, Link } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { MarketingHeader } from "./components/marketing-header";
import { MarketingFooter } from "./components/marketing-footer";
import { Metadata, RouteFocus } from "./components/metadata";
import { ContactCta, PageIntro } from "./components/editorial";
import { LEGACY_THEME_KEY, THEME_KEY } from "./data/site";
import { HomeRoute } from "./routes/home-route";
import { AboutRoute } from "./routes/about-route";
import { PlatformRoute } from "./routes/platform-route";
import { EvaluationRoute } from "./routes/evaluation-route";
import { AnalyticsRoute } from "./routes/analytics-route";
import { AiRoadmapRoute } from "./routes/ai-roadmap-route";
import { ContactRoute } from "./routes/contact-route";
import { PrivacyRoute } from "./routes/privacy-route";
import { TermsRoute } from "./routes/terms-route";
import { RiskDisclosureRoute } from "./routes/risk-disclosure-route";
import { RefundRoute } from "./routes/refund-route";
import { PayoutTermsRoute } from "./routes/payout-terms-route";

export function App() {
  return (
    <ThemeProvider storageKey={THEME_KEY} legacyStorageKey={LEGACY_THEME_KEY}>
      <TooltipProvider>
        <Metadata />
        <RouteFocus />
        <div className="marketing-site">
          <a className="skip-link" href="#main-content">
            Skip to content
          </a>
          <MarketingHeader />
          <main id="main-content" tabIndex={-1}>
            <Routes>
              <Route path="/" element={<HomeRoute />} />
              <Route path="/about" element={<AboutRoute />} />
              <Route path="/platform" element={<PlatformRoute />} />
              <Route path="/evaluation" element={<EvaluationRoute />} />
              <Route path="/analytics" element={<AnalyticsRoute />} />
              <Route path="/ai-roadmap" element={<AiRoadmapRoute />} />
              <Route path="/contact" element={<ContactRoute />} />
              <Route path="/privacy" element={<PrivacyRoute />} />
              <Route path="/terms" element={<TermsRoute />} />
              <Route path="/risk-disclosure" element={<RiskDisclosureRoute />} />
              <Route path="/refund" element={<RefundRoute />} />
              <Route path="/payout-terms" element={<PayoutTermsRoute />} />
              <Route
                path="*"
                element={
                  <PageIntro category="Page not found" title="Let's find your way back.">
                    <p>
                      This page is unavailable.{" "}
                      <Link to="/">Return to the Prop Venturas homepage</Link>.
                    </p>
                  </PageIntro>
                }
              />
            </Routes>
            <ContactCta />
          </main>
          <MarketingFooter />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );
}
