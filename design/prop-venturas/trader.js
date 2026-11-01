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
  tabs,
  empty,
  pageHead,
} from "./shared.js";

export const routes = [
  { id: "overview", title: "Overview", group: "Workspace", icon: "overview" },
  { id: "challenges", title: "Challenges", group: "Workspace", icon: "layers" },
  { id: "terminal", title: "Trading Terminal", group: "Workspace", icon: "chart" },
  { id: "history", title: "Trade History", group: "Workspace", icon: "history" },
  { id: "analytics", title: "Analytics", group: "Workspace", icon: "analytics" },
  { id: "subscriptions", title: "Weekly Subscriptions", group: "Account", icon: "calendar" },
  { id: "funded", title: "Funded Accounts", group: "Account", icon: "shield" },
  { id: "payouts", title: "Payouts", group: "Account", icon: "wallet" },
  { id: "competitions", title: "Competitions", group: "Community", icon: "trophy" },
  { id: "affiliates", title: "Affiliates", group: "Community", icon: "users" },
  { id: "kyc", title: "Identity Verification", group: "Manage", icon: "verified" },
  { id: "support", title: "Support", group: "Manage", icon: "support" },
  { id: "profile", title: "Profile", group: "Manage", icon: "user" },
  { id: "security", title: "Security", group: "Manage", icon: "lock" },
  ...[
    ["checkout", "Checkout"],
    ["invoice", "Payment Status"],
    ["competition", "Competition Details"],
    ["leaderboard", "Leaderboard"],
    ["new-ticket", "New Ticket"],
    ["ticket", "Ticket Conversation"],
    ["login", "Sign In"],
    ["register", "Create Account"],
    ["verify-email", "Verify Email"],
    ["forgot-password", "Forgot Password"],
    ["reset-password", "Reset Password"],
    ["invalid-reset", "Link Expired"],
    ["session-expired", "Session Expired"],
  ].map(([id, title]) => ({ id, title, group: "", hidden: true, icon: "arrow" })),
];
const tiers = [
  {
    size: "$10,000",
    short: "10K",
    fee: "9",
    target: "$1,200",
    daily: "$200",
    drawdown: "$400",
    floor: "$9,600",
    dailyFloor: "$9,800",
    discount: "0.90",
    total: "8.10",
  },
  {
    size: "$25,000",
    short: "25K",
    fee: "19",
    target: "$3,000",
    daily: "$500",
    drawdown: "$1,000",
    floor: "$24,000",
    dailyFloor: "$24,500",
    discount: "1.90",
    total: "17.10",
  },
  {
    size: "$50,000",
    short: "50K",
    fee: "29",
    target: "$6,000",
    daily: "$1,000",
    drawdown: "$2,000",
    floor: "$48,000",
    dailyFloor: "$49,000",
    discount: "2.90",
    total: "26.10",
  },
  {
    size: "$100,000",
    short: "100K",
    fee: "49",
    target: "$12,000",
    daily: "$2,000",
    drawdown: "$4,000",
    floor: "$96,000",
    dailyFloor: "$98,000",
    discount: "4.90",
    total: "44.10",
  },
  {
    size: "$200,000",
    short: "200K",
    fee: "99",
    target: "$24,000",
    daily: "$4,000",
    drawdown: "$8,000",
    floor: "$192,000",
    dailyFloor: "$196,000",
    discount: "9.90",
    total: "89.10",
  },
];
const trades = [
  {
    id: "EX-81942",
    symbol: "EURUSD",
    side: "Buy",
    lot: "0.50",
    entry: "1.08142",
    exit: "1.08426",
    opened: "2026-10-23 08:12:04",
    closed: "2026-10-23 10:24:18",
    gross: "$142.00",
    net: "+$138.50",
    commission: "−$3.50",
    swap: "$0.00",
    win: true,
  },
  {
    id: "EX-81918",
    symbol: "XAUUSD",
    side: "Sell",
    lot: "0.10",
    entry: "2,742.80",
    exit: "2,734.20",
    opened: "2026-10-22 13:40:11",
    closed: "2026-10-22 15:08:42",
    gross: "$86.00",
    net: "+$85.30",
    commission: "−$0.70",
    swap: "$0.00",
    win: true,
  },
  {
    id: "EX-81874",
    symbol: "GBPUSD",
    side: "Buy",
    lot: "0.30",
    entry: "1.29822",
    exit: "1.29614",
    opened: "2026-10-22 09:15:23",
    closed: "2026-10-22 10:41:08",
    gross: "−$62.40",
    net: "−$64.50",
    commission: "−$2.10",
    swap: "$0.00",
    win: false,
  },
  {
    id: "EX-81822",
    symbol: "EURUSD",
    side: "Sell",
    lot: "0.40",
    entry: "1.08524",
    exit: "1.08218",
    opened: "2026-10-21 14:06:12",
    closed: "2026-10-21 16:20:56",
    gross: "$122.40",
    net: "+$119.60",
    commission: "−$2.80",
    swap: "$0.00",
    win: true,
  },
  {
    id: "EX-81789",
    symbol: "USDJPY",
    side: "Buy",
    lot: "0.20",
    entry: "151.284",
    exit: "151.118",
    opened: "2026-10-21 07:30:45",
    closed: "2026-10-21 08:53:12",
    gross: "−$21.96",
    net: "−$23.36",
    commission: "−$1.40",
    swap: "$0.00",
    win: false,
  },
  {
    id: "EX-81740",
    symbol: "XAUUSD",
    side: "Buy",
    lot: "0.10",
    entry: "2,721.40",
    exit: "2,736.80",
    opened: "2026-10-20 11:08:22",
    closed: "2026-10-20 14:34:40",
    gross: "$154.00",
    net: "+$153.30",
    commission: "−$0.70",
    swap: "$0.00",
    win: true,
  },
  {
    id: "EX-81698",
    symbol: "GBPUSD",
    side: "Sell",
    lot: "0.20",
    entry: "1.30286",
    exit: "1.30104",
    opened: "2026-10-19 09:10:14",
    closed: "2026-10-19 11:26:30",
    gross: "$36.40",
    net: "+$35.00",
    commission: "−$1.40",
    swap: "$0.00",
    win: true,
  },
  {
    id: "EX-81610",
    symbol: "EURUSD",
    side: "Buy",
    lot: "0.50",
    entry: "1.08918",
    exit: "1.08724",
    opened: "2026-10-16 13:14:22",
    closed: "2026-10-16 15:02:48",
    gross: "−$97.00",
    net: "−$100.50",
    commission: "−$3.50",
    swap: "$0.00",
    win: false,
  },
];
const paymentStates = [
  "Invoice being created",
  "Awaiting payment",
  "Payment detected",
  "Confirmation pending",
  "Payment confirmed",
  "Account provisioning",
  "Challenge activated",
  "Invoice expired",
  "Payment failed",
  "Manual review",
  "Network unavailable",
  "Settlement outcome uncertain",
];
const dashboardStates = [
  "Active evaluation",
  "No account purchased",
  "Target reached · still trading",
  "Consistency not satisfied",
  "Qualification under review",
  "Challenge failed",
  "Subscription locked",
  "Funded account active",
  "Trading restricted",
];
const terminalStates = [
  "Sample live quotes",
  "Connecting",
  "Reconnecting",
  "Stale quotes",
  "Market closed",
  "Insufficient margin",
  "Risk unavailable",
  "Billing lock",
  "Trading restricted",
  "Account breached",
];
const sample = '<span class="trader-sample">SAMPLE DATA</span>';
const ck = (name, label, checked = false, extra = "") =>
  `<label class="checkbox"><input type="checkbox" name="${esc(name)}" ${checked ? "checked" : ""} ${extra}><span>${label}</span></label>`;
const sel = (label, name, options, value, extra = "") =>
  select(label, name, options, value, `data-action="trader-change" ${extra}`);
const data = (key, value) => `data-${key}="${esc(value)}"`;
const progress = (value, cls = "") =>
  `<div class="progress ${cls}"><span style="width:${value}%"></span></div>`;
