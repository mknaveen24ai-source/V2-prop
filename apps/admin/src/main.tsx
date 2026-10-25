import "./lib/zod-jitless";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { App } from "./app/app";
import { initErrorTracking } from "./lib/error-tracking";
import "./styles/app.css";

initErrorTracking();

const root = document.getElementById("root");
if (root === null) throw new Error("Application root element is missing");
createRoot(root).render(
  <StrictMode>
    <ThemeProvider>
      <TooltipProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </TooltipProvider>
    </ThemeProvider>
  </StrictMode>,
);
