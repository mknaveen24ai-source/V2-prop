import * as trader from "./trader.js";
import * as admin from "./admin.js";
import * as support from "./support.js";
import {
  esc,
  icon,
  button,
  link,
  badge,
  panel,
  metric,
  table,
  field,
  select,
  alert,
  chart,
  kv,
  empty,
  pageHead,
} from "./shared.js";

const modules = { trader, admin, support };
const roleNames = {
  trader: "Trader portal",
  admin: "Admin portal",
  support: "Support portal",
  studio: "Design studio",
};
const studioRoutes = [
  { id: "system", title: "Design system", group: "Foundations", icon: "grid" },
  { id: "sitemap", title: "Portal sitemaps", group: "Foundations", icon: "file" },
  { id: "flows", title: "Connected journeys", group: "Prototype", icon: "link" },
  { id: "states", title: "States & accessibility", group: "Prototype", icon: "activity" },
  { id: "handoff", title: "Developer handoff", group: "Delivery", icon: "monitor" },
];
const state = {
  accountId: "PV-25018",
  accounts: [
    {
      id: "PV-25018",
      label: "One-Step $25K",
      size: "$25,000",
      balance: "$26,420.00",
      equity: "$26,512.50",
      pnl: "+$92.50",
      floating: "+$92.50",
      realized: "+$1,420.00",
      dailyReference: "$26,420.00",
      dailyFloor: "$25,891.60",
      riskFloor: "$25,363.20",
      targetProgress: "50.42%",
      profit: "6.05%",
      stage: "Evaluation",
      status: "Active",
      target: "$28,000.00",
      remaining: "$1,487.50",
      dailyBuffer: "$620.90",
      riskBuffer: "$1,149.30",
    },
    {
      id: "PV-10042",
      label: "One-Step $100K",
      size: "$100,000",
      balance: "$101,850.00",
      equity: "$101,720.00",
      pnl: "−$130.00",
      floating: "−$130.00",
      realized: "+$1,850.00",
      dailyReference: "$101,850.00",
      dailyFloor: "$99,813.00",
      riskFloor: "$97,776.00",
      targetProgress: "14.33%",
      profit: "1.72%",
      stage: "Evaluation",
      status: "Active",
      target: "$112,000.00",
      remaining: "$10,280.00",
      dailyBuffer: "$1,907.00",
      riskBuffer: "$3,944.00",
    },
    {
      id: "PV-F5008",
      label: "Funded $50K",
      size: "$50,000",
      balance: "$52,400.00",
      equity: "$52,400.00",
      pnl: "$0.00",
      floating: "$0.00",
      realized: "+$2,400.00",
      dailyReference: "Not applicable",
      dailyFloor: "Not applicable",
      riskFloor: "$49,000.00",
      targetProgress: "Not applicable",
      profit: "4.80%",
      stage: "Funded",
      status: "Active",
      target: "Not applicable",
      remaining: "Not applicable",
      dailyBuffer: "Not applicable",
      riskBuffer: "$3,400.00",
    },
  ],
  paymentStatus: "Awaiting payment",
  reviewStatus: "Pending review",
  kycStatus: "Not submitted",
  payoutStatus: "Not requested",
  tickets: [
    {
      id: "TK-2048",
      subject: "Renewal payment awaiting confirmation",
      traderId: "PV-1042",
      customer: "Maya Chen",
      category: "Billing",
      status: "Open",
      priority: "Normal",
      assigned: "Unassigned",
      updated: "23 Oct 2026, 09:42 UTC",
      messages: [
        {
          author: "trader",
          text: "My renewal invoice shows payment detected. Can you check the confirmation status?",
          time: "09:42 UTC",
          internal: false,
        },
      ],
    },
  ],
};
let collapsed = false;
let toastTimer;
let lastFocus;
const dialog = document.querySelector("#modal");
const navDialog = document.querySelector("#nav-dialog");