const money = (value) => {
  const s = String(value ?? "—");
  if (s === "—" || s.includes("$")) return s;
  const [int, dec] = s.split(".");
  return (
    "$" +
    int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (dec ? "." + dec.padEnd(2, "0").slice(0, 2) : "")
  );
};
function get(ctx) {
  ctx.state.trader ??= {};
  const t = ctx.state.trader;
  t.tier ??= 1;
  t.window ??= "closed";
  t.dashboard ??= "Active evaluation";
  t.terminal ??= "Sample live quotes";
  t.symbol ??= "EURUSD";
  t.side ??= "Buy";
  t.orderType ??= "MARKET";
  t.terminalTab ??= "positions";
  t.kycStep ??= 1;
  t.historySymbol ??= "ALL";
  t.historySide ??= "ALL";
  t.historyPage ??= 1;
  t.historyFrom ??= "2026-10-01";
  t.historyTo ??= "2026-10-23";
  t.analyticsPeriod ??= "30";
  t.analyticsSymbol ??= "ALL";
  t.analyticsView ??= "charts";
  t.ticketFilter ??= "all";
  t.sessions ??= ["current", "chrome", "mobile"];
  t.profile ??= { firstName: "Maya", lastName: "Chen", countryCode: "GB", marketingConsent: false };
  return t;
}
function account(ctx) {
  return (
    ctx.state.accounts.find((x) => x.id === ctx.state.accountId) ||
    ctx.state.accounts[0] || {
      id: "PV-25018",
      size: "25000",
      label: "One-Step · $25K",
      balance: "26420.00",
      equity: "26512.50",
      pnl: "92.50",
      realized: "1420.00",
      profit: "6.05%",
      stage: "Evaluation",
      status: "Active",
      remaining: "1487.50",
      dailyBuffer: "620.90",
      riskBuffer: "1149.30",
    }
  );
}
function selector(ctx) {
  const a = account(ctx);
  return `<div class="trader-account-context"><span class="trader-context-dot"></span><span class="mono">${esc(a.id)}</span><span>${esc(a.label || a.stage || "One-Step evaluation")}</span>${badge(a.status || "Active", "positive")}<span class="trader-context-sample">${sample}</span></div>`;
}
function scenario(label, name, options, value) {
  return `<div class="trader-scenario"><span>${icon("sliders")} Prototype scenario</span>${sel(label, name, options, value)}</div>`;
}
function ruleList(t) {
  return kv([
    ["Profit target", `<strong>12%</strong> · ${t.target}`],
    ["Daily loss allowance", `<strong>2%</strong> · ${t.daily} initially`],
    ["Maximum loss", `<strong>4% trailing</strong> · ${t.drawdown} initially`],
    ["Consistency", "Maximum 35%, inclusive"],
    ["Minimum trading days", "0"],
    ["Evaluation duration", "Unlimited while subscription is valid"],
    ["News trading", "Allowed in evaluation"],
    ["Evaluation phases", "1"],
  ]);
}
function rulesModal(ctx) {
  const t = tiers[get(ctx).tier];
  ctx.modal(
    "One-Step evaluation rules",
    `<div class="trader-rules-lead"><span class="trader-eyebrow">PURCHASED RULE SNAPSHOT · VERSION 3</span><h3>${t.size} One-Step Weekly</h3><p>A precise set of objectives. One evaluation phase.</p></div>${ruleList(t)}<div class="divider"></div><h3>How your risk limits work</h3><p><strong>Daily floor = daily closed-balance reference × 98%.</strong> The reference resets at 00:00 UTC. Initial example: ${t.size} × 98% = ${t.dailyFloor}.</p><p><strong>Trailing floor = captured closed-balance high-water reference × 96%.</strong> It advances when that reference increases and never locks at starting balance. Initial example: ${t.floor}. This is not an intratick equity high-water calculation.</p><p>Executable-side equity at or below either floor breaches the account. Unavailable risk or quote evidence cannot certify trading eligibility.</p><h3>Consistency and qualification</h3><p>Your largest profitable UTC day divided by total net realized profit must be at most 35%, inclusive. Nonpositive total net profit cannot qualify. Reaching the target alone does not grant funding: positions must be flat, working orders settled, and all server checks satisfied. Successful qualification locks trading for independent Admin review.</p><h3>Trading styles and weekly billing</h3><p>Captured evaluation permissions allow EA/bots, scalping, swing, overnight, weekend and copy trading. Market sessions, margin, billing and risk checks still apply. Weekly purchase/renewal is Saturday–Sunday UTC and subject to server eligibility.</p>${alert("Unlimited duration ≠ unlimited entitlement", "Weekly billing, risk rules, account restrictions and any purchased historical snapshot remain authoritative. The interface is a local prototype and cannot create a trading account.", "warning")}`,
    { className: "trader-drawer" },
  );
}
function tradeRows(list, compact = false) {
  return list.map((x) =>
    compact
      ? [
          `<strong>${x.symbol}</strong><div class="small muted">${x.side} · ${x.lot} lots</div>`,
          `<span class="mono">${x.closed.slice(5, 10)} ${x.closed.slice(11, 16)} UTC</span>`,
          `<strong class="mono ${x.win ? "positive" : "negative"}">${x.net}</strong>`,
          button("Details", "trader-trade-detail", "ghost", data("id", x.id)),
        ]
      : [
          `<strong>${x.symbol}</strong><div class="small muted mono">${x.id}</div>`,
          badge(x.side, x.side === "Buy" ? "info" : "warning"),
          `<span class="mono">${x.lot}</span>`,
          `<span class="mono">${x.entry}<br><span class="muted">${x.exit}</span></span>`,
          `<span class="small mono">${x.opened}<br>${x.closed} UTC</span>`,
          `<span class="mono">${x.commission}<br><span class="muted">${x.swap}</span></span>`,
          `<span class="mono">${x.gross}<br><strong class="${x.win ? "positive" : "negative"}">${x.net}</strong></span>`,
          button("View", "trader-trade-detail", "ghost", data("id", x.id)),
        ],
  );
}
function overview(ctx) {
  const t = get(ctx),
    a = account(ctx),
    st = t.dashboard;
  if (a.stage === "Funded") return fundedOverview(ctx);
  const messages = {
    "Active evaluation": [
      "Your next milestone is in reach.",
      "Keep your risk measured. Your One-Step evaluation is active.",
      "Open terminal",
      "#/trader/terminal",
    ],
    "No account purchased": [
      "Your trading journey starts here.",
      "Choose an account size and explore the exact rules before checkout.",
      "Choose a challenge",
      "#/trader/challenges",
    ],
    "Target reached · still trading": [
      "Target reached. Finish with discipline.",
      "Close open positions and settle working orders before qualification can be evaluated.",
      "Review positions",
      "#/trader/terminal",
    ],
    "Consistency not satisfied": [
      "Build a more consistent result.",
      "The sample best profitable day contributes 38.2% of net profit; the inclusive maximum is 35%. Trading remains active.",
      "View analytics",
      "#/trader/analytics",
    ],
    "Qualification under review": [
      "Your evaluation is under review.",
      "Trading is locked while the frozen qualification request is reviewed. Funding is not yet approved.",
      "View review status",
      "#/trader/funded",
    ],
    "Challenge failed": [
      "This evaluation has ended.",
      "A recorded breach ends this account. Historical trades and purchased rules remain available.",
      "View trade history",
      "#/trader/history",
    ],
    "Subscription locked": [
      "Your weekly entitlement needs attention.",
      "Billing eligibility and trading/risk status are separate. Check your next available renewal window.",
      "Manage subscription",
      "#/trader/subscriptions",
    ],
    "Funded account active": [
      "A new chapter. The same discipline.",
      "Your funded account uses a static 2% floor and no daily drawdown limit.",
      "View funded account",
      "#/trader/funded",
    ],
    "Trading restricted": [
      "Trading is temporarily restricted.",
      "No execution is available while account restrictions or risk readiness remain unresolved.",
      "Contact support",
      "#/trader/new-ticket",
    ],
  };
  const m = messages[st];
  return (
    pageHead(
      `Good morning, ${esc(t.profile.firstName)}.`,
      "Your account, in perspective.",
      link("Choose a challenge", "#/trader/challenges") +
        link("Open terminal ↗", "#/trader/terminal", "primary"),
    ) +
    selector(ctx) +
    scenario("Dashboard state", "dashboard", dashboardStates, st) +
    `<section class="trader-welcome"><div><div class="row">${badge(st, st === "Active evaluation" ? "positive" : st.includes("failed") ? "negative" : "warning")}<span class="small muted">ONE-STEP WEEKLY EVALUATION</span></div><h2>${m[0]}</h2><p>${m[1]}</p></div>${link(m[2] + " →", m[3], "primary")}</section>` +
    (st === "No account purchased"
      ? empty(
          "Make your first move",
          "Five account sizes. One transparent evaluation. Weekly plans from $9.",
          link("Explore challenges", "#/trader/challenges", "primary"),
        )
      : `<div class="stats-row">${metric("Current balance", money(a.balance), "Starting balance " + money(a.size))}${metric("Account equity", money(a.equity), "Includes floating P&L")}${metric("Floating P&L", money(a.pnl), "Executable-side valuation", String(a.pnl).includes("−") ? "negative" : "positive")}${metric("Net realized P&L", money(a.realized || "1420.00"), "Settled balance gain", "positive")}</div><div class="trader-overview-main">${panel("Account performance", `<div class="trader-chart-heading"><div><span class="muted small">Equity · USD</span><h3 class="mono">${money(a.equity)} <span class="positive small">↑ ${esc(a.profit)}</span></h3></div><div class="trader-segmented" aria-label="Equity chart period">${["1W", "1M", "ALL"].map((p) => button(p, "trader-equity-period", t.equityPeriod === p ? "primary" : "ghost", data("period", p))).join("")}</div></div>${chart("equity", { height: 225, accountId: a.id, label: `Illustrative equity curve for ${a.id}` })}<div class="trader-chart-foot"><span>01 Oct</span><span>08 Oct</span><span>15 Oct</span><span>23 Oct 2026 · UTC</span></div>`, badge("Illustrative · USD", "neutral"), "trader-performance")}${panel("Your evaluation", `<div class="row-between"><span class="small muted">Profit target</span><strong class="mono">${esc(a.profit)} / 12%</strong></div>${progress(a.id === "PV-10042" ? 14.33 : 50.42)}<div class="row-between small"><span class="muted">Remaining to target</span><strong class="mono">${money(a.remaining)}</strong></div><div class="divider"></div><div class="row-between"><span>Consistency</span><strong class="mono">${st === "Consistency not satisfied" ? "38.2%" : "28.6%"} <span class="muted small">/ 35%</span></strong></div>${progress(st === "Consistency not satisfied" ? 100 : 81, "trader-consistency")}<p class="small muted">Largest profitable UTC day as a share of total net realized profit. Inclusive limit.</p><div class="trader-checklist"><div>${icon("check")} No minimum trading days</div><div>${icon("check")} Weekly entitlement active</div><div>${icon("clock")} Qualification: ${esc(ctx.state.reviewStatus)}</div></div>${button("View purchased rules", "trader-rules", "ghost")}`)}</div><div class="grid-3">${panel(
          "Daily loss protection",
          kv([
            ["Daily reference", money(a.dailyReference || a.balance)],
            ["Allowance", "2% of daily reference"],
            ["Daily floor", money(a.dailyFloor || (a.id === "PV-10042" ? "99813.00" : "25891.60"))],
            ["Remaining daily buffer", `<strong class="mono">${money(a.dailyBuffer)}</strong>`],
          ]) +
            `<p class="small muted">Resets at 00:00 UTC. Equity at or below the floor breaches.</p>`,
        )}${panel(
          "Trailing risk",
          kv([
            ["Reference", "Captured closed-balance high water"],
            ["Allowance", "4% trailing"],
            [
              "Current floor",
              money(a.riskFloor || (a.id === "PV-10042" ? "97776.00" : "25363.20")),
            ],
            ["Available risk buffer", `<strong class="mono">${money(a.riskBuffer)}</strong>`],
          ]) + `<p class="small muted">No trailing lock at starting balance.</p>`,
        )}${panel("Weekly entitlement", `<div class="row-between"><strong>One-Step Weekly</strong>${badge("Active", "positive")}</div><div class="trader-price-line"><strong class="mono">$19</strong><span class="muted">/ week</span></div><p class="small muted">Paid through 25 Oct 2026 · 23:59 UTC</p>${link("Manage subscription →", "#/trader/subscriptions", "ghost")}<p class="small muted">Next payment window: 24–25 Oct · UTC</p>`)}</div><div class="grid-2">${panel("Daily realized P&L", chart("bars", { height: 170, label: "Sample daily realized P&L in USD" }) + `<div class="trader-chart-foot"><span>19 Oct</span><span>20 Oct</span><span>21 Oct</span><span>22 Oct</span><span>23 Oct</span></div>`, link("Analytics ↗", "#/trader/analytics", "ghost"))}${panel("Recent closed trades", table(["Market / side", "Closed · UTC", "Net P&L", ""], tradeRows(accountTrades(ctx).slice(0, 3), true), { caption: "Illustrative recent settled trades" }), link("View all", "#/trader/history", "ghost"))}</div><div class="grid-2">${panel("Trading highlights", `<div class="grid-2"><div><span class="muted small">BEST RECENT TRADE</span><h3 class="positive mono">+$153.30</h3><span class="small">XAUUSD · Buy · 20 Oct</span></div><div><span class="muted small">WORST RECENT TRADE</span><h3 class="negative mono">−$100.50</h3><span class="small">EURUSD · Buy · 16 Oct</span></div></div>`)}${panel("Account activity", `<ol class="timeline"><li><strong>Position closed</strong><span>EURUSD · EX-81942 · 10:24 UTC</span></li><li><strong>Daily risk reference refreshed</strong><span>23 Oct 2026 · 00:00 UTC</span></li><li><strong>Weekly payment confirmed</strong><span>18 Oct 2026 · 12:04 UTC</span></li></ol>`)}</div><div class="trader-section-heading"><h2>Your accounts</h2><span class="muted small">Choose an account to update this workspace</span></div><div class="grid-3">${ctx.state.accounts.map((ac) => `<button class="trader-account-tile ${ac.id === a.id ? "selected" : ""}" data-action="trader-account" data-id="${esc(ac.id)}"><div class="row-between"><span class="mono small">${esc(ac.id)}</span>${badge(ac.status || "Active", "neutral")}</div><h3>${esc(ac.label)}</h3><strong class="mono">${money(ac.equity)}</strong><div class="small muted">Equity · ${esc(ac.stage)} ${ac.id === a.id ? "· Selected" : ""}</div></button>`).join("")}</div>${alert("All dates use UTC", "Weekly purchase and renewal windows are Saturday–Sunday UTC. Your local timezone does not change server eligibility.", "info")}`)
  );
}
function challenges(ctx) {
  const t = get(ctx),
    tier = tiers[t.tier],
    open = t.window === "open";
  return (
    pageHead(
      "Choose your challenge",
      "Select your account size and begin your One-Step evaluation.",
      badge("ONE-STEP WEEKLY", "brand"),
    ) +
    scenario(
      "Purchase-window scenario",
      "window",
      [
        ["closed", "Closed · Friday 23 Oct, UTC"],
        ["open", "Open · Saturday 24 Oct, UTC"],
        ["ineligible", "Window open · Account ineligible"],
        ["unavailable", "Product unavailable"],
      ],
      t.window,
    ) +
    `<div class="trader-catalog-intro"><div><span class="trader-eyebrow">ONE PHASE. YOUR PACE.</span><h2>A clear path to your next level.</h2><p>Choose the capital that fits your strategy. Every tier follows the same transparent rules.</p></div><div class="trader-catalog-promise"><strong>Unlimited</strong><span>evaluation duration*</span></div></div><div class="trader-tier-grid" role="group" aria-label="Challenge account size">${tiers.map((x, i) => `<button class="trader-tier ${t.tier === i ? "selected" : ""}" data-action="trader-tier" data-index="${i}" aria-pressed="${t.tier === i}">${i === 2 ? '<span class="trader-tier-popular">POPULAR CHOICE</span>' : ""}<span class="trader-tier-radio">${t.tier === i ? "✓" : ""}</span><span class="trader-eyebrow">ONE-STEP EVALUATION</span><strong class="trader-tier-size mono">${x.size}</strong><span class="trader-tier-fee"><strong>$${x.fee}</strong><span>/ week</span></span><span class="trader-tier-rules"><span>Profit target <b>${x.target}</b></span><span>Daily loss <b>2%</b></span><span>Trailing loss <b>4%</b></span><span>Consistency <b>≤35%</b></span><span>Duration <b>Unlimited*</b></span></span><span class="trader-tier-select">${t.tier === i ? "Selected account ✓" : "Select " + x.short + " →"}</span><span class="small muted">${t.window === "unavailable" ? "Unavailable" : "Available in eligible UTC window"}</span></button>`).join("")}</div><div class="trader-selection-layout">${panel(
      "Your evaluation objectives",
      `<div class="trader-table-caption">One-Step Weekly · ${tier.size} · Current rule version 3 ${sample}</div>${ruleList(tier)}<div class="divider"></div>${button("View detailed rules →", "trader-rules", "ghost")}${button(t.compare ? "Hide comparison" : "Compare all tiers", "trader-compare", "ghost")}${
        t.compare
          ? table(
              [
                "Account",
                "Weekly fee",
                "12% target",
                "2% initial daily allowance",
                "4% initial trailing allowance",
              ],
              tiers.map((x) => [x.size, "$" + x.fee, x.target, x.daily, x.drawdown]),
              { caption: "All five One-Step tiers use identical percentage rules" },
            )
          : ""
      }`,
    )}${panel("Your selection", `<div class="trader-selection-size mono">${tier.size}</div><p>One-Step Weekly Evaluation</p><div class="row-between trader-summary-price"><span>Weekly subscription</span><strong class="mono">$${tier.fee}<span>/wk</span></strong></div><p class="small muted">Billed weekly. No automatic guarantee of continued trading eligibility.</p>${alert(open ? "Sample purchase window is open" : t.window === "closed" ? "Purchase window is closed" : t.window === "unavailable" ? "This product is unavailable" : "Account is not eligible", open ? "Demo Saturday · 24 Oct 2026. Server must still approve eligibility." : "Purchases and renewals are available Saturday–Sunday UTC, subject to server checks.", open ? "info" : "warning")}${ck("terms", "I have reviewed the evaluation rules, weekly billing schedule and risk disclosures.", t.terms, 'data-action="trader-terms"')}${button("Continue to checkout →", "trader-checkout", "primary", `data-full ${!open || !t.terms ? "disabled" : ""}`)}<p class="small muted">*Unlimited evaluation duration requires a valid weekly subscription. Risk rules and account restrictions still apply.</p>`, "", "trader-selection-summary")}</div>`
  );
}
function couponMarkup(t) {
  const tones = {
    valid: "positive",
    invalid: "negative",
    expired: "warning",
    notApplicable: "warning",
    pending: "info",
  };
  const messages = {
    valid: "VENTURA10 applied · Sample 10% discount",
    invalid: "This sample coupon is not valid.",
    expired: "This sample coupon has expired.",
    notApplicable: "This coupon does not apply to the selected product.",
    pending: "Verification pending. Discount is not yet applied.",
  };
  return `<div class="trader-coupon"><label class="field"><span>Coupon code</span><div class="row"><input name="coupon" value="${esc(t.coupon || "")}" placeholder="Try VENTURA10" autocomplete="off">${button("Apply", "trader-coupon")}</div></label>${t.couponResult ? alert(messages[t.couponResult], "Sample codes: VENTURA10, INVALID, EXPIRED, OTHER or PENDING.", tones[t.couponResult]) : '<p class="small muted">Coupon eligibility is verified before an invoice is created.</p>'}</div>`;
}
function checkout(ctx) {
  const t = get(ctx),
    x = tiers[t.tier],
    valid = t.couponResult === "valid",
    open = t.window === "open";
  return (
    pageHead(
      "Review your checkout",
      "A few details before you create your payment invoice.",
      link("← Change account", "#/trader/challenges", "ghost"),
    ) +
    `<div class="trader-checkout-grid"><div class="stack">${panel("One-Step Weekly Evaluation", `<div class="row-between"><div><span class="trader-eyebrow">YOUR SELECTED ACCOUNT</span><h2 class="mono">${x.size}</h2></div>${badge("One phase", "brand")}</div>${ruleList(x)}<div class="divider"></div>${button("Read full rules", "trader-rules", "ghost")}`)}${panel(
      "Billing & attribution",
      couponMarkup(t) +
        field(
          "Affiliate / referral code (optional)",
          "referral",
          "text",
          t.referral || "",
          'placeholder="A supplied referral code"',
        ) +
        `<p class="small muted">A code records attribution where accepted. It does not imply a price discount.</p><div class="divider"></div><h3>Your weekly schedule</h3>${kv(
          [
            ["Payment window", "Saturday 00:00–Sunday 23:59 UTC"],
            ["Demo first entitlement", "24 Oct–01 Nov 2026"],
            ["Next renewal window", "31 Oct–01 Nov 2026 · UTC"],
            ["Renewal authority", "Server-supplied eligibility"],
          ],
        )}${alert("No automatic renewal is implied", "Keep weekly entitlement valid. A missed renewal can lock or expire access. Evaluation duration remains unlimited only while eligible.", "info")}`,
    )}</div><aside class="stack">${panel("Order summary", `<div class="row-between"><span>${x.size} evaluation</span><strong>$${x.fee}.00</strong></div><div class="row-between"><span class="muted">Sample coupon discount</span><span>${valid ? "−$" + x.discount : "$0.00"}</span></div><div class="divider"></div><div class="row-between trader-total"><strong>Due today</strong><strong class="mono">$${valid ? x.total : x.fee + ".00"}</strong></div><p class="small muted">USD order total. Provider returns the payable cryptocurrency amount and network.</p><div class="trader-payment-choice"><span class="trader-currency-icon">₮</span><div><strong>Cryptocurrency</strong><span class="small muted">Invoice through Plisio</span></div>${badge("Provider invoice", "neutral")}</div>${alert(open ? "Ready for sample invoice" : "Purchase unavailable", open ? "The weekend UTC scenario is open. An invoice is not a payment confirmation." : "Change the purchase-window scenario on the challenge page. No invoice can be created in this state.", open ? "info" : "warning")}${ck("checkoutTerms", "I acknowledge weekly billing, the purchased trading rules and the applicable terms.", t.checkoutTerms, 'data-action="trader-checkout-terms"')}${button("Create sample invoice →", "trader-create-invoice", "primary", `data-full ${!open || !t.checkoutTerms || t.couponResult === "pending" ? "disabled" : ""}`)}<p class="small muted">Local prototype only. No money is requested, no provider is contacted and no account is created.</p>`)}${panel("Before you continue", `<div class="trader-checklist"><div>${icon("check")} Exact rules disclosed before purchase</div><div>${icon("check")} Payment settlement verified separately</div><div>${icon("check")} Activation follows provisioning</div></div>${link("Need help? Contact support", "#/trader/new-ticket", "ghost")}`)}</aside></div>`
  );
}
function invoice(ctx) {
  const t = get(ctx),
    s =
      {
        Confirmed: "Payment confirmed",
        Expired: "Invoice expired",
        Failed: "Payment failed",
        "Settlement uncertain": "Settlement outcome uncertain",
      }[ctx.state.paymentStatus] || ctx.state.paymentStatus,
    x = tiers[t.tier];
  const good = s === "Challenge activated",
    bad = ["Invoice expired", "Payment failed"].includes(s),
    warn = ["Manual review", "Network unavailable", "Settlement outcome uncertain"].includes(s);
  const titles = {
    "Invoice being created": [
      "Preparing your invoice",
      "Invoice creation is pending. No payment destination has been returned.",
    ],
    "Awaiting payment": [
      "Your invoice is ready",
      "Use the provider-returned asset and network. This prototype deliberately contains no payable destination.",
    ],
    "Payment detected": [
      "Payment detected. Settlement is pending.",
      "A detected transaction is not confirmed settlement. Do not send another payment.",
    ],
    "Confirmation pending": [
      "Waiting for confirmations",
      "Provider confirmation is still pending. Your challenge has not activated.",
    ],
    "Payment confirmed": [
      "Payment confirmed",
      "Settlement confirmation is recorded in this sample. Account provisioning is a separate step.",
    ],
    "Account provisioning": [
      "Preparing your trading account",
      "Payment is confirmed. Account activation is not yet complete.",
    ],
    "Challenge activated": [
      "Your challenge is ready",
      "Sample provisioning completed. You can now explore the terminal. No real account was created.",
    ],
    "Invoice expired": [
      "This invoice has expired",
      "Do not send payment to an expired invoice. Check the eligible payment window before creating a new invoice.",
    ],
    "Payment failed": [
      "Payment could not be confirmed",
      "Review this sample failure with support. A new payment must not be assumed safe until the original outcome is known.",
    ],
    "Manual review": [
      "Your payment needs a closer look",
      "The payment remains under review. No challenge activation is implied.",
    ],
    "Network unavailable": [
      "Provider status is unavailable",
      "The latest status cannot be verified. Preserve the invoice reference and retry status lookup.",
    ],
    "Settlement outcome uncertain": [
      "We are checking the payment outcome",
      "The settlement outcome is uncertain. Do not create a duplicate payment or assume failure. Contact support with the invoice reference.",
    ],
  };
  const m = titles[s] || titles["Awaiting payment"];
  const n = paymentStates.indexOf(s);
  return (
    pageHead(
      "Payment status",
      "Order PV-ORD-4028 · Invoice PV-INV-7721 · SAMPLE DATA",
      link("Subscriptions", "#/trader/subscriptions", "ghost"),
    ) +
    scenario("Invoice outcome", "paymentStatus", paymentStates, s) +
    `<div class="trader-invoice-grid"><section class="panel trader-invoice"><div class="trader-invoice-state ${bad ? "negative" : good ? "positive" : ""}">${icon(good ? "check" : bad ? "alert" : "clock")}</div>${badge(s, good ? "positive" : bad ? "negative" : warn ? "warning" : "info")}<h2>${m[0]}</h2><p class="muted">${m[1]}</p>${s === "Awaiting payment" ? `<div class="trader-qr-placeholder" aria-label="Nonpayable QR placeholder"><div class="trader-qr-corners"></div><span>DEMO ONLY<br>NO PAYMENT QR</span></div><div class="trader-address"><span class="small muted">Provider payment address</span><strong class="mono">DEMO · NONPAYABLE · NO ADDRESS</strong>${button("Copy sample reference", "trader-copy-reference", "ghost")}</div>` : `<div class="trader-invoice-illustration"><span>${good ? "✓" : bad ? "×" : "···"}</span></div>`}<div class="row trader-invoice-actions">${button("Refresh sample status", "trader-refresh-payment", "secondary")}${link("Contact support", "#/trader/new-ticket", "ghost")}</div><p class="small muted">Refresh preserves the selected demonstration outcome. Use the labelled scenario selector to explore states.</p></section><div class="stack">${panel(
      "Invoice details",
      kv([
        ["Provider", "Plisio · source implementation"],
        ["Order ID", '<span class="mono">PV-ORD-4028</span>'],
        ["Invoice ID", '<span class="mono">PV-INV-7721</span>'],
        ["Challenge", x.size + " · One-Step Weekly"],
        ["USD order amount", "$" + (t.couponResult === "valid" ? x.total : x.fee + ".00")],
        ["Asset / network", "USDT / TRON · illustrative provider return"],
        [
          "Provider payable amount",
          (t.couponResult === "valid" ? x.total : x.fee + ".00") + "0000 USDT · sample quote",
        ],
        [
          "Expires",
          s === "Invoice expired" ? "24 Oct 2026 · 10:30 UTC (expired)" : "24 Oct 2026 · 10:30 UTC",
        ],
        ["Status", badge(s, good ? "positive" : warn ? "warning" : "neutral")],
      ]),
    )}${panel("From payment to trading", `<ol class="trader-payment-steps"><li class="${n >= 1 ? "complete" : ""}"><b>1</b><div><strong>Invoice created</strong><span>Awaiting a provider payment</span></div></li><li class="${n >= 4 && n <= 6 ? "complete" : ""}"><b>2</b><div><strong>Settlement confirmed</strong><span>Detection alone is insufficient</span></div></li><li class="${n === 6 ? "complete" : ""}"><b>3</b><div><strong>Account provisioned & activated</strong><span>Trading remains subject to readiness</span></div></li></ol>${good ? link("Explore trading terminal →", "#/trader/terminal", "primary") : alert("Activation remains separate", "An invoice, detected transaction, or payment confirmation cannot by itself activate a challenge.", "info")}`)}</div></div>`
  );
}
function subscriptions(ctx) {
  const t = get(ctx);
  t.subscriptionState ??= "Active";
  return (
    pageHead(
      "Weekly subscriptions",
      "Your billing entitlement and trading eligibility, clearly separated.",
      link("Choose a challenge", "#/trader/challenges"),
    ) +
    scenario(
      "Subscription state",
      "subscriptionState",
      ["Active", "Billing locked", "Expired", "Ineligible", "Payment pending"],
      t.subscriptionState,
    ) +
    alert(
      "Saturday–Sunday · UTC",
      "Purchases and renewals use the weekend UTC window and require server eligibility. An active payment entitlement never overrides a risk breach or trading restriction.",
      "info",
    ) +
    `<div class="stats-row">${metric("Weekly plan", ctx.state.accountId === "PV-10042" ? "$49.00" : ctx.state.accountId === "PV-F5008" ? "$29.00" : "$19.00", "Selected account · USD")}${metric("Paid through", "25 Oct", "2026 · 23:59 UTC")}${metric("Next payment window", "24–25 Oct", "Saturday–Sunday · UTC")}${metric("Entitlement", t.subscriptionState, "Separate from trading state")}</div>${panel(
      "Your subscriptions",
      table(
        [
          "Account",
          "Plan / stage",
          "Entitlement",
          "Paid through · UTC",
          "Risk / trading state",
          "",
        ],
        ctx.state.accounts.map((a, i) => [
          `<strong class="mono">${esc(a.id)}</strong><div class="muted small">${esc(a.label)}</div>`,
          `${i === 0 ? "$19.00" : i === 1 ? "$49.00" : "$29.00"} / week<div class="small muted">${esc(a.stage)}</div>`,
          badge(
            i === 0 ? t.subscriptionState : i === 1 ? "Active" : "Billing locked",
            i === 0 && t.subscriptionState === "Active" ? "positive" : "warning",
          ),
          `25 Oct 2026<div class="small muted">23:59 UTC</div>`,
          badge(i === 2 ? "Restricted" : "Risk checks required", "neutral"),
          button("Manage", "trader-manage-subscription", "secondary", data("id", a.id)),
        ]),
        { caption: "Sample weekly entitlements. Billing does not certify trading safety." },
      ),
    )}<div class="grid-2">${panel(
      "Selected account renewal",
      `<div class="row-between"><h3 class="mono">${esc(ctx.state.accountId)}</h3>${badge(t.subscriptionState, t.subscriptionState === "Active" ? "positive" : "warning")}</div>${kv(
        [
          ["Renewal deadline", "25 Oct 2026 · 23:59 UTC"],
          ["Next available window", "24 Oct 00:00–25 Oct 23:59 UTC"],
          [
            "Billing lock",
            t.subscriptionState === "Billing locked" ? "Locked" : "No current sample lock",
          ],
          [
            "Renewal eligibility",
            t.subscriptionState === "Ineligible" ? "Not eligible" : "Server must revalidate",
          ],
          ["Trading / risk status", "Independent checks required"],
        ],
      )}<div class="row">${button("Renew subscription", "trader-renew", "primary", t.subscriptionState === "Ineligible" ? "disabled" : "")}${link("View invoice", "#/trader/invoice", "secondary")}</div>`,
    )}${panel(
      "Funded unlock",
      `<div class="row-between"><h3>Universal funded account</h3>${badge("Separate charge", "brand")}</div><p>Funded unlock is a distinct billing operation. Do not combine it with ordinary weekly renewal.</p>${kv(
        [
          ["Account", "PV-F5008"],
          ["Unlock eligibility", "Pending server check"],
          ["Unlock charge", "Returned by the eligibility endpoint"],
          ["Current review", badge(ctx.state.reviewStatus, "warning")],
        ],
      )}${button("Check unlock eligibility", "trader-funded-unlock", "secondary")}`,
    )}</div>${panel(
      "Payment history",
      table(
        ["Payment", "Purpose", "Amount", "Provider state", "Account state", ""],
        [
          [
            "PAY-8841",
            "Weekly renewal",
            "$19.00",
            badge("Confirmed", "positive"),
            "Entitlement granted",
            link("Details", "#/trader/invoice", "ghost"),
          ],
          [
            "PAY-8720",
            "Weekly renewal",
            "$19.00",
            badge("Confirmed", "positive"),
            "Entitlement granted",
            link("Details", "#/trader/invoice", "ghost"),
          ],
          [
            "PAY-8614",
            "Challenge purchase",
            "$19.00",
            badge("Confirmed", "positive"),
            "Provisioned separately",
            link("Details", "#/trader/invoice", "ghost"),
          ],
        ],
        { caption: "Sample payment history in USD" },
      ),
    )}`
  );
}
const quotes = [
  ["EURUSD", "Euro / US Dollar", "1.08424", "1.08426", "0.00002", "+0.18%"],
  ["GBPUSD", "Pound / US Dollar", "1.29840", "1.29844", "0.00004", "−0.12%"],
  ["USDJPY", "US Dollar / Yen", "151.284", "151.288", "0.004", "+0.24%"],
  ["XAUUSD", "Gold / US Dollar", "2,734.20", "2,734.46", "0.26", "+0.86%"],
  ["AUDUSD", "Australian Dollar", "0.66342", "0.66346", "0.00004", "−0.08%"],
];
const protectionDefaults = {
  EURUSD: ["1.08120", "1.08920"],
  GBPUSD: ["1.29400", "1.30600"],
  USDJPY: ["150.900", "151.900"],
  XAUUSD: ["2,725.00", "2,752.00"],
  AUDUSD: ["0.66000", "0.66800"],
};
function defaults(ctx) {
  const t = get(ctx),
    v = protectionDefaults[t.symbol] || protectionDefaults.EURUSD;
  return t.side === "Sell" ? [v[1], v[0]] : v;
}
function accountPositions(ctx) {
  if (ctx.state.accountId === "PV-F5008") return [];
  if (ctx.state.accountId === "PV-10042")
    return [
      {
        id: "POS-99114",
        symbol: "GBPUSD",
        side: "Buy",
        volume: "0.50",
        entry: "1.30100",
        current: "1.29840 bid",
        sl: "1.29400",
        tp: "1.30600",
        pnl: "−$130.00",
      },
    ];
  return [
    {
      id: "POS-42081",
      symbol: "EURUSD",
      side: "Buy",
      volume: "0.50",
      entry: "1.08232",
      current: "1.08424 bid",
      sl: "1.08120",
      tp: "1.08920",
      pnl: "+$96.00",
    },
    {
      id: "POS-42097",
      symbol: "XAUUSD",
      side: "Sell",
      volume: "0.10",
      entry: "2,734.11",
      current: "2,734.46 ask",
      sl: "2,741.00",
      tp: "2,718.00",
      pnl: "−$3.50",
    },
  ];
}
function positionRows(ctx) {
  const t = get(ctx);
  return accountPositions(ctx).map((p) => {
    const saved = t.savedProtection?.[p.id];
    return [
      `<strong>${p.symbol}</strong><div class="small muted mono">${p.id}</div>`,
      badge(p.side, p.side === "Buy" ? "info" : "warning"),
      `<span class="mono">${p.volume}</span>`,
      `<span class="mono">${p.entry}</span>`,
      `<span class="mono">${p.current}</span>`,
      `<span class="mono">${esc(saved?.sl || p.sl)}<br>${esc(saved?.tp || p.tp)}</span>`,
      `<strong class="mono ${p.pnl.includes("−") ? "negative" : "positive"}">${p.pnl}</strong>`,
      `<div class="row">${button("Modify", "trader-modify", "ghost", data("position", p.id))}${button("Partial close", "trader-partial", "ghost", data("position", p.id))}${button("Close", "trader-close-position", "danger", data("position", p.id))}</div>`,
    ];
  });
}
function pendingRows(ctx) {
  const t = get(ctx);
  return ctx.state.accountId === "PV-25018"
    ? [
        [
          "ORD-5881",
          "EURUSD",
          "Buy Limit",
          "1.07850",
          "0.30",
          badge(
            t.pendingCancelled ? "Cancellation acknowledged" : "Working",
            t.pendingCancelled ? "warning" : "info",
          ),
          button(
            t.pendingCancelled ? "Refresh order" : "Cancel",
            "trader-cancel-order",
            "secondary",
          ),
        ],
      ]
    : [];
}
function chartLevels(ctx) {
  const t = get(ctx);
  return accountPositions(ctx)
    .filter((p) => p.symbol === t.symbol)
    .flatMap((p) => {
      const saved = t.savedProtection?.[p.id];
      return [
        {
          price: p.entry.replaceAll(",", ""),
          label: p.side + " " + p.volume + " · " + p.entry,
          tone: "info",
        },
        {
          price: (saved?.sl || p.sl).replaceAll(",", ""),
          label: "SL · " + (saved?.sl || p.sl),
          tone: "negative",
        },
        {
          price: (saved?.tp || p.tp).replaceAll(",", ""),
          label: "TP · " + (saved?.tp || p.tp),
          tone: "positive",
        },
      ];
    });
}
function terminal(ctx) {
  const t = get(ctx),
    a = account(ctx),
    live = t.terminal === "Sample live quotes",
    canSubmit = live && !t.unresolved,
    q = quotes.find((q) => q[0] === t.symbol) || quotes[0],
    tab = t.terminalTab;
  const stateCopy = {
    Connecting: "Connection is being established. Trading is unavailable.",
    Reconnecting: "Reconnecting. Existing records are preserved; quotes may be stale.",
    "Stale quotes": "Quotes are stale. Do not infer executable prices from the chart.",
    "Market closed":
      "This market session is closed. Order eligibility requires server confirmation.",
    "Insufficient margin": "The sample account has insufficient free margin for this order.",
    "Risk unavailable": "Risk readiness cannot be verified. Trading is unavailable.",
    "Billing lock": "The sample entitlement is locked. Review subscription eligibility.",
    "Trading restricted": "An account restriction prevents new trading.",
    "Account breached": "The account has breached a risk floor. New orders are unavailable.",
  };
  const orderForm = `<form data-action="trader-order-submit" class="trader-order-form"><div class="trader-side-control"><button type="button" data-action="trader-side" data-side="Sell" class="${t.side === "Sell" ? "selected sell" : ""}"><span>SELL</span><strong class="mono">${q[2]}</strong></button><button type="button" data-action="trader-side" data-side="Buy" class="${t.side === "Buy" ? "selected buy" : ""}"><span>BUY</span><strong class="mono">${q[3]}</strong></button></div>${sel(
    "Order type",
    "orderType",
    [
      ["MARKET", "Market"],
      ["LIMIT", "Limit"],
      ["STOP", "Stop"],
    ],
    t.orderType,
  )}${field("Volume (lots)", "volume", "text", t.volume || "0.50", 'inputmode="decimal" required pattern="[0-9]+([.][0-9]+)?"')}${t.orderType !== "MARKET" ? field("Requested price", "price", "text", q[2], 'inputmode="decimal" required') : ""}<div class="form-grid">${field("Stop loss", "stopLoss", "text", t.stopLoss || defaults(ctx)[0], 'inputmode="decimal"')}${field("Take profit", "takeProfit", "text", t.takeProfit || defaults(ctx)[1], 'inputmode="decimal"')}</div><div class="trader-estimate">${kv(
    [
      ["Exposure", "Requires symbol contract and volume"],
      ["Estimated margin", "Server estimate not supplied"],
      ["Account equity", money(a.equity)],
    ],
  )}</div>${select(
    "Explicit demo submission outcome",
    "orderOutcome",
    [
      ["ack", "Acknowledged · fill unconfirmed"],
      ["reject", "Order rejected"],
      ["uncertain", "Execution response uncertain"],
      ["pending", "Submission pending"],
      ["fill", "Sample fill after confirmation"],
    ],
    t.orderOutcome || "ack",
    'data-action="trader-change"',
  )}<button class="btn btn-primary trader-full" type="submit" ${canSubmit ? "" : "disabled"}>${t.side} ${esc(t.symbol)} · ${t.orderType === "MARKET" ? "Market" : t.orderType}</button><p class="small muted">No orders leave this browser. Acknowledgement does not imply execution.</p></form>`;
  return (
    pageHead(
      "Trading terminal",
      "Simulated markets. Measured decisions.",
      button("Risk summary", "trader-terminal-risk", "secondary") +
        button("Order ticket", "trader-mobile-order", "primary", "data-mobile-order"),
    ) +
    selector(ctx) +
    scenario("Terminal readiness", "terminal", terminalStates, t.terminal) +
    (live
      ? `<div class="trader-terminal-status"><span class="trader-context-dot"></span>Sample live quotes <span class="muted">· Snapshot 23 Oct 2026, 10:26:42 UTC · Chart is illustrative</span></div>`
      : alert(t.terminal, stateCopy[t.terminal], "warning")) +
    (t.execution
      ? alert(
          t.execution.title,
          t.execution.body +
            (t.unresolved
              ? '<div style="margin-top:10px">' +
                button("Reconcile sample request", "trader-reconcile", "secondary") +
                "</div>"
              : ""),
          t.execution.tone,
        )
      : "") +
    `<div class="trader-terminal-layout"><aside class="panel trader-market-watch"><div class="trader-terminal-panel-title"><strong>Market watch</strong><span class="small muted">BID / ASK</span></div><label class="trader-search"><span class="sr-only">Search symbols</span><input name="marketSearch" placeholder="Search markets" value="${esc(t.marketSearch || "")}" data-action="trader-change">${icon("search")}</label><div class="trader-market-list">${quotes
      .filter((q) => !t.marketSearch || q[0].includes(t.marketSearch.toUpperCase()))
      .map(
        (x) =>
          `<button class="trader-market ${t.symbol === x[0] ? "selected" : ""}" data-action="trader-symbol" data-symbol="${x[0]}"><div class="row-between"><strong>${x[0]}</strong><span class="${x[5][0] === "−" ? "negative" : "positive"} small mono">${x[5]}</span></div><span class="small muted">${x[1]}</span><div class="row-between mono"><span>${x[2]}</span><span>${x[3]}</span></div><div class="row-between small muted"><span>Spread ${x[4]}<span class="sr-only"> price units</span></span><span>${live ? "Session open" : "Unavailable"}</span></div></button>`,
      )
      .join(
        "",
      )}</div><div class="trader-market-disclaimer">Indicative sample prices.<br>Executable-side prices are authoritative.</div></aside><section class="panel trader-chart-workspace"><div class="trader-chart-toolbar"><div><strong>${t.symbol}</strong><span class="small muted"> · ${q[1]}</span></div><div class="row trader-timeframes">${["M1", "M5", "M15", "H1", "H4", "D1"].map((tf) => button(tf, "trader-timeframe", (t.timeframe || "H1") === tf ? "primary" : "ghost", data("tf", tf))).join("")}${button("⛶", "trader-fullscreen", "ghost", 'aria-label="Open full-screen sample chart"')}</div></div><div class="trader-mobile-market-selector">${sel(
      "Market",
      "symbol",
      quotes.map((x) => [x[0], x[0] + " · " + x[1]]),
      t.symbol,
    )}</div><div class="trader-ohlc mono"><span>BID ${q[2]}</span><span>ASK ${q[3]}</span><span>ILLUSTRATIVE · ${t.timeframe || "H1"}</span><span>VOLUME NOT SUPPLIED</span></div><div class="trader-candle-stage">${chart("candles", { height: 365, symbol: t.symbol, levels: chartLevels(ctx), label: `Illustrative ${t.symbol} candlestick chart, ${t.timeframe || "H1"}. Use accessible data to read sample OHLC values.` })}<div class="trader-chart-watermark">${t.symbol}<small>ILLUSTRATIVE CHART</small></div></div><div class="trader-chart-bottom"><span>Sample price & time scales above</span><span>UTC · ${t.timeframe || "H1"}</span></div><div class="row trader-chart-tools">${button("Indicators", "trader-indicators", "ghost")}${button("Chart values", "trader-chart-values", "ghost")}<span class="small muted">Crosshair: focus or hover chart</span></div><div class="trader-mobile-tradebar">${button("Sell " + q[2], "trader-mobile-sell", "secondary")}${button("Buy " + q[3], "trader-mobile-buy", "primary")}</div></section><aside class="panel trader-order-entry"><div class="trader-terminal-panel-title"><strong>Order ticket</strong>${badge("SIMULATION", "brand")}</div>${orderForm}</aside></div><section class="panel trader-positions-panel"><div class="trader-workspace-tabs" role="tablist" aria-label="Trading workspace">${[
      ["positions", "Open positions (" + accountPositions(ctx).length + ")"],
      ["orders", "Pending orders (" + pendingRows(ctx).length + ")"],
      ["trades", "Trade history"],
      ["account", "Account context"],
    ]
      .map(
        ([v, l]) =>
          `<button role="tab" aria-selected="${tab === v}" data-action="trader-terminal-tab" data-tab="${v}" class="${tab === v ? "active" : ""}">${l}</button>`,
      )
      .join("")}</div>${
      tab === "positions"
        ? table(
            [
              "Symbol / ID",
              "Side",
              "Lots",
              "Entry",
              "Current side price",
              "SL / TP",
              "Floating P&L",
              "Status / actions",
            ],
            positionRows(ctx),
            { caption: "Sample open positions; price is bid for buys and ask for sells" },
          )
        : tab === "orders"
          ? table(
              ["Order", "Symbol", "Type", "Trigger price", "Lots", "Status", ""],
              pendingRows(ctx),
              {
                caption:
                  "Sample pending orders; cancellation acknowledgement does not imply final cancellation",
              },
            )
          : tab === "trades"
            ? table(
                ["Symbol / side", "Closed UTC", "Net P&L", ""],
                tradeRows(accountTrades(ctx).slice(0, 3), true),
              )
            : kv([
                ["Account", esc(a.id)],
                ["Balance", money(a.balance)],
                ["Equity", money(a.equity)],
                ["Available risk buffer", money(a.riskBuffer)],
                ["Trading readiness", t.terminal],
                ["Billing", "Separate entitlement checks required"],
              ])
    }<div class="trader-account-strip"><span>Balance <strong class="mono">${money(a.balance)}</strong></span><span>Equity <strong class="mono">${money(a.equity)}</strong></span><span>Floating P&L <strong class="mono ${String(a.pnl).includes("−") ? "negative" : "positive"}">${money(a.pnl)}</strong></span><span>Risk buffer <strong class="mono">${money(a.riskBuffer)}</strong></span></div></section>`
  );
}
function accountTrades(ctx) {
  return ctx.state.accountId === "PV-10042"
    ? trades.slice(0, 3)
    : ctx.state.accountId === "PV-F5008"
      ? trades.slice(3, 6)
      : trades;
}
function toCents(value) {
  const s = String(value);
  const negative = s.includes("−") || s.includes("-");
  const [whole, decimal = "00"] = s.replace(/[^\d.]/g, "").split(".");
  const n = BigInt(whole || "0") * 100n + BigInt(decimal.padEnd(2, "0").slice(0, 2));
  return negative ? -n : n;
}
function moneyCents(value, sign = true) {
  const neg = value < 0n;
  const n = neg ? -value : value;
  const s = n.toString().padStart(3, "0");
  return (
    (neg ? "−" : sign && n > 0n ? "+" : "") +
    "$" +
    s.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    "." +
    s.slice(-2)
  );
}
function exactRatio(n, d, places = 2) {
  if (d === 0n) return "—";
  const scale = 10n ** BigInt(places);
  const rounded = (n * scale + d / 2n) / d;
  const s = rounded.toString().padStart(places + 1, "0");
  return places ? s.slice(0, -places) + "." + s.slice(-places) : s;
}
function statsOf(list) {
  const wins = list.filter((x) => x.win),
    losses = list.filter((x) => !x.win);
  const sum = (xs, key = "net") => xs.reduce((v, x) => v + toCents(x[key]), 0n);
  const net = sum(list),
    profit = sum(wins),
    loss = -sum(losses);
  return {
    wins,
    losses,
    net,
    profit,
    loss,
    gross: sum(list, "gross"),
    commission: sum(list, "commission"),
    winRate: exactRatio(BigInt(wins.length) * 100n, BigInt(list.length), 1) + "%",
    averageWin: wins.length
      ? moneyCents((profit + BigInt(wins.length) / 2n) / BigInt(wins.length))
      : "—",
    averageLoss: losses.length
      ? moneyCents(-((loss + BigInt(losses.length) / 2n) / BigInt(losses.length)))
      : "—",
    factor: exactRatio(profit, loss),
    expectancy: list.length
      ? moneyCents((net + (net < 0n ? -1n : 1n) * (BigInt(list.length) / 2n)) / BigInt(list.length))
      : "—",
  };
}
function history(ctx) {
  const t = get(ctx),
    all = accountTrades(ctx);
  const filtered = all.filter(
    (x) =>
      (t.historySymbol === "ALL" || x.symbol === t.historySymbol) &&
      (t.historySide === "ALL" || x.side === t.historySide) &&
      (!t.historyFrom || x.closed.slice(0, 10) >= t.historyFrom) &&
      (!t.historyTo || x.closed.slice(0, 10) <= t.historyTo),
  );
  const visible = filtered.slice((t.historyPage - 1) * 5, t.historyPage * 5),
    s = statsOf(filtered);
  return (
    pageHead(
      "Trade history",
      "A precise record of completed trades and their execution details.",
      button("Refresh sample", "trader-refresh", "secondary"),
    ) +
    selector(ctx) +
    `<div class="stats-row">${metric("Filtered closed trades", String(filtered.length), "Account-specific sample preview")}${metric("Winning / losing", s.wins.length + " / " + s.losses.length, "Closed sample trades only")}${metric("Commission", moneyCents(s.commission), "USD · filtered sample executions")}${metric("Net realized P&L", moneyCents(s.net), "USD · after commission and swap", s.net >= 0n ? "positive" : "negative")}</div>${panel("Closed trades", `<form data-action="trader-history-filter" class="table-tools">${field("From · UTC", "historyFrom", "date", t.historyFrom)}${field("Through · UTC", "historyTo", "date", t.historyTo)}${select("Symbol", "historySymbol", ["ALL", "EURUSD", "GBPUSD", "USDJPY", "XAUUSD"], t.historySymbol)}${select("Side", "historySide", ["ALL", "Buy", "Sell"], t.historySide)}<button type="submit" class="btn btn-primary">Apply filters</button>${button("Reset", "trader-history-reset", "ghost")}</form>${t.historyFrom > t.historyTo ? alert("Check your date range", "The start date must be on or before the end date.", "negative") : ""}${visible.length ? table(["Symbol / reference", "Side", "Lots", "Entry / exit", "Open / close · UTC", "Commission / swap", "Gross / net P&L", ""], tradeRows(visible), { caption: "Closed sample trades. All timestamps UTC and amounts USD." }) : empty("No trades match these filters", "Try a broader date range or another market.", button("Reset filters", "trader-history-reset", "secondary"))}<div class="trader-pagination"><span class="muted small">${filtered.length ? (t.historyPage - 1) * 5 + 1 : 0}–${Math.min(t.historyPage * 5, filtered.length)} of ${filtered.length} filtered sample trades</span><div class="row">${button("← Previous", "trader-history-prev", "secondary", t.historyPage === 1 ? "disabled" : "")}${button("Next →", "trader-history-next", "secondary", t.historyPage * 5 >= filtered.length ? "disabled" : "")}</div></div>`)}${alert("A selected preview, with execution provenance", "These " + all.length + " account-specific sample records are a selected preview, not the account’s complete ledger. Open a trade for exact sample execution references and settled P&L. CSV export is omitted because no export contract was found.", "info")}`
  );
}
function analytics(ctx) {
  const t = get(ctx),
    a = account(ctx),
    all = accountTrades(ctx),
    list = all.filter(
      (x) =>
        (t.analyticsSymbol === "ALL" || x.symbol === t.analyticsSymbol) &&
        (t.analyticsPeriod !== "7" || x.closed.slice(0, 10) >= "2026-10-17"),
    ),
    s = statsOf(list);
  const chronological = [...list].reverse();
  let running = 0n;
  const cumulative = chronological.map((x) => {
    running += toCents(x.net);
    return {
      label: x.closed.slice(0, 10) + " UTC",
      value: Number(running) / 100,
      text: moneyCents(running),
    };
  });
  const days = [...new Set(chronological.map((x) => x.closed.slice(0, 10)))].map((day) => {
    const items = list.filter((x) => x.closed.startsWith(day));
    return { day, items, stats: statsOf(items) };
  });
  const markets = [...new Set(list.map((x) => x.symbol))].map((symbol) => ({
    symbol,
    items: list.filter((x) => x.symbol === symbol),
  }));
  const long = list.filter((x) => x.side === "Buy"),
    short = list.filter((x) => x.side === "Sell");
  const ls = statsOf(long),
    ss = statsOf(short);
  const ordered = [...list].sort((a, b) => (toCents(a.net) > toCents(b.net) ? -1 : 1));
  return (
    pageHead(
      "Trader analytics",
      "Find the patterns behind your selected sample trades.",
      link("Inspect trade history", "#/trader/history", "secondary"),
    ) +
    selector(ctx) +
    `<div class="trader-analysis-toolbar">${sel(
      "Time period",
      "analyticsPeriod",
      [
        ["7", "Last 7 days"],
        ["30", "Last 30 days"],
        ["all", "All sample records"],
      ],
      t.analyticsPeriod,
    )}${sel("Market", "analyticsSymbol", ["ALL", "EURUSD", "GBPUSD", "XAUUSD", "USDJPY"], t.analyticsSymbol)}<div class="trader-segmented">${button("Charts", "trader-analytics-charts", t.analyticsView === "charts" ? "primary" : "ghost")}${button("Values table", "trader-analytics-table", t.analyticsView === "table" ? "primary" : "ghost")}</div><span class="small muted">${sample} · ${esc(a.id)} · Selected preview</span></div><div class="stats-row">${metric("Net realized P&L", moneyCents(s.net), "Selected sample records · after costs", s.net >= 0n ? "positive" : "negative")}${metric("Win rate", list.length ? s.winRate : "—", s.wins.length + " winning / " + list.length + " closed trades")}${metric("Profit factor", s.factor, "Net winning P&L ÷ absolute net losing P&L")}${metric("Expectancy", s.expectancy, "Net average per selected closed trade")}</div>${list.length ? "" : empty("No sample trades in this view", "Select all markets or a broader period.")}${
      t.analyticsView === "charts"
        ? `<div class="grid-2">${panel("Account equity · separate snapshot", chart("equity", { height: 230, accountId: a.id, label: `Illustrative full-account equity for ${a.id}` }) + `<p class="small muted">Full-account illustrative equity. The selected closed-trade preview below covers only ${list.length} records and is not the full ledger.</p>`, badge("EQUITY · USD", "neutral"))}${panel("Cumulative selected realized P&L", cumulative.length ? chart("equity", { height: 230, data: cumulative, mode: "pnl", label: "Cumulative net realized P&L of selected sample trades · USD" }) : empty("No realized results", "Change the current filters."), badge("NET · USD", "neutral"))}</div><div class="grid-3">${panel("Daily performance", days.length ? chart("bars", { height: 190, data: days.map((d) => ({ label: d.day + " UTC", value: Number(d.stats.net) / 100, text: moneyCents(d.stats.net) })), label: "Selected daily net realized P&L · USD" }) : empty("No daily results", "Change filters."))}${panel(
            "Profit / loss distribution",
            `<div class="trader-distribution">${[
              ["Winning trades", s.wins.length, "positive"],
              ["Losing trades", s.losses.length, "negative"],
              ["Break-even trades", 0, "neutral"],
            ]
              .map(
                ([l, n, tone]) =>
                  `<div><div class="row-between small"><span>${l}</span><strong class="mono">${n}</strong></div><div class="trader-distribution-track"><span class="${tone}" style="width:${list.length ? (n / list.length) * 100 : 0}%"></span></div></div>`,
              )
              .join(
                "",
              )}</div><p class="small muted">Count distribution across selected closed sample trades.</p>`,
          )}${panel("Win / loss breakdown", `<div class="trader-donut" style="background:conic-gradient(var(--positive) 0 ${list.length ? s.winRate : "0%"},var(--negative) ${list.length ? s.winRate : "0%"} 100%)"><span><strong>${list.length ? s.winRate : "—"}</strong><small>WIN RATE</small></span></div><div class="row-between small"><span><i class="trader-legend-dot"></i> Winning ${s.wins.length}</span><span><i class="trader-legend-dot loss"></i> Losing ${s.losses.length}</span></div>`)}</div>`
        : ""
    }<div class="grid-2">${panel(
      "Performance statistics",
      kv([
        ["Total closed trades", String(list.length)],
        ["Average winning trade", s.averageWin],
        ["Average losing trade", s.averageLoss],
        ["Best trade", ordered.length ? ordered[0].net : "—"],
        ["Worst trade", ordered.length ? ordered[ordered.length - 1].net : "—"],
        ["Gross realized P&L", moneyCents(s.gross)],
        ["Commission / swap", moneyCents(s.commission) + " / $0.00"],
        ["Net realized P&L", moneyCents(s.net)],
      ]),
    )}${panel(
      "Long versus short",
      table(
        ["Direction", "Trades", "Win rate", "Net P&L"],
        [
          ["Buy / long", String(long.length), long.length ? ls.winRate : "—", moneyCents(ls.net)],
          [
            "Sell / short",
            String(short.length),
            short.length ? ss.winRate : "—",
            moneyCents(ss.net),
          ],
        ],
        { caption: "Selected sample direction breakdown in USD" },
      ) +
        `<div class="trader-direction-bars"><div style="width:${list.length ? (long.length / list.length) * 100 : 50}%">LONG · ${long.length}</div><div style="width:${list.length ? (short.length / list.length) * 100 : 50}%">SHORT · ${short.length}</div></div>`,
    )}</div>${panel(
      "Market performance · accessible values",
      table(
        ["Market", "Closed trades", "Win rate", "Gross P&L", "Net P&L", ""],
        markets.map((m) => {
          const x = statsOf(m.items);
          return [
            m.symbol,
            String(m.items.length),
            x.winRate,
            moneyCents(x.gross),
            moneyCents(x.net),
            button(
              "Inspect trades",
              "trader-analytics-drilldown",
              "ghost",
              data("symbol", m.symbol),
            ),
          ];
        }),
        {
          caption:
            "Account-specific selected sample analytics. Exact decimal-string amounts are totalled with integer cents.",
        },
      ),
    )}${panel(
      "Trading activity over time · UTC",
      table(
        ["Date", "Closed trades", "Winning", "Losing", "Net P&L"],
        days.map((d) => [
          d.day,
          String(d.items.length),
          String(d.stats.wins.length),
          String(d.stats.losses.length),
          moneyCents(d.stats.net),
        ]),
        { caption: "Accessible selected sample activity table in USD" },
      ),
    )}${alert("A selected preview, not full-account performance", "Account " + a.id + " has " + all.length + " selected sample records. Time-period and symbol filters apply to the statistics, realized charts and values tables. Full-account equity is labelled separately. These illustrations prove no live trading result.", "info")}`
  );
}
function funded(ctx) {
  const t = get(ctx);
  t.fundedStatus ??= "Active";
  return (
    pageHead(
      "Funded accounts",
      "Your funded account, with a clear view of its responsibilities.",
      link("Open terminal", "#/trader/terminal", "primary"),
    ) +
    scenario(
      "Funded account state",
      "fundedStatus",
      ["Active", "Pending activation", "Billing locked", "Payout locked", "Restricted", "Failed"],
      t.fundedStatus,
    ) +
    `<section class="trader-funded-banner"><div><span class="trader-eyebrow">UNIVERSAL FUNDED · SAMPLE ACCOUNT</span><h2>$50,000 in simulated capital.</h2><p>PV-F5008 · Original principal $50,000.00 · ${badge(t.fundedStatus, t.fundedStatus === "Active" ? "positive" : "warning")}</p></div><div class="trader-funded-seal">PV<span>FUNDED</span></div></section><div class="stats-row">${metric("Current balance", "$52,400.00", "Original funded principal $50,000")}${metric("Current equity", "$52,400.00", "No open sample positions")}${metric("Permanent risk floor", "$49,000.00", "2% static loss from original principal")}${metric("Available risk buffer", "$3,400.00", "Equity above permanent floor")}</div><div class="grid-2">${panel(
      "Your funded rules",
      kv([
        ["Daily funded drawdown", "None"],
        ["Maximum loss", "2% static from original funded principal"],
        ["Trailing drawdown", "None"],
        ["Funded profit target", "None"],
        ["Inactivity rule", "30 days without a fully closed trade"],
        ["Sample inactivity deadline", "18 Nov 2026 · 16:42 UTC"],
        ["Next payout eligibility", "24 Oct 2026 · server revalidation required"],
      ]) +
        alert(
          "Static means static",
          "The original funded principal defines the floor. Profit does not trail this floor upward.",
          "info",
        ),
    )}${panel(
      "Readiness & restrictions",
      kv([
        [
          "Funded state",
          badge(t.fundedStatus, t.fundedStatus === "Active" ? "positive" : "warning"),
        ],
        ["Qualification review", badge(ctx.state.reviewStatus, "info")],
        [
          "KYC",
          badge(ctx.state.kycStatus, ctx.state.kycStatus === "Approved" ? "positive" : "warning"),
        ],
        ["Billing entitlement", t.fundedStatus === "Billing locked" ? "Locked" : "Active · sample"],
        [
          "Payout lock",
          t.fundedStatus === "Payout locked" ? "Pending payout request" : "No active sample lock",
        ],
        [
          "Trading restrictions",
          t.fundedStatus === "Restricted" ? "Restriction active" : "Server must revalidate",
        ],
      ]) +
        `<div class="row">${link("View payouts", "#/trader/payouts", "primary")}${link("Subscription", "#/trader/subscriptions")}${button("View restrictions", "trader-funded-restrictions", "ghost")}</div>`,
    )}</div>${panel("Funded account lifecycle", `<ol class="timeline"><li><strong>Evaluation approved</strong><span>18 Oct 2026 · Independent Admin decision</span></li><li><strong>Funded entitlement provisioned</strong><span>18 Oct 2026 · Separate activation process</span></li><li><strong>Most recent fully closed trade</strong><span>19 Oct 2026 · 16:42 UTC · Inactivity clock updated</span></li></ol>`)}${alert("A review is not funding approval", "The shared evaluation review state is " + ctx.state.reviewStatus + ". This separate funded record is illustrative. An approved review still requires its own provisioning and billing gates.", "info")}`
  );
}
function payouts(ctx) {
  const t = get(ctx);
  t.payoutAmount ??= "1000";
  const kyc = ctx.state.kycStatus === "Approved",
    pending = !["Not requested", "Rejected", "Cancelled", "Paid"].includes(ctx.state.payoutStatus);
  const amounts = {
    1000: ["$1,000.00", "$500.00"],
    1500: ["$1,500.00", "$750.00"],
    2000: ["$2,000.00", "$1,000.00"],
  };
  const selected = amounts[t.payoutAmount] || amounts["1000"];
  return (
    pageHead(
      "Payouts",
      "Submit a request with full visibility of eligibility and review.",
      badge("USDT · TRON", "brand"),
    ) +
    scenario(
      "Payout request state",
      "payoutStatus",
      [
        "Not requested",
        "Requested",
        "Under review",
        "Approved",
        "Processing",
        "Rejected",
        "Cancelled",
        "Paid",
        "Temporarily unavailable",
      ],
      ctx.state.payoutStatus,
    ) +
    `<div class="stats-row">${metric("Funded balance", "$52,400.00", "PV-F5008 · $50,000 original size")}${metric("Eligible gross profit", "$2,400.00", "Illustrative eligibility response")}${metric("Minimum gross payout", "$1,000.00", "2% of original funded size")}${metric("Captured trader share", "50%", "Illustrative server eligibility response")}</div><div class="trader-checkout-grid"><div class="stack">${panel(
      "Request a payout",
      `${!kyc ? alert("Identity verification is required", "Complete KYC and wait for an approved decision before requesting a payout.", "warning") : alert("Sample eligibility is ready", "Eligibility is revalidated when a request is submitted. No payout is guaranteed.", "info")}${pending ? alert("An existing request needs a decision", "Current request: " + ctx.state.payoutStatus + ". A second request is unavailable.", "warning") : ""}<form data-action="trader-payout-review" class="stack">${select(
        "Requested gross amount · USD",
        "payoutAmount",
        [
          ["1000", "$1,000.00"],
          ["1500", "$1,500.00"],
          ["2000", "$2,000.00"],
        ],
        t.payoutAmount,
        'data-action="trader-change"',
      )}<div class="trader-payout-calculation"><span>Estimated trader net</span><strong class="mono">${selected[1]}</strong><span class="small muted">${selected[0]} × captured 50% share · illustrative response</span></div><div class="form-grid">${select("Asset", "asset", [["USDT", "USDT"]], "USDT", "disabled")}${select("Network", "network", [["TRON_TRC20", "TRON (TRC20)"]], "TRON_TRC20", "disabled")}</div>${field("Sample wallet destination", "wallet", "text", "DEMO_DESTINATION_NOT_A_WALLET", 'required autocomplete="off"')}${field("Confirm sample destination", "confirmWallet", "text", "DEMO_DESTINATION_NOT_A_WALLET", 'required autocomplete="off"')}<p class="small muted">Use the supplied nonpayable sample destination. Do not enter a real wallet.</p><label class="field"><span>Password confirmation · prototype only</span><input name="passwordDemo" type="password" value="DEMO" readonly autocomplete="off" aria-describedby="payout-password-help"><small id="payout-password-help">A fixed demo value shows the protected step. Do not enter a real password.</small></label>${ck("payoutConfirm", "I checked the sample asset, network and destination. A request enters review; it does not guarantee a transfer.")}<button type="submit" class="btn btn-primary" ${!kyc || pending || ctx.state.payoutStatus === "Temporarily unavailable" ? "disabled" : ""}>Review payout request →</button></form>`,
    )}${panel("Payout history", table(["Request / date", "Gross / share", "Trader net", "Destination", "Status", ""], [[`<strong class="mono">PO-1098</strong><div class="small muted">23 Oct 2026</div>`, selected[0] + '<div class="small muted">50% captured share</div>', selected[1], 'USDT · TRON<div class="small muted">DEMO…WALLET</div>', badge(ctx.state.payoutStatus, ctx.state.payoutStatus === "Paid" ? "positive" : "warning"), button("Details", "trader-payout-detail", "ghost")]], { caption: "Sample payout request. Paid state requires separate payment evidence." }))}</div><aside class="stack">${panel("Eligibility checklist", `<div class="trader-checklist"><div>${icon(kyc ? "check" : "clock")} KYC: ${esc(ctx.state.kycStatus)}</div><div>${icon("check")} Billing entitlement active · sample</div><div>${icon("check")} Gross profit above $1,000 minimum</div><div>${icon("clock")} Next eligible: 24 Oct 2026 · UTC</div><div>${icon(pending ? "clock" : "check")} ${pending ? "Existing request: " + esc(ctx.state.payoutStatus) : "No pending request"}</div></div>${!kyc ? link("Complete identity verification →", "#/trader/kyc", "primary") : ""}<div class="divider"></div><p class="small muted">Share and minimum are represented as a returned eligibility snapshot. No future payout-share sequence is inferred here.</p>`)}${panel("Before requesting", `<p>Check the network and destination carefully. Payment review and provider execution happen after request acceptance.</p><p>Approved, submitted to a provider and paid are separate states. An uncertain transfer requires reconciliation before another transfer is attempted.</p>${link("Ask about a payout", "#/trader/new-ticket", "ghost")}`)}</aside></div>`
  );
}
function kyc(ctx) {
  const t = get(ctx),
    step = t.kycStep,
    st = ctx.state.kycStatus;
  const done = [
    "Submitted",
    "Under review",
    "Approved",
    "Rejected",
    "Resubmission required",
  ].includes(st);
  const d = t.kycDraft || {};
  return (
    pageHead(
      "Identity verification",
      "A clear process. Only the information your verification requires.",
      badge(st, st === "Approved" ? "positive" : st === "Rejected" ? "negative" : "warning"),
    ) +
    scenario(
      "KYC status",
      "kycStatus",
      [
        "Not submitted",
        "Draft / incomplete",
        "Submitted",
        "Under review",
        "Approved",
        "Rejected",
        "Resubmission required",
      ],
      st,
    ) +
    `<div class="trader-kyc-grid"><aside><span class="trader-eyebrow">YOUR VERIFICATION</span><h2>Let’s make it official.</h2><p class="muted">Verification is required before eligible payout requests. All entries in this prototype are fictional.</p><ol class="trader-stepper">${["Personal information", "Address & contact", "Identity documents", "Review & submit", "Verification status"].map((l, i) => `<li class="${step === i + 1 ? "active" : step > i + 1 ? "complete" : ""}"><b>${step > i + 1 ? "✓" : i + 1}</b><span>${l}</span></li>`).join("")}</ol><div class="trader-privacy-note">${icon("shield")}<strong>Private evidence, careful handling.</strong><p>This standalone prototype never uploads files. Use the sample document slots; do not supply real identity data.</p></div></aside><section class="panel trader-kyc-form">${done && step !== 5 ? alert("Current case: " + st, "The case status is shared with the Admin workspace. Use the form only to explore a new sample draft.", "info") : ""}${
      step === 1
        ? `<span class="trader-eyebrow">STEP 1 OF 5</span><h2>Your personal information</h2><p class="muted">Use the fictional details below to explore the process.</p><form data-action="trader-kyc-next" class="stack"><div class="form-grid">${field("First name", "firstName", "text", d.firstName || "Maya", 'required maxlength="100"')}${field("Last name", "lastName", "text", d.lastName || "Chen", 'required maxlength="100"')}</div>${field("Date of birth", "dateOfBirth", "date", d.dateOfBirth || "1993-05-14", "required")}<p class="small muted">Your information must match the government ID in an operational flow.</p><button type="submit" class="btn btn-primary">Continue to address →</button></form>`
        : step === 2
          ? `<span class="trader-eyebrow">STEP 2 OF 5</span><h2>Address & contact</h2><form data-action="trader-kyc-next" class="stack">${field("Residential address", "residentialAddress", "text", d.residentialAddress || "12 Example Square, Sample City", 'required minlength="5" maxlength="500"')}${field("Country code", "countryCode", "text", d.countryCode || "GB", 'required pattern="[A-Za-z]{2}" maxlength="2"')}${field("Phone · international format", "phone", "tel", d.phone || "+447700900000", 'required pattern="[+][1-9][0-9]{6,14}"')}<div class="row">${button("← Back", "trader-kyc-back", "secondary")}<button type="submit" class="btn btn-primary">Continue to documents →</button></div></form>`
          : step === 3
            ? `<span class="trader-eyebrow">STEP 3 OF 5</span><h2>Identity documents</h2><p class="muted">Three evidence categories are required by the existing contract.</p><form data-action="trader-kyc-next" class="stack">${[
                ["governmentId", "Government ID", "JPEG, PNG or PDF"],
                ["selfie", "Selfie", "JPEG or PNG"],
                ["proofOfAddress", "Proof of address", "JPEG, PNG or PDF"],
              ]
                .map(
                  ([name, l, formats]) =>
                    `<div class="trader-document-slot"><div>${icon("file")}<strong>${l}</strong><span class="small muted">${formats} · up to 10 MB</span></div>${select(
                      "Sample " + l.toLowerCase() + " slot",
                      name,
                      [
                        ["", "Choose sample evidence"],
                        ["ready", "Sample evidence attached"],
                        ["invalid", "Invalid format sample"],
                        ["oversize", "Over 10 MB sample"],
                      ],
                      d[name] || "",
                    )}</div>`,
                )
                .join(
                  "",
                )}<p class="small muted">No upload is accepted in this artifact. The production flow uses private evidence submission; no document URLs belong in public UI or logs.</p><div class="row">${button("← Back", "trader-kyc-back")}<button type="submit" class="btn btn-primary">Review information →</button></div></form>`
            : step === 4
              ? `<span class="trader-eyebrow">STEP 4 OF 5</span><h2>Review your sample submission</h2>${kv(
                  [
                    ["Name", esc((d.firstName || "Maya") + " " + (d.lastName || "Chen"))],
                    ["Date of birth", esc(d.dateOfBirth || "1993-05-14")],
                    ["Address", esc(d.residentialAddress || "12 Example Square, Sample City")],
                    ["Country", esc(d.countryCode || "GB")],
                    ["Phone", esc(d.phone || "+447700900000")],
                    ["Government ID", "Sample document ready"],
                    ["Selfie", "Sample document ready"],
                    ["Proof of address", "Sample document ready"],
                  ],
                )}<form data-action="trader-kyc-submit" class="stack">${ck("kycConsent", "I have reviewed this fictional submission and understand that an identity review is a separate decision.")}<div class="row">${button("← Back", "trader-kyc-back")}<button type="submit" class="btn btn-primary">Submit sample for review</button></div></form>`
              : `<span class="trader-eyebrow">STEP 5 OF 5</span><div class="trader-kyc-status-icon">${icon(st === "Approved" ? "check" : "clock")}</div><h2>${st === "Approved" ? "Identity verified." : st === "Rejected" ? "Your submission was rejected." : st === "Resubmission required" ? "Some evidence needs attention." : "Your verification is in progress."}</h2><p class="muted">Case KYC-481 · ${esc(st)}</p>${st === "Rejected" || st === "Resubmission required" ? alert("Reviewer feedback", esc(ctx.state.admin?.kycCustomerReason || "The sample proof of address is not readable. Provide a clearer sample document with the full address visible."), "warning") : alert("What happens next", st === "Approved" ? "The sample approval is visible in the payout and Admin workspaces. Payout eligibility is still checked separately." : "An authorized reviewer assesses your case. Submission does not imply approval.", "info")}<div class="row">${link("View payouts", "#/trader/payouts", "primary")}${button("Review sample details", "trader-kyc-restart", "secondary")}</div>`
    }</section></div>`
  );
}
const competitionData = [
  {
    id: "autumn",
    name: "October Trading Cup",
    status: "Registration open",
    tag: "MONTHLY CHALLENGE",
    date: "26–30 Oct 2026",
    count: "842",
    prize: "$5,000 sample reward pool",
    description: "Five days. One shared starting line. A competition shaped by consistency.",
  },
  {
    id: "sprint",
    name: "The Weekly Sprint",
    status: "Live",
    tag: "WEEKLY COMPETITION",
    date: "19–23 Oct 2026",
    count: "426",
    prize: "Configured cash rewards",
    description: "Follow the live rankings as traders navigate this week’s markets.",
  },
  {
    id: "september",
    name: "September Masters",
    status: "Finalized",
    tag: "FINAL RESULTS",
    date: "21–25 Sep 2026",
    count: "1,204",
    prize: "Official results available",
    description: "Final standings and eligible reward requests are ready to review.",
  },
];
function competitions(ctx) {
  const t = get(ctx);
  return (
    pageHead(
      "Competitions",
      "A shared starting line. A place to test your process.",
      badge("SAMPLE EVENTS", "brand"),
    ) +
    `<section class="trader-competition-hero"><div><span class="trader-eyebrow">THE OCTOBER TRADING CUP</span><h2>Great trading<br>has a process.</h2><p>Put yours to the test. Explore the rules, follow the standings and join an eligible sample event.</p>${link("Explore the competition →", "#/trader/competition/autumn", "primary")}</div><div class="trader-trophy-art">${icon("trophy")}<span>OCTOBER<br>TRADING CUP</span><small>26—30.10.2026</small></div></section><div class="trader-section-heading"><h2>On the calendar</h2>${sel("Competition status", "competitionFilter", ["All", "Registration open", "Live", "Finalized"], t.competitionFilter || "All")}</div><div class="grid-3">${competitionData
      .filter(
        (c) =>
          !t.competitionFilter || t.competitionFilter === "All" || t.competitionFilter === c.status,
      )
      .map(
        (c, i) =>
          `<article class="panel trader-competition-card"><div class="trader-competition-number">0${i + 1}</div><div class="row-between"><span class="trader-eyebrow">${c.tag}</span>${badge(c.status, c.status === "Live" ? "positive" : c.status === "Finalized" ? "neutral" : "info")}</div><h2>${c.name}</h2><p class="muted">${c.description}</p>${kv(
            [
              ["Trading dates", c.date + " · UTC"],
              ["Participants", c.count],
              ["Rewards", c.prize],
              ["Entry", "Free · server eligibility required"],
            ],
          )}${link("View details →", "#/trader/competition/" + c.id, "secondary")}</article>`,
      )
      .join(
        "",
      )}</div>${alert("Live rankings are provisional", "Official finalized standings determine reward eligibility. Joining, ranking and reward approval remain separate decisions.", "info")}`
  );
}
const leaders = [
  ["1", "Northstar", "12.48%", "+$6,240.00", "1.24%", "Eligible"],
  ["2", "QuietEdge", "11.92%", "+$5,960.00", "1.06%", "Eligible"],
  ["3", "AtlasFX", "10.85%", "+$5,425.00", "1.72%", "Eligible"],
  ["4", "MayaC", "9.64%", "+$4,820.00", "1.38%", "Eligible"],
  ["5", "SlopeTrader", "9.10%", "+$4,550.00", "2.14%", "Eligible"],
  ["6", "Riverstone", "8.88%", "+$4,440.00", "1.68%", "Eligible"],
];
function competition(ctx, leaderboard = false) {
  const t = get(ctx),
    c = competitionData.find((x) => x.id === ctx.detail) || competitionData[0],
    final = c.status === "Finalized";
  return (
    pageHead(
      leaderboard ? "Official leaderboard" : c.name,
      c.date + " · UTC · " + c.status,
      link("← Competitions", "#/trader/competitions", "ghost"),
    ) +
    tabs(
      [
        ["Overview", "#/trader/competition/" + c.id],
        ["Leaderboard", "#/trader/leaderboard/" + c.id],
      ],
      leaderboard ? "Leaderboard" : "Overview",
    ) +
    (leaderboard
      ? `${alert(final ? "Final standings" : "Live standings · provisional", final ? "The competition is finalized. Reward requests remain subject to KYC and configured reward eligibility." : "These sample standings may change. Live rank does not guarantee a prize.", final ? "info" : "warning")}<div class="stats-row">${metric("Participants", c.count, "Sample public aliases")}${metric("Your sample rank", "#4", "MayaC")}${metric("Score", "9.64%", "Sample profit-based ranking")}${metric("Standing", final ? "Finalized" : "Provisional", "Separate from reward eligibility")}</div>${panel(
          "Rankings",
          table(
            ["Rank", "Trader alias", "Score / profit", "Net P&L", "Drawdown", "Status", "Prize"],
            leaders.map((r, i) => [
              `<strong class="mono">${r[0]}</strong>`,
              `<strong ${i === 3 ? 'class="trader-you"' : ""}>${r[1]}${i === 3 ? " · YOU" : ""}</strong>`,
              `<span class="mono positive">${r[2]}</span>`,
              `<span class="mono">${r[3]}</span>`,
              r[4],
              badge(final ? "Finalized" : "Active", "neutral"),
              badge(r[5], "info"),
            ]),
            {
              caption:
                "Illustrative leaderboard. Source score/profit and drawdown are exposed separately.",
            },
          ),
          button("Refresh standings", "trader-refresh", "secondary"),
        )}${final ? panel("Your reward eligibility", `<div class="row-between"><div><h3>Sample configured reward</h3><p class="muted">A finalized placement may map to a reward. Destination collection is gated by KYC.</p></div>${button("Request sample reward", "trader-prize", "primary")}</div>`) : ""}`
      : `<div class="trader-competition-detail"><section class="stack">${panel(
          "Competition overview",
          `<div class="row-between">${badge(c.status, c.status === "Live" ? "positive" : "brand")}<span class="small muted">RULE SNAPSHOT V1</span></div><h2>${c.name}</h2><p class="muted">${c.description}</p>${kv(
            [
              ["Registration opens", "23 Oct 2026 · 00:00 UTC"],
              ["Registration closes", "25 Oct 2026 · 23:59 UTC"],
              ["Trading begins", "26 Oct 2026 · 00:00 UTC"],
              ["Trading ends", "30 Oct 2026 · 21:00 UTC"],
              ["Entry", "Free · sample configured event"],
              [
                "Participation",
                t.competitionJoined ? "Joined · sample participation" : "Not joined",
              ],
            ],
          )}<div class="row">${button(t.competitionJoined ? "View competition account" : "Join sample competition", "trader-competition-join", "primary", c.status !== "Registration open" ? "disabled" : "")}${link("View leaderboard →", "#/trader/leaderboard/" + c.id, "secondary")}</div>`,
        )}${panel(
          "Rules & allowed markets",
          table(
            ["Setting", "Captured rule"],
            [
              ["Starting balance", "$50,000.00 · simulated"],
              ["Allowed markets", "EURUSD, GBPUSD, USDJPY, XAUUSD"],
              ["Maximum lot size", "1.00 · sample configured limit"],
              ["Maximum open positions", "5 · sample configured limit"],
              ["Hedging", "Allowed in sample snapshot"],
              ["Risk constraints", "Configured daily and maximum loss apply"],
              ["Scoring", "Profit percentage · drawdown shown separately"],
              ["End-of-event policy", "Captured event snapshot governs closure"],
            ],
          ) +
            alert(
              "Competition rules are event-specific",
              "The values above are clearly labelled sample configuration. They do not replace a purchased evaluation or funded rule snapshot.",
              "info",
            ),
        )}</section><aside class="stack">${panel(
          "Reward map",
          `<div class="trader-reward-pool">${icon("trophy")}<span class="muted small">SAMPLE CONFIGURED REWARDS</span><h2>$5,000</h2></div>${kv(
            [
              ["1st place", "$2,500 sample cash reward"],
              ["2nd place", "$1,500 sample cash reward"],
              ["3rd place", "$1,000 sample cash reward"],
            ],
          )}<p class="small muted">Only configured rewards and finalized official standings create eligibility. KYC is required for cash destination requests.</p>`,
        )}${panel(
          "Leaderboard preview",
          table(
            ["#", "Alias", "Score"],
            leaders.slice(0, 3).map((r) => [r[0], r[1], r[2]]),
          ),
          link("Full standings", "#/trader/leaderboard/" + c.id, "ghost"),
        )}</aside></div>`)
  );
}
function affiliates(ctx) {
  const t = get(ctx);
  t.affiliatePage ??= 1;
  return (
    pageHead(
      "Affiliates",
      "Your referral codes and recorded commissions.",
      badge("ATTRIBUTION & RECORDS", "brand"),
    ) +
    `<div class="stats-row">${metric("Recorded commissions", "$142.50", "Sample confirmed commission records")}${metric("Referral code", "MAYAC", "Illustrative active code")}${metric("Related payments", "18", "Sample paid referrals")}${metric("Attribution", "Recorded at purchase", "Where exposed by the source contract")}</div><div class="grid-2">${panel(
      "Your referral code",
      `<div class="trader-referral-code mono">MAYAC ${button("Copy code", "trader-copy-affiliate", "secondary")}</div><p class="muted">Share your code with prospective traders. Accepted attribution is recorded with the qualifying payment.</p>${kv(
        [
          ["Code status", badge("Active", "positive")],
          ["Sample trader", "PV-1042"],
          ["Attribution", "Recorded payment association"],
          ["Discount", "Only if a separate eligible coupon applies"],
        ],
      )}`,
    )}${panel("How the record works", `<ol class="trader-payment-steps"><li><b>1</b><div><strong>A referral uses your code</strong><span>Attribution is captured where supported</span></div></li><li><b>2</b><div><strong>Related payment is recorded</strong><span>Pending payment is not settled revenue</span></div></li><li><b>3</b><div><strong>Commission record is visible</strong><span>Read the recorded amount and status</span></div></li></ol>`)}</div>${panel(
      "Commission history",
      table(
        ["Commission ID", "Related payment", "Amount", "Payment status", "Recorded · UTC"],
        (t.affiliatePage === 1
          ? [
              ["COM-204", "PAY-8849", "$9.50", "Confirmed", "23 Oct 2026 · 08:22"],
              ["COM-203", "PAY-8838", "$14.50", "Confirmed", "22 Oct 2026 · 14:06"],
              ["COM-202", "PAY-8824", "$4.50", "Confirmed", "21 Oct 2026 · 11:48"],
              ["COM-201", "PAY-8808", "$24.50", "Confirmed", "20 Oct 2026 · 09:34"],
            ]
          : [
              ["COM-200", "PAY-8790", "$14.50", "Confirmed", "19 Oct 2026 · 16:20"],
              ["COM-199", "PAY-8776", "$9.50", "Confirmed", "18 Oct 2026 · 08:42"],
            ]
        ).map((r) => [r[0], r[1], r[2], badge(r[3], "positive"), r[4]]),
        {
          caption:
            "Illustrative recorded commissions. No affiliate withdrawal workflow is exposed.",
        },
      ) +
        `<div class="trader-pagination"><span class="small muted">Page ${t.affiliatePage} of 2 · sample records</span>${button(t.affiliatePage === 1 ? "Next →" : "← Previous", "trader-affiliate-page", "secondary")}</div>`,
    )}${alert("Transparent record keeping", "The source exposes codes and recorded commissions. No unsupported affiliate withdrawal mechanism or public leaderboard is added.", "info")}`
  );
}
const categories = [
  ["TRADING", "Trading"],
  ["CHALLENGE", "Challenge"],
  ["ACCOUNT", "Account"],
  ["KYC", "Identity verification"],
  ["PAYOUT", "Payout"],
  ["PAYMENT", "Payment"],
  ["COMPETITION", "Competition"],
  ["TECHNICAL", "Technical"],
  ["GENERAL", "General"],
];
function support(ctx) {
  const t = get(ctx),
    tickets = ctx.state.tickets
      .filter((x) => (x.traderId || "PV-1042") === "PV-1042")
      .filter(
        (x) =>
          t.ticketFilter === "all" ||
          (t.ticketFilter === "resolved"
            ? ["Resolved", "Closed", "RESOLVED", "CLOSED"].includes(x.status)
            : !["Resolved", "Closed", "RESOLVED", "CLOSED"].includes(x.status)),
      )
      .filter(
        (x) =>
          !t.ticketSearch ||
          (x.id + " " + x.subject).toLowerCase().includes(t.ticketSearch.toLowerCase()),
      );
  return (
    pageHead(
      "How can we help?",
      "A clear conversation. The right context. Help when you need it.",
      link("Create a ticket +", "#/trader/new-ticket", "primary"),
    ) +
    `<div class="trader-support-quick"><button data-action="trader-help" data-topic="Billing & payments">${icon("wallet")}<strong>Billing & payments</strong><span>Invoices, renewals and payment outcomes →</span></button><button data-action="trader-help" data-topic="Trading & risk">${icon("chart")}<strong>Trading & risk</strong><span>Order status, risk floors and readiness →</span></button><button data-action="trader-help" data-topic="Identity & payouts">${icon("shield")}<strong>Identity & payouts</strong><span>Review stages and eligibility →</span></button></div>${panel(
      "Your conversations",
      `<div class="table-tools">${sel(
        "Ticket status",
        "ticketFilter",
        [
          ["all", "All conversations"],
          ["open", "Open conversations"],
          ["resolved", "Resolved / closed"],
        ],
        t.ticketFilter,
      )}${field("Find a ticket", "ticketSearch", "search", t.ticketSearch || "", 'data-action="trader-change" placeholder="Ticket ID or subject"')}</div>${
        tickets.length
          ? table(
              ["Conversation", "Category", "Status", "Last update · UTC", ""],
              tickets.map((x) => [
                `<strong>${esc(x.subject)}</strong><div class="small muted mono">${esc(x.id)}</div>`,
                esc(x.category),
                badge(
                  x.status,
                  ["Resolved", "Closed", "RESOLVED", "CLOSED"].includes(x.status)
                    ? "positive"
                    : "info",
                ),
                esc(x.updated),
                link("Open →", "#/trader/ticket/" + x.id, "ghost"),
              ]),
              { caption: "Only customer-visible ticket information is shown." },
            )
          : empty(
              "No conversations match",
              "Create a ticket to start a conversation with the support team.",
              link("Create a ticket", "#/trader/new-ticket", "primary"),
            )
      }`,
    )}<div class="grid-2">${panel("Include the right references", `<p>For a trading question, include your account ID and order or execution reference. For a payment question, include your invoice ID and the status shown.</p><p class="small muted">Never include your password, authentication token, full identity document or wallet recovery phrase.</p>`)}${panel("A visible thread, end to end", `<p>Your replies and customer-visible agent messages stay together in the ticket. Status changes help you see whether support is reviewing the case or waiting for your response.</p><p class="small muted">Internal notes and operational escalations stay in the agent workspace.</p>`)}</div>`
  );
}
function newTicket(ctx) {
  return (
    pageHead(
      "Start a conversation",
      "Tell us what happened and include the relevant reference.",
      link("← Your tickets", "#/trader/support", "ghost"),
    ) +
    `<div class="trader-support-compose"><section class="panel"><form data-action="trader-ticket-create" class="stack">${select("Category", "category", categories, "GENERAL")}${field("Subject", "subject", "text", "", 'required minlength="3" maxlength="200" placeholder="A short description of the issue"')}<label class="field"><span>Description</span><textarea name="description" rows="7" required minlength="10" maxlength="10000" placeholder="What happened? What did you expect? Include any relevant account, payment or order reference."></textarea></label>${field("Related reference · optional context", "reference", "text", "", 'placeholder="For example PV-25018 or PV-INV-7721"')}<p class="small muted">The current ticket contract has category, subject and description. This reference is included as description context.</p><button type="submit" class="btn btn-primary">Create sample ticket →</button></form></section><aside class="stack">${panel("Useful details", `<ul class="trader-help-list"><li>Your account or invoice ID</li><li>The time the issue occurred · UTC</li><li>What the screen currently shows</li><li>The outcome you were expecting</li></ul>`)}${alert("Keep sensitive data out", "Use fictional text in this prototype. Support does not need your password or wallet recovery phrase.", "warning")}</aside></div>`
  );
}
function ticket(ctx) {
  const x = ctx.state.tickets.find(
    (x) => x.id === ctx.detail && (x.traderId || "PV-1042") === "PV-1042",
  );
  if (!x)
    return empty(
      "Ticket not found",
      "Select an existing sample conversation.",
      link("Back to support", "#/trader/support"),
    );
  const closed = ["Resolved", "Closed", "RESOLVED", "CLOSED"].includes(x.status);
  return (
    pageHead(
      x.subject,
      `${x.id} · ${x.category} · Customer conversation`,
      link("← All tickets", "#/trader/support", "ghost"),
    ) +
    `<div class="trader-ticket-layout"><section class="panel trader-thread"><div class="row-between"><h2>Conversation</h2>${badge(x.status, closed ? "positive" : "info")}</div><div class="trader-messages">${x.messages
      .filter((m) => m.internal !== true && m.visibility !== "INTERNAL_NOTE")
      .map(
        (m) =>
          `<article class="trader-message ${String(m.author).toLowerCase() === "trader" ? "from-trader" : "from-agent"}"><div class="row-between"><strong>${String(m.author).toLowerCase() === "trader" ? "You" : "Prop Venturas Support"}</strong><span class="small muted">${esc(m.time)}</span></div><p>${esc(m.text || m.body || "")}</p></article>`,
      )
      .join(
        "",
      )}</div>${closed ? alert("This conversation is " + x.status.toLowerCase(), "You can reopen the sample ticket if you need more help.", "info") : `<form data-action="trader-ticket-reply" class="trader-reply-composer"><label class="field"><span>Your reply</span><textarea name="reply" rows="4" required minlength="2" maxlength="10000" placeholder="Add more context or reply to support…"></textarea></label><div class="row-between"><span class="small muted">Visible to you and the support team</span><button type="submit" class="btn btn-primary">Send sample reply →</button></div></form>`}${closed ? button("Reopen conversation", "trader-ticket-reopen", "secondary", data("id", x.id)) : ""}</section><aside class="stack">${panel(
      "Ticket details",
      kv([
        ["Ticket ID", `<span class="mono">${esc(x.id)}</span>`],
        ["Category", esc(x.category)],
        ["Status", badge(x.status, "info")],
        ["Last updated", esc(x.updated)],
        ["Related account", esc(ctx.state.accountId)],
      ]),
    )}${panel("Keep the context together", `<p>Reply in this conversation to help support follow the same history.</p><p class="small muted">Internal agent notes are never rendered in this customer conversation.</p>`)}</aside></div>`
  );
}
function profile(ctx) {
  const t = get(ctx),
    p = t.profile;
  return (
    pageHead(
      "Your profile",
      "The details attached to your trader identity.",
      badge("TRADER PV-1042", "neutral"),
    ) +
    `<div class="trader-profile-layout"><aside class="panel trader-profile-card"><div class="trader-large-avatar">${esc(p.firstName[0] || "M")}${esc(p.lastName[0] || "C")}</div><h2>${esc(p.firstName)} ${esc(p.lastName)}</h2><p class="muted">maya.chen@example.test</p>${badge("Email verified", "positive")}<div class="divider"></div>${kv(
      [
        ["Trader ID", "PV-1042"],
        ["Registered", "01 Oct 2026"],
        ["Account status", "Active"],
        ["Profile version", String(t.profileVersion || 1)],
      ],
    )}${link("Manage security →", "#/trader/security", "ghost")}</aside>${panel("Profile information", `<form data-action="trader-profile-save" class="stack"><div class="form-grid">${field("First name", "firstName", "text", p.firstName, 'required maxlength="100"')}${field("Last name", "lastName", "text", p.lastName, 'required maxlength="100"')}</div>${field("Email address", "email", "email", "maya.chen@example.test", "readonly")}<p class="small muted">Email changes are not exposed by the current profile update contract.</p>${field("Country code", "countryCode", "text", p.countryCode, 'required pattern="[A-Za-z]{2}" maxlength="2"')}${ck("marketingConsent", "I would like to receive optional product and marketing updates.", p.marketingConsent)}<div class="divider"></div><div class="row-between"><span class="small muted">Changes are saved to the local prototype only.</span><button type="submit" class="btn btn-primary">Save profile</button></div></form>`)}</div>`
  );
}
function security(ctx) {
  const t = get(ctx);
  return (
    pageHead(
      "Security",
      "Know where you are signed in. Stay in control.",
      link("Password recovery", "#/trader/forgot-password", "secondary"),
    ) +
    `<div class="stats-row">${metric("Active sample sessions", String(t.sessions.length), "Current and other sample devices")}${metric("Email status", "Verified", "maya.chen@example.test")}${metric("Recent successful login", "23 Oct", "2026 · 08:40 UTC")}${metric("Session controls", "Available", "Individual and all-session revoke")}</div>${panel(
      "Active sessions",
      table(
        ["Device / session", "Network", "Last active · UTC", "Expires · UTC", ""],
        [
          [
            "current",
            "Chrome · macOS",
            "Current sample session",
            "203.0.113.24",
            "23 Oct 2026 · 10:26",
            "30 Oct 2026 · 08:40",
          ],
          [
            "chrome",
            "Chrome · Windows",
            "Desktop browser",
            "198.51.100.12",
            "22 Oct 2026 · 17:42",
            "29 Oct 2026 · 14:10",
          ],
          [
            "mobile",
            "Safari · iOS",
            "Mobile browser",
            "203.0.113.68",
            "21 Oct 2026 · 09:12",
            "28 Oct 2026 · 09:12",
          ],
        ]
          .filter((x) => t.sessions.includes(x[0]))
          .map((x) => [
            `<strong>${x[1]}</strong><div class="small muted">${x[2]}</div>`,
            `<span class="mono">${x[3]}</span><div class="small muted">Documentation-only sample IP</div>`,
            x[4],
            x[5],
            x[0] === "current"
              ? badge("This session", "brand")
              : button("Revoke session", "trader-revoke-session", "danger", data("session", x[0])),
          ]),
        { caption: "Fictional sessions and reserved documentation IP addresses." },
      ),
      button("Sign out everywhere", "trader-signout-all", "danger"),
    )}<div class="grid-2">${panel(
      "Recent security activity",
      table(
        ["Activity", "Result", "Time · UTC"],
        [
          ["Trader login", badge("Success", "positive"), "23 Oct 2026 · 08:40"],
          ["Email verification", badge("Success", "positive"), "01 Oct 2026 · 12:18"],
          ["Trader login", badge("Failed", "negative"), "20 Oct 2026 · 07:22"],
        ],
        { caption: "Illustrative security events" },
      ),
    )}${panel("Recovery & session expiry", `<h3>Recover your access safely</h3><p>Request a password reset from the email recovery screen. New-password validation requires at least 12 characters in the current source contract.</p><div class="row">${link("Password recovery", "#/trader/forgot-password", "secondary")}${link("Preview session expired", "#/trader/session-expired", "ghost")}</div><p class="small muted">No unsupported trader two-factor setup flow is added.</p>`)}</div>`
  );
}
function auth(ctx) {
  const page = ctx.page,
    t = get(ctx);
  const side = `<aside class="trader-auth-story"><span class="trader-eyebrow">PROP VENTURAS</span><h2>A considered approach<br>to what comes next.</h2><p>A simulated trading evaluation with clear objectives, visible risk and a process you can understand.</p><div class="trader-auth-art"><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div><div class="trader-auth-story-foot"><span>Clarity in every decision.</span><span>SIMULATED TRADING</span></div></aside>`;
  let body = "";
  if (page === "login")
    body = `<span class="trader-eyebrow">WELCOME BACK</span><h1>Your next session<br>starts here.</h1><p class="muted">Sign in to your Prop Venturas workspace.</p><form data-action="trader-auth-login" class="stack">${field("Email address", "email", "email", "maya.chen@example.test", 'required autocomplete="off"')}<label class="field"><span>Password · demo value</span><div class="trader-password-field"><input type="${t.showPassword ? "text" : "password"}" name="password" value="DEMO-ONLY-123" readonly autocomplete="off">${button(t.showPassword ? "Hide" : "Show", "trader-show-password", "ghost")}</div><small>Fixed fictional value. Do not enter real credentials.</small></label><div class="row-between">${ck("remember", "Remember this sample device")}${link("Forgot password?", "#/trader/forgot-password", "ghost")}</div><button type="submit" class="btn btn-primary trader-full">Enter sample workspace →</button></form><p class="small muted">New to Prop Venturas? <a href="#/trader/register">Create an account</a></p>`;
  if (page === "register")
    body = `<span class="trader-eyebrow">A CLEAR START</span><h1>Create your account.</h1><p class="muted">Explore the complete sample registration journey.</p><form data-action="trader-auth-register" class="stack"><div class="form-grid">${field("First name", "firstName", "text", "Maya", 'required maxlength="100"')}${field("Last name", "lastName", "text", "Chen", 'required maxlength="100"')}</div>${field("Email address", "email", "email", "maya.chen@example.test", 'required autocomplete="off"')}${field("Country code", "country", "text", "GB", 'required pattern="[A-Za-z]{2}" maxlength="2"')}<div class="form-grid">${field("Password · fixed demo", "password", "password", "DEMO-ONLY-123", 'readonly autocomplete="off"')}${field("Confirm · fixed demo", "passwordConfirmation", "password", "DEMO-ONLY-123", 'readonly autocomplete="off"')}</div><p class="small muted">Source password minimum: 12 characters. Fixed sample credentials are used here.</p>${ck("acceptTerms", "I accept the sample Terms of Service.")} ${ck("acceptPrivacy", "I acknowledge the sample Privacy Notice.")} ${ck("acceptRiskDisclosure", "I understand this is simulated trading and acknowledge the risk disclosure.")} ${ck("acceptMarketing", "Send me optional product updates.")}<button type="submit" class="btn btn-primary">Create sample account →</button></form><p class="small muted">Already registered? <a href="#/trader/login">Sign in</a></p>`;
  if (page === "verify-email")
    body = `<span class="trader-auth-icon">${icon("mail")}</span><h1>Check your inbox.</h1><p class="muted">A verification email would be sent to <strong>maya.chen@example.test</strong>.</p>${alert(t.emailVerified ? "Sample email verified" : "Verification pending", t.emailVerified ? "You can continue to the local workspace." : "A valid verification link is required before the server marks an email as verified. No email is sent by this prototype.", t.emailVerified ? "positive" : "info")}<div class="stack">${button("Simulate valid verification link", "trader-verify-email", "primary")}${button("Resend sample email", "trader-auth-resend", "secondary")}${link("Back to sign in", "#/trader/login", "ghost")}</div>`;
  if (page === "forgot-password")
    body = `<span class="trader-auth-icon">${icon("lock")}</span><h1>Let’s recover access.</h1><p class="muted">Enter your email to request a password-reset link.</p>${t.resetRequested ? alert("If an account exists, an email would be sent", "This local prototype sends no email and does not disclose account existence.", "info") : ""}<form data-action="trader-auth-forgot" class="stack">${field("Email address", "email", "email", "maya.chen@example.test", 'required autocomplete="off"')}<button type="submit" class="btn btn-primary">Request sample reset link</button></form><div class="row">${link("Preview valid reset link", "#/trader/reset-password", "ghost")}${link("Preview expired link", "#/trader/invalid-reset", "ghost")}</div>${link("← Back to sign in", "#/trader/login", "ghost")}`;
  if (page === "reset-password")
    body = `<span class="trader-auth-icon">${icon("lock")}</span><h1>Choose a new password.</h1><p class="muted">This demonstration uses fixed fictional credentials. No password is stored.</p><form data-action="trader-auth-reset" class="stack">${field("New password · fixed demo", "password", "password", "DEMO-ONLY-123", 'readonly autocomplete="off"')}${field("Confirm new password · fixed demo", "passwordConfirmation", "password", "DEMO-ONLY-123", 'readonly autocomplete="off"')}<p class="small muted">The source requires 12–256 characters and matching confirmation. The reset token remains server-validated.</p><button type="submit" class="btn btn-primary">Complete sample reset</button></form>`;
  if (page === "invalid-reset")
    body = `<span class="trader-auth-icon">${icon("clock")}</span><h1>This link has expired.</h1><p class="muted">A reset link can be invalid, expired or already used. Request a fresh link to continue safely.</p><div class="stack">${link("Request a new link", "#/trader/forgot-password", "primary")}${link("Back to sign in", "#/trader/login", "secondary")}</div>`;
  if (page === "session-expired")
    body = `<span class="trader-auth-icon">${icon("lock")}</span><h1>Your session has ended.</h1><p class="muted">Sign in again to continue. Never assume an order or payment failed because your session expired.</p>${alert("Check authoritative status after signing in", "Preserve any invoice or request reference. Confirm its current state before sending a duplicate request.", "warning")}${link("Sign in again →", "#/trader/login", "primary")}`;
  return `<div class="trader-auth-layout">${side}<section class="trader-auth-form">${sample}${body}<div class="trader-auth-disclaimer">Local prototype · No authentication requests, real credentials or email delivery.</div></section></div>`;
}
export function render(ctx) {
  const t = get(ctx);
  if (
    [
      "login",
      "register",
      "verify-email",
      "forgot-password",
      "reset-password",
      "invalid-reset",
      "session-expired",
    ].includes(ctx.page)
  )
    return auth(ctx);
  const pages = {
    overview,
    challenges,
    checkout,
    invoice,
    subscriptions,
    terminal,
    history,
    analytics,
    funded,
    payouts,
    kyc,
    competitions,
    affiliates,
    support,
    "new-ticket": newTicket,
    ticket,
    profile,
    security,
  };
  if (ctx.page === "competition") return competition(ctx);
  if (ctx.page === "leaderboard") return competition(ctx, true);
  const html = (pages[ctx.page] || overview)(ctx);
  return ctx.page === "terminal" && t.unresolved
    ? html.replace(
        /(<button[^>]*data-action="trader-(?:modify|partial|close-position|cancel-order|mobile-order|mobile-buy|mobile-sell)"[^>]*)(>)/g,
        "$1 disabled$2",
      )
    : html;
}
function formData(el) {
  return new FormData(el.tagName === "FORM" ? el : el.closest("form"));
}
function inputValue(el, name) {
  return el.closest("section, .panel-body, form")?.querySelector(`[name="${name}"]`)?.value || "";
}
function execution(ctx, key) {
  const t = get(ctx);
  const messages = {
    ack: {
      title: "Request acknowledged · fill unconfirmed",
      body: "Sample request REQ-62014 was acknowledged. No position or balance change is inferred. Refresh authoritative order/execution status before retrying.",
      tone: "info",
    },
    reject: {
      title: "Order rejected",
      body: "Sample rejection: MARGIN_INSUFFICIENT. No successful execution is implied. Review volume and current account readiness before another request.",
      tone: "negative",
    },
    uncertain: {
      title: "Execution outcome is uncertain",
      body: "The response was interrupted after submission. Preserve request REQ-62014 and its retry identity. Do not submit a duplicate; reconcile authoritative status first.",
      tone: "warning",
    },
    pending: {
      title: "Order submission pending",
      body: "Sample request REQ-62014 is still pending. Duplicate submission is unavailable until the outcome is reconciled.",
      tone: "info",
    },
    fill: {
      title: "Sample execution confirmed",
      body: "Explicit demo outcome: execution EX-DEMO-62014 is confirmed. This standalone prototype does not execute a real order or alter financial balances.",
      tone: "positive",
    },
  };
  t.execution = messages[key] || messages.ack;
  t.unresolved = ["ack", "uncertain", "pending"].includes(key);
  ctx.closeModal();
  ctx.rerender();
}
function mobileOrder(ctx) {
  const t = get(ctx);
  ctx.modal(
    "Order ticket · " + t.symbol,
    `<form data-action="trader-order-submit" class="stack">${select("Side", "side", ["Buy", "Sell"], t.side)}${select(
      "Type",
      "orderType",
      [
        ["MARKET", "Market"],
        ["LIMIT", "Limit"],
        ["STOP", "Stop"],
      ],
      t.orderType,
    )}${field("Volume (lots)", "volume", "text", "0.50", 'required inputmode="decimal"')}${field("Requested price · for limit / stop", "price", "text", "1.08426", 'inputmode="decimal"')}<div class="form-grid">${field("Stop loss", "stopLoss", "text", "1.08120")}${field("Take profit", "takeProfit", "text", "1.08920")}</div>${select(
      "Explicit demo outcome",
      "orderOutcome",
      [
        ["ack", "Acknowledged · fill unconfirmed"],
        ["reject", "Rejected"],
        ["uncertain", "Uncertain execution"],
        ["pending", "Submission pending"],
        ["fill", "Sample execution confirmed"],
      ],
      "ack",
    )}<button type="submit" class="btn btn-primary" ${t.terminal !== "Sample live quotes" || t.unresolved ? "disabled" : ""}>Submit sample request</button><p class="small muted">All prices and financial estimates are illustrative. No execution leaves this browser.</p></form>`,
    { className: "trader-bottom-sheet" },
  );
}
export async function action(name, el, event, ctx) {
  if (!name.startsWith("trader-")) return false;
  const t = get(ctx),
    state = ctx.state;
  let d;
  if (
    t.unresolved &&
    [
      "trader-order-submit",
      "trader-modify",
      "trader-save-protection",
      "trader-partial",
      "trader-close-position",
      "trader-confirm-close",
      "trader-cancel-order",
      "trader-cancel-order-confirm",
    ].includes(name)
  ) {
    ctx.toast(
      "The previous request is unresolved. Reconcile authoritative status before another mutation.",
    );
    return true;
  }
  switch (name) {
    case "trader-change": {
      const shared = ["paymentStatus", "kycStatus", "payoutStatus"];
      if (shared.includes(el.name)) {
        state[el.name] =
          el.name === "paymentStatus"
            ? {
                "Payment confirmed": "Confirmed",
                "Invoice expired": "Expired",
                "Payment failed": "Failed",
                "Settlement outcome uncertain": "Settlement uncertain",
              }[el.value] || el.value
            : el.value;
        if (el.name === "kycStatus")
          t.kycStep = ["Not submitted", "Draft / incomplete"].includes(el.value) ? 1 : 5;
      } else {
        t[el.name] = el.value;
        if (el.name === "symbol" || el.name === "side") {
          t.stopLoss = "";
          t.takeProfit = "";
        }
      }
      ctx.rerender();
      return true;
    }
    case "trader-tier":
      t.tier = Number(el.dataset.index);
      t.couponResult = null;
      ctx.rerender();
      return true;
    case "trader-terms":
      t.terms = el.checked;
      ctx.rerender();
      return true;
    case "trader-checkout-terms":
      t.checkoutTerms = el.checked;
      ctx.rerender();
      return true;
    case "trader-compare":
      t.compare = !t.compare;
      ctx.rerender();
      return true;
    case "trader-rules":
      rulesModal(ctx);
      return true;
    case "trader-checkout":
      if (t.window !== "open" || !t.terms) {
        ctx.toast("Review the terms and choose an eligible open-window scenario.");
        return true;
      }
      ctx.navigate("#/trader/checkout");
      return true;
    case "trader-coupon": {
      t.coupon = inputValue(el, "coupon").trim().toUpperCase();
      t.couponResult =
        { VENTURA10: "valid", EXPIRED: "expired", OTHER: "notApplicable", PENDING: "pending" }[
          t.coupon
        ] || "invalid";
      ctx.rerender();
      return true;
    }
    case "trader-create-invoice":
      if (t.window !== "open" || !t.checkoutTerms || t.couponResult === "pending") {
        ctx.toast("Complete the checkout eligibility and acknowledgement steps first.");
        return true;
      }
      t.referral = document.querySelector('[name="referral"]')?.value || "";
      state.paymentStatus = "Awaiting payment";
      ctx.navigate("#/trader/invoice");
      return true;
    case "trader-copy-reference":
      try {
        await navigator.clipboard.writeText("DEMO PV-INV-7721 · NO PAYMENT ADDRESS");
        ctx.toast("Copied the nonpayable sample invoice reference.");
      } catch {
        ctx.toast("Sample reference: PV-INV-7721. No payment address exists.");
      }
      return true;
    case "trader-refresh-payment":
      ctx.toast("Sample status refreshed: " + state.paymentStatus + ". No provider was contacted.");
      return true;
    case "trader-account":
      state.accountId = el.dataset.id;
      ctx.rerender();
      ctx.toast("Selected account updated: " + state.accountId);
      return true;
    case "trader-equity-period":
      t.equityPeriod = el.dataset.period;
      ctx.rerender();
      ctx.toast(
        "Illustrative " + t.equityPeriod + " chart view. Representative points remain sample data.",
      );
      return true;
    case "trader-manage-subscription":
      state.accountId = el.dataset.id;
      ctx.rerender();
      ctx.toast("Managing " + state.accountId);
      return true;
    case "trader-renew":
      ctx.modal(
        "Renewal eligibility",
        `<div class="stack">${alert("Sample renewal window", "Saturday–Sunday UTC. Current selected challenge-page window: " + t.window + ". A server must authorize a real renewal.", "info")}${kv(
          [
            ["Account", esc(state.accountId)],
            ["Current entitlement", t.subscriptionState],
            ["Purpose", "Weekly renewal · separate from funded unlock"],
          ],
        )}${button("Continue in open-window demo", "trader-renew-checkout", "primary")}${button("Close", "close-modal", "secondary")}</div>`,
      );
      return true;
    case "trader-renew-checkout":
      t.window = "open";
      t.terms = true;
      t.checkoutTerms = false;
      t.tier = state.accountId === "PV-10042" ? 3 : state.accountId === "PV-F5008" ? 2 : 1;
      ctx.navigate("#/trader/checkout");
      return true;
    case "trader-funded-unlock":
      ctx.modal(
        "Funded unlock eligibility",
        `<div class="stack">${alert("Eligibility check · sample only", "Review approval, KYC, funded provisioning state and the server-supplied unlock charge are separate gates.", "info")}${kv(
          [
            ["Review", badge(state.reviewStatus, "info")],
            ["KYC", badge(state.kycStatus, "warning")],
            ["Unlock amount", "Not supplied by a live eligibility response"],
            ["Action", "Unavailable until eligibility and amount are returned"],
          ],
        )}${link("View funded account", "#/trader/funded", "primary")}</div>`,
      );
      return true;
    case "trader-symbol":
      t.symbol = el.dataset.symbol;
      t.stopLoss = "";
      t.takeProfit = "";
      ctx.rerender();
      return true;
    case "trader-side":
      t.side = el.dataset.side;
      t.stopLoss = "";
      t.takeProfit = "";
      ctx.rerender();
      return true;
    case "trader-timeframe":
      t.timeframe = el.dataset.tf;
      ctx.rerender();
      return true;
    case "trader-terminal-tab":
      t.terminalTab = el.dataset.tab;
      ctx.rerender();
      return true;
    case "trader-order-submit":
      d = formData(el);
      if (t.terminal !== "Sample live quotes") {
        ctx.toast("Trading readiness is unavailable in this scenario.");
        return true;
      }
      t.side = d.get("side") || t.side;
      t.orderType = d.get("orderType") || t.orderType;
      t.volume = d.get("volume");
      t.stopLoss = d.get("stopLoss");
      t.takeProfit = d.get("takeProfit");
      t.orderOutcome = d.get("orderOutcome") || "ack";
      if (!/^\d+(\.\d+)?$/.test(t.volume) || /^0(\.0+)?$/.test(t.volume)) {
        ctx.toast("Enter a positive decimal sample volume.");
        return true;
      }
      execution(ctx, t.orderOutcome);
      return true;
    case "trader-mobile-order":
      mobileOrder(ctx);
      return true;
    case "trader-mobile-sell":
      t.side = "Sell";
      mobileOrder(ctx);
      return true;
    case "trader-mobile-buy":
      t.side = "Buy";
      mobileOrder(ctx);
      return true;
    case "trader-terminal-risk":
      ctx.modal(
        "Account readiness & risk",
        `<div class="stack">${selector(ctx)}${kv([
          ["Readiness", t.terminal],
          ["Equity", money(account(ctx).equity)],
          ["Daily buffer", money(account(ctx).dailyBuffer)],
          ["Maximum-loss buffer", money(account(ctx).riskBuffer)],
          ["Executable-side price", "Bid to close a buy · ask to close a sell"],
          ["Billing", "Independent entitlement required"],
        ])}${alert("Readiness is authoritative", "A chart, displayed buffer or click cannot certify risk, quotes, market session or financial execution.", "warning")}</div>`,
        { className: "trader-drawer" },
      );
      return true;
    case "trader-fullscreen":
      ctx.modal(
        t.symbol + " · Full-screen sample chart",
        chart("candles", {
          height: 430,
          symbol: t.symbol,
          label: "Illustrative " + t.symbol + " candles, not executable price evidence",
        }),
        { className: "trader-full-chart" },
      );
      return true;
    case "trader-chart-values":
      ctx.modal(
        t.symbol + " · Complete sample chart values",
        chart("candles", {
          symbol: t.symbol,
          height: 220,
          label:
            "Illustrative " +
            t.symbol +
            " sample candles. Expand the values table for exact sample OHLC.",
        }),
      );
      return true;
    case "trader-indicators":
      ctx.modal(
        "Chart tools",
        `<div class="stack">${alert("Supported UI scope", "The source includes chart timeframe/history contracts. An executable indicator configuration contract was not established.", "info")}<p class="muted">This prototype shows chart controls and sample order levels. Indicator installation or strategy automation is not simulated.</p>${button("Back to chart", "close-modal", "primary")}</div>`,
      );
      return true;
    case "trader-modify": {
      const p = accountPositions(ctx).find((p) => p.id === el.dataset.position);
      if (!p) return true;
      t.activePosition = p.id;
      const saved = t.savedProtection?.[p.id];
      ctx.modal(
        "Modify protection · " + p.id,
        `<form data-action="trader-save-protection" class="stack">${kv([
          ["Position", p.symbol + " · " + p.side],
          ["Volume", p.volume + " lots"],
        ])}${field("Stop loss", "stopLoss", "text", saved?.sl || p.sl, 'inputmode="decimal"')}${field("Take profit", "takeProfit", "text", saved?.tp || p.tp, 'inputmode="decimal"')}${alert("Sample protection update", "This updates only local sample markers. Live modification needs authoritative acknowledgement and reconciliation.", "warning")}<button type="submit" class="btn btn-primary">Save sample protection</button></form>`,
      );
      return true;
    }
    case "trader-save-protection":
      d = formData(el);
      t.savedProtection ??= {};
      t.savedProtection[t.activePosition] = {
        sl: String(d.get("stopLoss")),
        tp: String(d.get("takeProfit")),
      };
      ctx.closeModal();
      ctx.rerender();
      ctx.toast("Local sample protection updated. No broker request was made.");
      return true;
    case "trader-partial": {
      const p = accountPositions(ctx).find((p) => p.id === el.dataset.position);
      if (!p) return true;
      t.activePosition = p.id;
      ctx.modal(
        "Partial close · " + p.id,
        `<form data-action="trader-confirm-close" class="stack">${kv([
          ["Position", p.symbol + " · " + p.side],
          ["Open sample volume", p.volume + " lots"],
        ])}${select(
          "Volume to close",
          "closeVolume",
          p.volume === "0.10"
            ? [
                ["0.02", "0.02 lots"],
                ["0.05", "0.05 lots"],
              ]
            : [
                ["0.10", "0.10 lots"],
                ["0.25", "0.25 lots"],
                ["0.40", "0.40 lots"],
              ],
          "0.05",
        )}${select(
          "Explicit demo close outcome",
          "closeOutcome",
          [
            ["ack", "Close acknowledged · not confirmed"],
            ["uncertain", "Uncertain response"],
            ["reject", "Close rejected"],
          ],
          "ack",
        )}${alert("Review partial close", "A partial-close request does not guarantee execution or realized P&L.", "warning")}<button type="submit" class="btn btn-primary">Confirm sample partial close</button></form>`,
      );
      return true;
    }
    case "trader-close-position":
      ctx.modal(
        "Close sample position",
        `<form data-action="trader-confirm-close" class="stack">${kv([
          ["Position", esc(el.dataset.position || "POS-42081")],
          ["Action", "Full position close"],
          ["Price", "Current executable-side price required"],
        ])}${select(
          "Explicit demo close outcome",
          "closeOutcome",
          [
            ["ack", "Close acknowledged · not confirmed"],
            ["uncertain", "Uncertain response"],
            ["reject", "Close rejected"],
          ],
          "ack",
        )}${alert("Confirm close request", "Execution may be pending, rejected or uncertain. No balance changes follow a click in this prototype.", "warning")}<button type="submit" class="btn btn-danger">Confirm sample close request</button></form>`,
      );
      return true;
    case "trader-confirm-close":
      t.unresolved = true;
      d = formData(el);
      const outcome = d.get("closeOutcome");
      t.execution =
        outcome === "uncertain"
          ? {
              title: "Position close outcome uncertain",
              body: "Preserve close request CLOSE-62014. No closed volume or realized result is assumed. Reconcile status before retrying.",
              tone: "warning",
            }
          : outcome === "reject"
            ? {
                title: "Close request rejected",
                body: "Sample close rejected. Position remains open in this preview.",
                tone: "negative",
              }
            : {
                title: "Position closing · acknowledgement only",
                body: "Sample close request CLOSE-62014 was acknowledged. Position remains visible until execution is confirmed.",
                tone: "info",
              };
      ctx.closeModal();
      ctx.rerender();
      return true;
    case "trader-cancel-order":
      if (t.pendingCancelled) {
        ctx.toast("Sample cancellation remains acknowledged; final order state is unconfirmed.");
        return true;
      }
      ctx.modal(
        "Cancel pending order",
        `<div class="stack">${kv([
          ["Order", "ORD-5881"],
          ["Symbol / type", "EURUSD · Buy limit"],
          ["Requested price", "1.07850"],
          ["Volume", "0.30 lots"],
        ])}${alert("Confirm cancellation request", "An acknowledgement does not guarantee the order was cancelled before execution.", "warning")}${button("Request sample cancellation", "trader-cancel-order-confirm", "danger")}</div>`,
      );
      return true;
    case "trader-cancel-order-confirm":
      t.pendingCancelled = true;
      t.unresolved = true;
      t.execution = {
        title: "Cancellation acknowledged · final outcome unconfirmed",
        body: "The order could execute before final cancellation. Reconcile sample order status before another mutation.",
        tone: "warning",
      };
      ctx.closeModal();
      ctx.rerender();
      ctx.toast("Sample cancellation acknowledged. Final status is not yet confirmed.");
      return true;
    case "trader-trade-detail": {
      const x = accountTrades(ctx).find((x) => x.id === el.dataset.id);
      if (!x) {
        ctx.toast("Trade not available for the selected account.");
        return true;
      }
      ctx.modal(
        "Trade details · " + x.id,
        `<div class="stack"><div class="row">${badge(x.side, x.side === "Buy" ? "info" : "warning")}<h3>${x.symbol}</h3>${sample}</div>${kv(
          [
            ["Position", "POS-" + x.id.slice(3)],
            ["Executed volume", x.lot + " lots"],
            ["Entry price", x.entry],
            ["Exit price", x.exit],
            ["Opened · UTC", x.opened],
            ["Closed · UTC", x.closed],
            ["Commission", x.commission],
            ["Swap", x.swap],
            ["Gross realized P&L", x.gross],
            [
              "Net realized P&L",
              `<strong class="${x.win ? "positive" : "negative"}">${x.net}</strong>`,
            ],
          ],
        )}<h3>Execution provenance</h3>${table(
          ["Execution", "Type", "Volume", "Price"],
          [
            ["OPEN-" + x.id, "Open", x.lot, x.entry],
            ["CLOSE-" + x.id, "Close", x.lot, x.exit],
          ],
        )}<p class="small muted">Illustrative immutable execution references. This is not a live trading record.</p></div>`,
        { className: "trader-drawer" },
      );
      return true;
    }
    case "trader-history-filter":
      d = formData(el);
      for (const key of ["historyFrom", "historyTo", "historySymbol", "historySide"])
        t[key] = String(d.get(key) || "");
      t.historyPage = 1;
      ctx.rerender();
      return true;
    case "trader-history-reset":
      t.historyFrom = "2026-10-01";
      t.historyTo = "2026-10-23";
      t.historySymbol = "ALL";
      t.historySide = "ALL";
      t.historyPage = 1;
      ctx.rerender();
      return true;
    case "trader-history-prev":
      t.historyPage = Math.max(1, t.historyPage - 1);
      ctx.rerender();
      return true;
    case "trader-history-next":
      t.historyPage++;
      ctx.rerender();
      return true;
    case "trader-analytics-charts":
      t.analyticsView = "charts";
      ctx.rerender();
      return true;
    case "trader-analytics-table":
      t.analyticsView = "table";
      ctx.rerender();
      return true;
    case "trader-analytics-drilldown":
      t.historySymbol = el.dataset.symbol;
      t.historyPage = 1;
      t.historyFrom = t.analyticsPeriod === "7" ? "2026-10-17" : "2026-10-01";
      t.historyTo = "2026-10-23";
      ctx.navigate("#/trader/history");
      return true;
    case "trader-funded-restrictions":
      ctx.modal(
        "Funded restrictions",
        `<div class="stack">${kv([
          ["Sample funded state", t.fundedStatus],
          [
            "Billing lock",
            t.fundedStatus === "Billing locked" ? "Active" : "No active sample lock",
          ],
          ["Payout lock", t.fundedStatus === "Payout locked" ? "Active" : "No active sample lock"],
          ["Permanent floor", "$49,000.00"],
          ["Inactivity deadline", "18 Nov 2026 · 16:42 UTC"],
          ["KYC", badge(state.kycStatus, "warning")],
        ])}${alert("Separate gates", "Billing, risk, inactivity, payout locks and account restrictions are distinct. Any failed required gate can prevent trading.", "info")}</div>`,
      );
      return true;
    case "trader-payout-review":
      d = formData(el);
      if (state.kycStatus !== "Approved") {
        ctx.toast("An approved KYC decision is required.");
        return true;
      }
      if (!d.get("payoutConfirm")) {
        ctx.toast("Acknowledge the destination and review process.");
        return true;
      }
      if (d.get("wallet") !== d.get("confirmWallet")) {
        ctx.toast("The sample wallet confirmation must match.");
        return true;
      }
      if (d.get("wallet") !== "DEMO_DESTINATION_NOT_A_WALLET") {
        ctx.toast(
          "Use DEMO_DESTINATION_NOT_A_WALLET. Real destinations are not accepted in this prototype.",
        );
        return true;
      }
      t.payoutAmount = String(d.get("payoutAmount"));
      ctx.modal(
        "Confirm sample payout request",
        `<div class="stack">${kv([
          ["Funded account", "PV-F5008"],
          [
            "Requested gross",
            { 1000: "$1,000.00", 1500: "$1,500.00", 2000: "$2,000.00" }[t.payoutAmount],
          ],
          ["Captured share", "50% · sample eligibility snapshot"],
          [
            "Estimated trader net",
            { 1000: "$500.00", 1500: "$750.00", 2000: "$1,000.00" }[t.payoutAmount],
          ],
          ["Asset / network", "USDT · TRON_TRC20"],
          ["Destination", "DEMO_DESTINATION_NOT_A_WALLET"],
          ["Password confirmation", "Fixed prototype value only"],
        ])}${alert("A request enters review", "This action creates a local sample request. It does not approve or initiate a transfer.", "warning")}${button("Submit sample request", "trader-payout-submit", "primary")}${button("Go back", "close-modal", "secondary")}</div>`,
      );
      return true;
    case "trader-payout-submit":
      if (
        state.kycStatus !== "Approved" ||
        !["Not requested", "Rejected", "Cancelled", "Paid"].includes(state.payoutStatus)
      ) {
        ctx.toast("Payout eligibility changed. Review the current request and KYC state first.");
        return true;
      }
      state.payoutRequest = {
        id: "PO-1098",
        fundedAccountId: "PV-F5008",
        gross: { 1000: "$1,000.00", 1500: "$1,500.00", 2000: "$2,000.00" }[t.payoutAmount],
        net: { 1000: "$500.00", 1500: "$750.00", 2000: "$1,000.00" }[t.payoutAmount],
        share: "50%",
        asset: "USDT",
        network: "TRON_TRC20",
        destination: "DEMO_DESTINATION_NOT_A_WALLET",
      };
      state.payoutStatus = "Requested";
      ctx.closeModal();
      ctx.rerender();
      ctx.toast("Sample payout request entered review. No transfer occurred.");
      return true;
    case "trader-payout-detail":
      ctx.modal(
        "Payout request PO-1098",
        `<div class="stack">${kv([
          ["Request", "PO-1098 · SAMPLE DATA"],
          ["Current state", badge(state.payoutStatus, "info")],
          ["Destination", "USDT · TRON_TRC20 · DEMO…WALLET"],
          ["Decision", "An authorized reviewer makes the decision"],
          [
            "Payment evidence",
            state.payoutStatus === "Paid"
              ? "DEMO-TRANSFER-7719 · nonchain reference"
              : "No confirmed payment reference",
          ],
        ])}${state.payoutStatus === "Requested" ? button("Cancel sample request", "trader-payout-cancel", "danger") : ""}${alert("Status semantics", "Approved is a decision. Paid requires confirmed transfer evidence. An uncertain response requires reconciliation.", "info")}</div>`,
      );
      return true;
    case "trader-payout-cancel":
      state.payoutStatus = "Cancelled";
      ctx.closeModal();
      ctx.rerender();
      ctx.toast("Sample payout request cancelled.");
      return true;
    case "trader-kyc-next":
      d = formData(el);
      t.kycDraft ??= {};
      for (const [key, value] of d.entries()) t.kycDraft[key] = String(value);
      if (
        t.kycStep === 3 &&
        ["governmentId", "selfie", "proofOfAddress"].some((k) => t.kycDraft[k] !== "ready")
      ) {
        ctx.toast("Choose valid sample evidence for all three document slots.");
        return true;
      }
      t.kycStep = Math.min(4, t.kycStep + 1);
      state.kycStatus = "Draft / incomplete";
      ctx.rerender();
      return true;
    case "trader-kyc-back":
      t.kycStep = Math.max(1, t.kycStep - 1);
      ctx.rerender();
      return true;
    case "trader-kyc-submit":
      d = formData(el);
      if (!d.get("kycConsent")) {
        ctx.toast("Review and acknowledge the fictional submission first.");
        return true;
      }
      state.kycStatus = "Submitted";
      t.kycStep = 5;
      ctx.rerender();
      ctx.toast("Sample KYC case submitted. An authorized review is still required.");
      return true;
    case "trader-kyc-restart":
      t.kycStep = 1;
      ctx.rerender();
      return true;
    case "trader-competition-join":
      if (t.competitionJoined) {
        ctx.navigate("#/trader/terminal");
        return true;
      }
      ctx.modal(
        "Join October Trading Cup",
        `<div class="stack">${kv([
          ["Entry", "Free · sample configured event"],
          ["Starting balance", "$50,000.00 simulated"],
          ["Trading dates", "26–30 Oct 2026 · UTC"],
          ["Rule snapshot", "V1 · event-specific rules"],
        ])}${alert("Confirm participation", "Joining creates a local sample participation only. No real competition entry or account is created.", "info")}${button("Confirm sample participation", "trader-competition-confirm", "primary")}</div>`,
      );
      return true;
    case "trader-competition-confirm":
      t.competitionJoined = true;
      ctx.closeModal();
      ctx.rerender();
      ctx.toast("Sample participation recorded. Trading starts at the configured UTC time.");
      return true;
    case "trader-prize":
      if (state.kycStatus !== "Approved") {
        ctx.modal(
          "Identity approval required",
          `<div class="stack">${alert("KYC gate", "Your sample KYC status is " + state.kycStatus + ". An approved case is required before reward destination submission.", "warning")}${link("Complete identity verification", "#/trader/kyc", "primary")}</div>`,
        );
        return true;
      }
      ctx.modal(
        "Sample competition reward destination",
        `<form data-action="trader-prize-submit" class="stack">${alert("Finalized eligibility required", "This illustrative form represents an eligible configured cash reward. No unsupported reward type or immediate transfer is implied.", "info")}${select("Asset", "asset", [["USDT", "USDT"]], "USDT")}${select("Network", "network", [["TRON_TRC20", "TRON_TRC20"]], "TRON_TRC20")}${field("Sample wallet", "wallet", "text", "DEMO_DESTINATION_NOT_A_WALLET", "required")}${field("Confirm sample wallet", "confirmWallet", "text", "DEMO_DESTINATION_NOT_A_WALLET", "required")}<button type="submit" class="btn btn-primary">Request sample reward review</button></form>`,
      );
      return true;
    case "trader-prize-submit":
      d = formData(el);
      if (
        d.get("wallet") !== "DEMO_DESTINATION_NOT_A_WALLET" ||
        d.get("wallet") !== d.get("confirmWallet")
      ) {
        ctx.toast("Use matching nonpayable sample destinations.");
        return true;
      }
      ctx.closeModal();
      ctx.toast("Sample reward request recorded for review. No transfer occurred.");
      return true;
    case "trader-copy-affiliate":
      try {
        await navigator.clipboard.writeText("MAYAC");
        ctx.toast("Copied sample referral code MAYAC.");
      } catch {
        ctx.toast("Sample referral code: MAYAC");
      }
      return true;
    case "trader-affiliate-page":
      t.affiliatePage = t.affiliatePage === 1 ? 2 : 1;
      ctx.rerender();
      return true;
    case "trader-help":
      ctx.modal(
        el.dataset.topic,
        `<div class="stack">${alert("Source-grounded help", el.dataset.topic === "Billing & payments" ? "Purchases and renewals use Saturday–Sunday UTC. Payment detection, settlement and account activation are separate states." : el.dataset.topic === "Trading & risk" ? "A request acknowledgement is not a confirmed fill. Risk, quote readiness, market session and billing gates still apply." : "KYC submission enters a review process. Approved identity does not itself authorize a payout.", "info")}${link("Create a ticket", "#/trader/new-ticket", "primary")}${link("View your conversations", "#/trader/support", "secondary")}</div>`,
      );
      return true;
    case "trader-ticket-create":
      d = formData(el);
      const id = "TK-" + (2049 + state.tickets.length);
      state.tickets.unshift({
        id,
        traderId: "PV-1042",
        customer: "Maya Chen",
        subject: String(d.get("subject")),
        category: String(d.get("category")),
        status: "Open",
        priority: "Normal",
        assigned: "Unassigned",
        updated: "23 Oct 2026, 10:32 UTC",
        messages: [
          {
            author: "trader",
            text:
              String(d.get("description")) +
              (d.get("reference") ? "\n\nRelated reference: " + String(d.get("reference")) : ""),
            time: "10:32 UTC",
            internal: false,
          },
        ],
      });
      ctx.navigate("#/trader/ticket/" + id);
      ctx.toast("Sample ticket created. It is visible in the Support workspace.");
      return true;
    case "trader-ticket-reply": {
      const x = state.tickets.find((x) => x.id === ctx.detail);
      if (!x || (x.traderId && x.traderId !== "PV-1042")) {
        ctx.toast("Conversation not available.");
        return true;
      }
      d = formData(el);
      x.messages.push({
        author: "trader",
        text: String(d.get("reply")),
        time: "10:34 UTC",
        internal: false,
      });
      x.status = "Open";
      x.updated = "23 Oct 2026, 10:34 UTC";
      ctx.rerender();
      ctx.toast("Sample reply added to the shared conversation.");
      return true;
    }
    case "trader-ticket-reopen": {
      const x = state.tickets.find((x) => x.id === el.dataset.id);
      if (x && (!x.traderId || x.traderId === "PV-1042")) {
        x.status = "Open";
        x.updated = "23 Oct 2026, 10:35 UTC";
        ctx.rerender();
        ctx.toast("Sample conversation reopened.");
      }
      return true;
    }
    case "trader-profile-save":
      d = formData(el);
      t.profile = {
        firstName: String(d.get("firstName")).trim(),
        lastName: String(d.get("lastName")).trim(),
        countryCode: String(d.get("countryCode")).toUpperCase(),
        marketingConsent: !!d.get("marketingConsent"),
      };
      t.profileVersion = (t.profileVersion || 1) + 1;
      ctx.rerender();
      ctx.toast("Profile saved in the local prototype.");
      return true;
    case "trader-revoke-session":
      ctx.modal(
        "Revoke this sample session?",
        `<div class="stack"><p>The selected other device would lose access. This is a local demonstration.</p>${button("Revoke session", "trader-revoke-confirm", "danger", data("session", el.dataset.session))}${button("Keep session", "close-modal", "secondary")}</div>`,
      );
      return true;
    case "trader-revoke-confirm":
      t.sessions = t.sessions.filter((x) => x !== el.dataset.session);
      ctx.closeModal();
      ctx.rerender();
      ctx.toast("Sample session revoked.");
      return true;
    case "trader-signout-all":
      ctx.modal(
        "Sign out everywhere?",
        `<div class="stack"><p>This revokes all sample sessions, including the current one, and opens the session-ended screen.</p>${button("Confirm sign out everywhere", "trader-signout-confirm", "danger")}${button("Stay signed in", "close-modal", "secondary")}</div>`,
      );
      return true;
    case "trader-signout-confirm":
      t.sessions = [];
      ctx.navigate("#/trader/session-expired");
      return true;
    case "trader-show-password":
      t.showPassword = !t.showPassword;
      ctx.rerender();
      return true;
    case "trader-auth-login":
      t.sessions = ["current"];
      ctx.navigate("#/trader/overview");
      ctx.toast("Entered the sample workspace. No credentials were verified.");
      return true;
    case "trader-auth-register":
      d = formData(el);
      if (!["acceptTerms", "acceptPrivacy", "acceptRiskDisclosure"].every((k) => d.get(k))) {
        ctx.toast("Accept the terms, privacy notice and risk disclosure to explore registration.");
        return true;
      }
      t.profile = {
        firstName: String(d.get("firstName")),
        lastName: String(d.get("lastName")),
        countryCode: String(d.get("country")).toUpperCase(),
        marketingConsent: !!d.get("acceptMarketing"),
      };
      ctx.navigate("#/trader/verify-email");
      return true;
    case "trader-verify-email":
      t.emailVerified = true;
      ctx.rerender();
      ctx.toast("Explicit demo verification complete. No token or email service was used.");
      return true;
    case "trader-auth-resend":
      ctx.toast("Sample resend acknowledged. No email was sent.");
      return true;
    case "trader-auth-forgot":
      t.resetRequested = true;
      ctx.rerender();
      return true;
    case "trader-auth-reset":
      ctx.navigate("#/trader/login");
      ctx.toast("Sample reset flow completed. No password was changed.");
      return true;
    case "trader-reconcile":
      ctx.modal(
        "Reconcile unresolved sample request",
        `<form data-action="trader-reconcile-submit" class="stack">${alert("Preserve request identity", "REQ-62014 / CLOSE-62014 is unresolved. The observation below is an explicit demonstration, not a server lookup.", "warning")}${select(
          "Explicit sample status observation",
          "observation",
          [
            ["unknown", "Still unknown · keep mutations blocked"],
            ["confirmed", "Final execution / cancellation confirmed"],
            ["rejected", "Final request rejection confirmed"],
          ],
          "unknown",
        )}<button type="submit" class="btn btn-primary">Apply sample observation</button></form>`,
      );
      return true;
    case "trader-reconcile-submit":
      d = formData(el);
      if (d.get("observation") === "unknown") {
        ctx.closeModal();
        ctx.toast("Outcome remains unknown. Terminal mutations remain blocked.");
        return true;
      }
      t.unresolved = false;
      t.execution = {
        title:
          d.get("observation") === "confirmed"
            ? "Final sample outcome confirmed"
            : "Final sample rejection confirmed",
        body: "Explicit demonstration observation resolved the pending request. No live execution, balance or position mutation occurred.",
        tone: d.get("observation") === "confirmed" ? "positive" : "negative",
      };
      ctx.closeModal();
      ctx.rerender();
      return true;
    case "trader-refresh":
      ctx.toast("Sample records refreshed. No live source was queried.");
      return true;
    default:
      return false;
  }
}
function fundedOverview(ctx) {
  const a = account(ctx),
    t = get(ctx);
  return (
    pageHead(
      `Good morning, ${t.profile.firstName}.`,
      "A clear perspective on your funded account.",
      link("Open terminal ↗", "#/trader/terminal", "primary"),
    ) +
    selector(ctx) +
    scenario("Dashboard state", "dashboard", dashboardStates, t.dashboard) +
    `<section class="trader-welcome"><div><div class="row">${badge("Funded account active", "positive")}<span class="small muted">UNIVERSAL FUNDED · SAMPLE DATA</span></div><h2>A new chapter. The same discipline.</h2><p>Your funded account uses a permanent 2% static floor. Keep billing valid, monitor inactivity and review payout eligibility.</p></div>${link("View funded workspace →", "#/trader/funded", "primary")}</section><div class="stats-row">${metric("Current balance", money(a.balance), "Original funded principal " + money(a.size))}${metric("Current equity", money(a.equity), "Current sample account snapshot")}${metric("Floating P&L", money(a.floating || a.pnl), "No open sample positions")}${metric("Net realized P&L", money(a.realized), "Settled balance gain", "positive")}</div><div class="trader-overview-main">${panel("Funded account performance", `<div class="trader-chart-heading"><div><span class="muted small">Full-account equity · USD</span><h3 class="mono">${money(a.equity)} <span class="positive small">${esc(a.profit)}</span></h3></div>${badge("FUNDED", "brand")}</div>${chart("equity", { height: 245, accountId: a.id, label: "Illustrative full-account funded equity · " + a.id })}`)}${panel(
      "Your funded obligations",
      kv([
        ["Permanent static floor", money(a.riskFloor || "49000.00")],
        ["Available risk buffer", money(a.riskBuffer)],
        ["Daily drawdown", "None"],
        ["Trailing drawdown", "None"],
        ["Profit target", "None"],
        ["Inactivity deadline", "18 Nov 2026 · 16:42 UTC"],
        ["KYC", badge(ctx.state.kycStatus, "info")],
      ]) + link("View payout eligibility →", "#/trader/payouts", "ghost"),
    )}</div><div class="grid-3">${panel("Billing entitlement", `<h3>Weekly subscription</h3><p class="small muted">Active in this sample. Trading readiness remains independent.</p>${link("Manage subscription", "#/trader/subscriptions", "secondary")}`)}${panel("Next payout eligibility", `<h3>24 Oct 2026 · UTC</h3><p class="small muted">KYC, billing, current profit, request state and server eligibility are checked separately.</p>${link("Review payouts", "#/trader/payouts", "secondary")}`)}${panel("Stay active", `<h3>30-day inactivity rule</h3><p class="small muted">The clock is based on a fully closed trade, not login activity or an open position.</p>${link("View trade history", "#/trader/history", "secondary")}`)}</div><div class="trader-section-heading"><h2>Your accounts</h2><span class="muted small">Choose an account to update the workspace</span></div><div class="grid-3">${ctx.state.accounts.map((ac) => `<button class="trader-account-tile ${ac.id === a.id ? "selected" : ""}" data-action="trader-account" data-id="${esc(ac.id)}"><span class="mono small muted">${esc(ac.id)}</span><h3>${esc(ac.label)}</h3><strong class="mono">${money(ac.equity)}</strong><div class="small muted">Equity · ${esc(ac.stage)}</div></button>`).join("")}</div>`
  );
}
