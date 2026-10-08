import { createRoot, hydrateRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { App } from "./app";
import "./styles/marketing.css";

const root = document.getElementById("root");
if (root === null) throw new Error("Marketing root element is missing");
const app = (
  <BrowserRouter>
    <App />
  </BrowserRouter>
);
if (root.dataset["prerendered"] === "true") {
  hydrateRoot(root, app);
} else {
  createRoot(root).render(app);
}