function route() {
  const parts = location.hash
    .replace(/^#\/?/, "")
    .split("/")
    .map((v) => decodeURIComponent(v));
  const role = Object.hasOwn(roleNames, parts[0]) ? parts[0] : "trader";
  const page = parts[1] || (role === "studio" ? "system" : "overview");
  const detail =
    parts.slice(2).join("/") ||
    (page === "ticket" && (role === "trader" || role === "support") ? "TK-2048" : "");
  return { role, page, detail };
}
function navigate(hash) {
  closeModal();
  navDialog.close();
  if (location.hash === hash) render();
  else location.hash = hash;
}
function toast(message) {
  const el = document.querySelector("#toast");
  el.textContent = message;
  el.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("visible"), 5000);
}
function modal(title, html, options = {}) {
  if (dialog.open) dialog.close();
  lastFocus = document.activeElement;
  dialog.className = options.className || "";
  dialog.innerHTML = `<header class="modal-head"><h2 id="modal-title">${esc(title)}</h2>${button(icon("close"), "close-modal", "ghost", 'aria-label="Close dialog"')}</header><div class="modal-body">${html}</div>`;
  dialog.showModal();
  const first = dialog.querySelector('input:not([type="hidden"]),textarea,select');
  if (first) first.focus();
}
function closeModal() {
  if (dialog.open) dialog.close();
}
dialog.addEventListener("close", () => {
  if (lastFocus?.isConnected) lastFocus.focus();
  else document.querySelector("#main-content")?.focus({ preventScroll: true });
});
dialog.addEventListener("click", (e) => {
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  }
});
navDialog.addEventListener("click", (e) => {
  if (e.target === navDialog) navDialog.close();
});

function navHTML(role, page, mobile = false) {
  const routes = role === "studio" ? studioRoutes : modules[role].routes;
  let group = "";
  const links = routes
    .filter((r) => !r.hidden)
    .map((r) => {
      const heading =
        group !== r.group ? `<span class="nav-group">${esc(r.group || "Workspace")}</span>` : "";
      group = r.group;
      return `${heading}<a class="nav-link" href="#/${role}/${esc(r.id)}" title="${esc(r.title)}" ${page === r.id ? 'aria-current="page"' : ""}>${icon(r.icon || "grid")}<span class="nav-label">${esc(r.title)}</span></a>`;
    })
    .join("");
  return `<aside class="sidebar"><a class="brand" href="#/${role}/${role === "studio" ? "system" : "overview"}" aria-label="Prop Venturas ${esc(roleNames[role])}"><span class="brand-mark" aria-hidden="true">V</span><span class="brand-name">PROP VENTURAS<span>TRADING, WITH PURPOSE</span></span></a><div class="portal-label"><span class="status-dot"></span>${esc(roleNames[role])}</div><nav class="sidebar-nav" aria-label="${esc(roleNames[role])}">${links}</nav><div class="sidebar-bottom">${button(icon(mobile ? "close" : "menu") + `<span class="collapse-label">${mobile ? "Close navigation" : collapsed ? "Expand sidebar" : "Collapse sidebar"}</span>`, mobile ? "close-nav" : "collapse", "ghost", `aria-label="${mobile ? "Close navigation" : "Toggle sidebar"}" ${mobile ? "" : `aria-expanded="${!collapsed}"`}`)}<p>Simulated accounts. Real discipline.<br>All figures in this prototype are sample data.</p></div></aside>`;
}
function render() {
  const r = route();
  const routes = r.role === "studio" ? studioRoutes : modules[r.role].routes;
  const current = routes.find((x) => x.id === r.page);
  const ctx = { ...r, state, navigate, rerender: render, toast, modal, closeModal };
  let content;
  try {
    content = r.role === "studio" ? studioPage(ctx) : modules[r.role].render(ctx);
  } catch (e) {
    console.error(e);
    content = empty(
      "This preview could not be displayed",
      "The design preview encountered an error. Use the route index to continue.",
      link("Open route index", "#/studio/sitemap"),
    );
  }
  const isAuth =
    /^(login|register|verify-email|forgot-password|reset-password|session-expired|invitation|expired-link|invalid-reset)$/.test(
      r.page,
    );
  document.title = `${current?.title || r.page.replaceAll("-", " ")} · Prop Venturas prototype`;
  document.querySelector("#app").innerHTML =
    `<div class="prototype-bar"><div class="prototype-caption"><b>Design prototype</b><span>SAMPLE DATA · No live transactions</span></div><nav class="prototype-portals" aria-label="Prototype role switcher">${Object.entries(
      roleNames,
    )
      .map(
        ([key, label]) =>
          `<a href="#/${key}/${key === "studio" ? "system" : "overview"}" ${r.role === key ? 'aria-current="true"' : ""}>${esc(label.replace(" portal", "").replace("Design studio", "Design studio"))}</a>`,
      )
      .join(
        "",
      )}</nav></div><div class="app-shell ${collapsed ? "is-collapsed" : ""} portal-${r.role} ${isAuth ? "auth-layout" : ""}">${navHTML(r.role, r.page)}<div class="workspace"><header class="workspace-header"><div class="row">${button(icon("menu"), "open-nav", "ghost btn-icon mobile-menu", 'aria-label="Open navigation" aria-haspopup="dialog"')}<div class="breadcrumb"><span>${esc(roleNames[r.role])}</span>${icon("chevron")}<b>${esc(current?.title || r.page.replaceAll("-", " "))}</b></div></div><div class="header-actions">${r.role === "trader" ? `<label class="sr-only" for="account-context">Selected account</label><select id="account-context" class="account-switch" data-action="account-change">${state.accounts.map((a) => `<option value="${esc(a.id)}" ${state.accountId === a.id ? "selected" : ""}>${esc(a.label)} · ${esc(a.id)}</option>`).join("")}</select>` : badge("Sample workspace", "neutral")}<span class="header-separator"></span>${button(icon(document.documentElement.dataset.theme === "dark" ? "sun" : "moon"), "theme", "ghost btn-icon", 'aria-label="Toggle light and dark theme"')}${button(icon("bell"), "notifications", "ghost btn-icon header-notifications", 'aria-label="View notifications"')}${button('<span class="avatar">' + (r.role === "trader" ? "MC" : "AM") + "</span>", "profile-menu", "ghost btn-icon header-profile", 'aria-label="Open profile menu" aria-haspopup="dialog"')}</div></header><main id="main-content" class="page-content" tabindex="-1">${content}</main><footer class="app-footer"><span>Prop Venturas · Simulated trading evaluation</span><span>SAMPLE DATA <span aria-hidden="true">/</span> <a href="#/studio/flows">Explore the journeys</a> <span aria-hidden="true">/</span> <a href="#/studio/handoff">Design handoff</a></span></footer></div></div>`;
}

