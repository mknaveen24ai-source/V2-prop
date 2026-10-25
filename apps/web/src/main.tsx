import "./lib/zod-jitless";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { App } from "./app/app";
import { AppErrorBoundary } from "./components/app-error-boundary";
import { initErrorTracking } from "./lib/error-tracking";
import "./styles/app.css";

initErrorTracking();

const rootElement = document.getElementById("root");

if (rootElement === null) {
  throw new Error("Application root element is missing");
}

createRoot(rootElement).render(
  <AppErrorBoundary>
    <StrictMode>
      <ThemeProvider>
        <TooltipProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </TooltipProvider>
      </ThemeProvider>
    </StrictMode>
  </AppErrorBoundary>,
);