const flows = [
  [
    "Purchase a challenge",
    "Account selection updates the weekly price and rule examples. Payment detection, confirmation and activation remain separate.",
    [
      ["Login", "trader/login"],
      ["Overview", "trader/overview"],
      ["Select $25K", "trader/challenges"],
      ["Checkout", "trader/checkout"],
      ["Invoice & states", "trader/invoice"],
      ["Return to account", "trader/overview"],
    ],
  ],
  [
    "Place and manage a trade",
    "An acknowledged request is not a confirmed fill. Explore rejection, unavailable quotes and uncertain responses.",
    [
      ["Overview", "trader/overview"],
      ["Trading terminal", "trader/terminal"],
      ["Position management", "trader/terminal"],
      ["Trade history", "trader/history"],
    ],
  ],
  [
    "Evaluation to funded",
    "Profit target achievement opens evidence review; funding still depends on the review, KYC and activation requirements.",
    [
      ["Challenge progress", "trader/overview"],
      ["Review queue", "admin/reviews"],
      ["Review evidence", "admin/review"],
      ["Identity requirements", "trader/kyc"],
      ["Funded account", "trader/funded"],
    ],
  ],
  [
    "Renew a subscription",
    "Compare entitlement and trading status, including closed payment windows and funded unlock charges.",
    [
      ["Subscriptions", "trader/subscriptions"],
      ["Review renewal", "trader/checkout"],
      ["Invoice", "trader/invoice"],
      ["Updated entitlement", "trader/subscriptions"],
    ],
  ],
  [
    "Request and review a payout",
    "A request enters a review queue. Paid evidence records an external transfer; the prototype sends no funds.",
    [
      ["Eligibility", "trader/payouts"],
      ["Request & confirmation", "trader/payouts"],
      ["Operations review", "admin/payouts"],
      ["Recorded outcome", "trader/payouts"],
    ],
  ],
  [
    "Trader and support conversation",
    "Public replies cross the role boundary. Internal agent notes stay inside the support workspace.",
    [
      ["Create ticket", "trader/new-ticket"],
      ["Agent queue", "support/tickets"],
      ["Claim & reply", "support/ticket/TK-2048"],
      ["Trader conversation", "trader/ticket/TK-2048"],
      ["Resolve or reopen", "support/ticket/TK-2048"],
    ],
  ],
  [
    "Review a challenge",
    "Inspect the purchased rules, flat-account evidence, qualification snapshot and decision history.",
    [
      ["Admin overview", "admin/overview"],
      ["Challenge queue", "admin/reviews"],
      ["Evidence & decision", "admin/review"],
      ["Trader result", "trader/overview"],
    ],
  ],
  [
    "Submit and review identity",
    "Use the supported document categories and an explicit start-review and decision sequence.",
    [
      ["Identity submission", "trader/kyc"],
      ["KYC queue", "admin/kyc"],
      ["Protected review", "admin/kyc-case"],
      ["Trader status", "trader/kyc"],
    ],
  ],
  [
    "Investigate a payment",
    "Provider observations, reconciliation evidence and fulfillment are separate sections and separate outcomes.",
    [
      ["Payment ledger", "admin/payments"],
      ["Investigation", "admin/payment"],
      ["Reconcile & audit", "admin/payment"],
      ["Audit trail", "admin/audit"],
    ],
  ],
  [
    "Join a competition",
    "Registration eligibility, live versus final standings and reward readiness remain separate.",
    [
      ["Discover", "trader/competitions"],
      ["Competition rules", "trader/competition"],
      ["Leaderboard", "trader/leaderboard"],
      ["Reward eligibility", "trader/competition"],
      ["Support investigation", "support/competitions"],
    ],
  ],
];

function studioPage(ctx) {
  switch (ctx.page) {
    case "sitemap":
      return (
        pageHead(
          "Three portals. One coherent platform.",
          "Every listed destination opens a purpose-built screen. Child routes, authentication and operational details are included.",
        ) +
        Object.entries(modules)
          .map(([role, m]) =>
            panel(
              roleNames[role],
              `<p class="small muted" style="margin-bottom:16px">${m.routes.length} design destinations · ${role === "support" ? "Read-only customer context and ticket operations" : role === "admin" ? "Permission-led operations and durable evidence" : "Account context, trading and customer journeys"}</p><div class="studio-route-list">${m.routes.map((r) => `<a href="#/${role}/${esc(r.id)}"><span>${esc(r.title)}</span>${icon("arrow")}</a>`).join("")}</div>`,
            ),
          )
          .join("")
      );
    case "flows":
      return (
        pageHead(
          "Follow the whole journey.",
          "Ten connected workflows across Trader, Admin and Support. Use the role switcher to inspect the same sample record from each perspective.",
        ) +
        flows
          .map((f, i) =>
            panel(
              `${String(i + 1).padStart(2, "0")} · ${f[0]}`,
              `<p class="small muted" style="margin-bottom:18px">${f[1]}</p><div class="flow-step">${f[2].map(([label, path], j) => `${j ? icon("chevron") : ""}<a href="#/${path}">${label}</a>`).join("")}</div>`,
            ),
          )
          .join("")
      );
    case "states":
      return (
        pageHead(
          "Trust lives in the details.",
          "A reference gallery for loading, empty, error, restricted and uncertain states. Portal-specific controls demonstrate the financial and operational branches.",
        ) +
        panel(
          "Resource state gallery",
          `<div class="row" style="margin-bottom:20px">${["Loading", "Empty", "Error", "Restricted", "Uncertain", "Success"].map((s) => button(s, "studio-state", state.studioState === s ? "primary" : "secondary", `data-value="${s}"`)).join("")}</div><div id="state-preview">${stateGallery(state.studioState || "Loading")}</div>`,
        ) +
        panel(
          "Status language",
          `<div class="row">${badge("Active", "positive")}${badge("Payment detected", "info")}${badge("Pending review", "warning")}${badge("Trading restricted", "negative")}${badge("No observation", "neutral")}${badge("Selected account", "brand")}</div><p class="small muted" style="margin-top:18px">Signal Orange indicates selection and navigation. Teal indicates positive financial or operational outcomes. Every status has a text label.</p>`,
        ) +
        panel(
          "Keyboard, motion and responsive behavior",
          kv([
            ["Navigation", "Native links, visible focus and a skip link"],
            ["Dialogs", "Native modal dialog, Escape close and focus restoration"],
            ["Mobile navigation", "Modal drawer at widths below 1024px"],
            ["Dense tables", "Labelled horizontal scroll regions"],
            ["Financial values", "Exact fixture text; chart geometry stays illustrative"],
            ["Reduced motion", "System preference disables animation and transitions"],
            ["Frame targets", "1440 / 1280 / 1024 / 768 / 390 / 320 pixels"],
            ["Privacy", "No real uploads, tokens, passwords or wallet destinations"],
          ]),
        ) +
        alert(
          "Accessibility handoff",
          "Automated and manual prototype checks are recorded in VERIFICATION.md. A production WCAG audit and assistive-technology review remain implementation work.",
          "info",
        )
      );
    case "handoff":
      return (
        pageHead(
          "Designed to become a real product.",
          "A source-aware design package for the existing React / Vite / TypeScript applications.",
        ) +
        panel(
          "Package contents",
          table(
            ["Artifact", "Purpose"],
            [
              [
                '<a href="./SOURCE-BRIEF.md">SOURCE-BRIEF.md</a>',
                "The complete original specification, preserved verbatim",
              ],
              [
                '<a href="./SITEMAPS.md">SITEMAPS.md</a>',
                "All prototype destinations mapped to existing application routes",
              ],
              [
                '<a href="./FIGMA-HANDOFF.md">FIGMA-HANDOFF.md</a>',
                "Frame names, Auto Layout, variables and component variants",
              ],
              [
                '<a href="./README.md">README.md</a>',
                "Run locally, explore journeys, sample-data boundaries",
              ],
              [
                '<a href="./VERIFICATION.md">VERIFICATION.md</a>',
                "Measured browser checks and remaining delivery limits",
              ],
            ],
          ),
        ) +
        panel(
          "Implementation boundaries",
          kv([
            ["Trader application", "apps/web — React / Vite / TypeScript"],
            ["Operations application", "apps/admin — existing permissions and review APIs"],
            ["Support application", "apps/support — ticket operations and permitted context"],
            ["Shared components", "Map the design components to @propfirm/ui"],
            [
              "Finance and risk",
              "Server decimal strings and authoritative state remain controlling",
            ],
            ["Prototype runtime", "Dependency-free browser modules; in-memory sample state"],
            [
              "Figma delivery",
              "Figma reconstruction specifications; no native .fig file was generated",
            ],
            ["Publication", "Local artifact only; no deployment or Git publication"],
          ]),
        ) +
        alert(
          "Explicit source conflicts",
          "The official design system supplies the palette and typography. The master brief supplies the workflows and product design policy. Financial terms, payout shares, document fields and operational permissions must be resolved against the authoritative server contract at implementation. Portal handoff files record the inspected differences.",
          "warning",
        )
      );
    default:
      return (
        pageHead(
          "A clearer view. A stronger decision.",
          "Prop Venturas platform design system. A shared foundation for traders, operations and customer support.",
          link("Explore the journeys", "#/studio/flows", "primary"),
        ) +
        `<section class="studio-hero"><div><span class="chip">Platform design / 2026</span><h2 style="margin-top:22px">Trade beyond limits.</h2><p>Account context stays close to risk. Financial states stay distinct. Operational evidence leads every privileged decision.</p><div class="row" style="margin-top:24px">${link("Open Trader portal", "#/trader/overview", "primary")}${link("View all screens", "#/studio/sitemap")}</div></div><div class="stack">${panel("Selected account", `<div class="row-between"><span class="mono">PV-25018</span>${badge("Active evaluation", "positive")}</div><div style="margin-top:20px">${metric("Current equity", "$26,512.50", "SAMPLE DATA · Simulated account")}</div><div class="divider"></div><div class="row-between small"><span class="muted">Progress to 12% target</span><strong>50.42%</strong></div><div class="progress" style="margin-top:10px"><span style="width:50.42%"></span></div>`)}</div></section>` +
        panel(
          "Color with a purpose",
          `<div class="studio-token-grid">${[
            [
              "Canvas",
              "var(--bg)",
              "var(--text)",
              document.documentElement.dataset.theme === "light" ? "#FAFAFA" : "#090909",
            ],
            [
              "Sidebar",
              "var(--sidebar)",
              "var(--text)",
              document.documentElement.dataset.theme === "light" ? "#FFFFFF" : "#111111",
            ],
            [
              "Panels",
              "var(--card)",
              "var(--text)",
              document.documentElement.dataset.theme === "light" ? "#F2F2F2" : "#171717",
            ],
            [
              "Elevated",
              "var(--surface)",
              "var(--text)",
              document.documentElement.dataset.theme === "light" ? "#FFFFFF" : "#202020",
            ],
            ["Signal Orange", "#d94a00", "#090909", "#D94A00"],
            ["Positive", "var(--positive-soft)", "var(--positive)", "Teal"],
            ["Warning", "var(--warning-soft)", "var(--warning)", "Amber"],
            ["Negative", "var(--negative-soft)", "var(--negative)", "Rose"],
          ]
            .map(
              ([n, b, c, h]) =>
                `<div class="studio-swatch" style="background:${b};color:${c}"><strong>${n}</strong><small>${h}</small></div>`,
            )
            .join(
              "",
            )}</div><p class="small muted" style="margin-top:16px">60 / 30 / 10 sets the overall visual balance. Neutral layers organize the workspace; Signal Orange is concentrated in primary actions, charts and brand elements. Teal, rose, amber and blue carry distinct semantic meaning in both themes.</p>`,
        ) +
        `<div class="grid-2">${panel("Typography & rhythm", `<div class="stack"><div><div class="studio-type-page">Every figure matters.</div><p class="small" style="margin-top:8px">Space Grotesk · 32 / 38 · semibold</p></div><div><h2>Make the next action clear</h2><p class="small" style="margin-top:6px">Space Grotesk · 22 / 28 · semibold</p></div><div class="metric-value">$26,512.50</div><p class="small">Tabular figures · exact values · 8px primary spacing</p><p class="small muted">Space Grotesk for headings. Inter for words and UI. IBM Plex Mono for trading numbers. All fonts are bundled locally.</p></div>`)}${panel("Components in context", `<div class="stack"><div class="row">${button("Primary action", "studio-component", "primary")}${button("Secondary action", "studio-component")}${button("Unavailable", "", "secondary", "disabled")}</div><div class="row">${badge("Active", "positive")}${badge("Review pending", "warning")}${badge("Restricted", "negative")}</div>${field("Account reference", "design-account", "text", "PV-25018")}${alert("Acknowledge the request", "Execution and settlement remain separate from a successful submission.", "info")}</div>`)}</div>` +
        panel(
          "Made for three different jobs",
          `<div class="grid-3">${[
            [
              "trader",
              "Trade with context",
              "Selected-account progress, exact risk buffers and a focused trading workspace.",
            ],
            [
              "admin",
              "Operate with evidence",
              "Dense records, explicit permissions and deliberate financial decisions.",
            ],
            [
              "support",
              "Resolve with confidence",
              "A calm conversation workspace with a clear public / internal boundary.",
            ],
          ]
            .map(
              ([r, h, p]) =>
                `<div class="stack"><h3>${h}</h3><p class="small">${p}</p>${link("Open " + roleNames[r], "#/" + r + "/overview")}</div>`,
            )
            .join("")}</div>`,
        )
      );
  }
}
function stateGallery(stateName) {
  if (stateName === "Loading")
    return `<div aria-busy="true" role="status" class="stack"><p class="small">Loading account details…</p><div class="skeleton" style="width:40%;height:30px"></div><div class="skeleton"></div><div class="skeleton" style="width:70%"></div></div>`;
  if (stateName === "Empty")
    return empty(
      "Your next challenge starts here",
      "Choose an account size to explore the evaluation rules and weekly price.",
      link("Choose a challenge", "#/trader/challenges", "primary"),
    );
  if (stateName === "Error")
    return alert(
      "Account details could not be loaded",
      "Your balance and risk status are unavailable. Retry the read before making a trading decision. " +
        button("Retry preview", "studio-state-retry"),
      "negative",
    );
  if (stateName === "Restricted")
    return alert(
      "Trading is restricted",
      "A billing lock prevents new trading. Risk state remains a separate account fact. " +
        link("View subscription", "#/trader/subscriptions"),
      "warning",
    );
  if (stateName === "Uncertain")
    return alert(
      "The outcome is not confirmed",
      "The request timed out after submission. Refresh authoritative status before submitting another request.",
      "warning",
    );
  return alert(
    "Read completed",
    "The sample account details are available. This preview is not a live server observation.",
    "positive",
  );
}

async function dispatch(event) {
  const el = event.target.closest("[data-action]");
  if (!el) return;
  if (event.type === "click" && el.tagName === "BUTTON" && el.type === "submit" && el.form) return;
  if (event.type === "click" && /^(SELECT|INPUT|TEXTAREA|FORM)$/.test(el.tagName)) return;
  if (event.type === "change" && !/^(SELECT|INPUT|TEXTAREA)$/.test(el.tagName)) return;
  if (event.type === "submit" && el.tagName !== "FORM") return;
  event.preventDefault();
  const name = el.dataset.action;
  const r = route();
  const ctx = { ...r, state, navigate, rerender: render, toast, modal, closeModal };
  if (name === "skip-content") {
    document.querySelector("#main-content")?.focus();
    document.querySelector("#main-content")?.scrollIntoView({ block: "start" });
    return;
  }
  if (name === "theme") {
    document.documentElement.dataset.theme =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    render();
    return;
  }
  if (name === "collapse") {
    collapsed = !collapsed;
    render();
    return;
  }
  if (name === "open-nav") {
    navDialog.innerHTML = navHTML(r.role, r.page, true);
    navDialog.showModal();
    return;
  }
  if (name === "close-nav") {
    navDialog.close();
    return;
  }
  if (name === "close-modal") {
    closeModal();
    return;
  }
  if (name === "account-change") {
    state.accountId = el.value;
    render();
    toast("Selected account updated to " + state.accountId);
    return;
  }
  if (name === "notifications") {
    modal(
      "Workspace notifications",
      `<div class="stack">${alert("SAMPLE DATA", "Illustrative notifications. No live account activity is being monitored.")}<ul class="timeline"><li><strong>Weekly payment window</strong><p>Saturday 00:00 to Sunday 23:59 UTC. Eligibility is always checked by the server.</p></li><li><strong>Your evaluation is active</strong><p>Target progress is distinct from qualification and Admin approval.</p></li></ul>${link("View subscriptions", "#/trader/subscriptions")}</div>`,
    );
    return;
  }
  if (name === "profile-menu") {
    modal(
      r.role === "trader" ? "Maya Chen" : "Alex Morgan",
      `<div class="stack"><p>SAMPLE DATA · ${esc(roleNames[r.role])}</p>${link("Profile", r.role === "trader" ? "#/trader/profile" : `#/${r.role === "studio" ? "admin" : r.role}/security`)}${link("Security", `#/${r.role === "studio" ? "admin" : r.role}/security`)}${link("Sign out of sample workspace", `#/${r.role === "studio" ? "admin" : r.role}/login`, "danger")}</div>`,
    );
    return;
  }
  if (name === "studio-state") {
    state.studioState = el.dataset.value;
    render();
    return;
  }
  if (name === "studio-state-retry") {
    state.studioState = "Success";
    render();
    toast("Sample read completed.");
    return;
  }
  if (name === "studio-component") {
    toast("Component interaction preview. Open a portal to explore its full workflow.");
    return;
  }
  try {
    const handled = modules[r.role] ? await modules[r.role].action(name, el, event, ctx) : false;
    if (!handled) console.warn("Unhandled prototype action", name);
  } catch (e) {
    console.error(e);
    toast("This sample interaction could not be completed.");
  }
}
document.addEventListener("click", dispatch);
document.addEventListener("change", dispatch);
document.addEventListener("submit", dispatch);
document.addEventListener("click", (event) => {
  const anchor = event.target.closest('a[href^="#/"]');
  if (anchor) {
    closeModal();
    navDialog.close();
  }
});
window.addEventListener("hashchange", () => {
  render();
  window.scrollTo(0, 0);
  document.querySelector("#main-content")?.focus({ preventScroll: true });
});
if (!location.hash || location.hash === "#") location.hash = "#/trader/overview";
render();
