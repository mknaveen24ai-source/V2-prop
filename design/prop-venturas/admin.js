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
  { id: "overview", title: "Operations overview", group: "Workspace", icon: "grid" },
  { id: "traders", title: "Trader directory", group: "Workspace", icon: "users" },
  { id: "accounts", title: "Trading accounts", group: "Workspace", icon: "wallet" },
  { id: "reviews", title: "Challenge reviews", group: "Reviews & compliance", icon: "check" },
  { id: "kyc", title: "KYC cases", group: "Reviews & compliance", icon: "shield" },
  { id: "funded", title: "Funded operations", group: "Reviews & compliance", icon: "challenge" },
  { id: "payments", title: "Payment ledger", group: "Finance & commerce", icon: "credit" },
  { id: "payouts", title: "Payout management", group: "Finance & commerce", icon: "external" },
  { id: "billing", title: "Weekly & Friday ops", group: "Finance & commerce", icon: "calendar" },
  { id: "inventory", title: "Inventory & sale windows", group: "Finance & commerce", icon: "grid" },
  { id: "coupons", title: "Coupon campaigns", group: "Finance & commerce", icon: "ticket" },
  { id: "bundles", title: "Bundle orders", group: "Finance & commerce", icon: "file" },
  { id: "analytics", title: "Business analytics", group: "Intelligence", icon: "chart" },
  { id: "tiers", title: "Weekly tier analytics", group: "Intelligence", icon: "filter" },
  { id: "health", title: "System health", group: "Intelligence", icon: "activity" },
  { id: "news", title: "News calendar", group: "Platform", icon: "globe" },
  { id: "competitions", title: "Competitions", group: "Platform", icon: "challenge" },
  { id: "admins", title: "Admin identities", group: "Governance", icon: "users" },
  { id: "governance", title: "Access & approvals", group: "Governance", icon: "shield" },
  { id: "audit", title: "Audit trail", group: "Governance", icon: "file" },
  { id: "break-glass", title: "Break-glass operations", group: "Governance", icon: "warning" },
  { id: "balance", title: "Balance adjustment", group: "Governance", icon: "settings" },
  { id: "security", title: "Security & sessions", group: "Governance", icon: "lock" },
  ...Object.entries({
    trader: "Trader profile",
    account: "Account detail",
    payment: "Payment investigation",
    review: "Challenge review",
    "kyc-case": "KYC review",
    bundle: "Bundle detail",
    metric: "Metric evidence",
    competition: "Competition operations",
    login: "Admin sign in",
    invitation: "Accept invitation",
  }).map(([id, title]) => ({ id, title, group: "Detail", icon: "file", hidden: true })),
];

const money = (v) => `<span class="mono">${esc(v)}</span>`;
const go = (label, page, id = "") => link(label, `#/admin/${page}${id ? "/" + id : ""}`, "ghost");
const time = "23 Oct 2026, 10:24 UTC";
const sample = '<span class="admin-sample">SAMPLE DATA · LOCAL PROTOTYPE</span>';
const salesSeries = [
  { label: "19 Oct", value: 1904, text: "$1,904.00" },
  { label: "20 Oct", value: 2342, text: "$2,342.00" },
  { label: "21 Oct", value: 2890, text: "$2,890.00" },
  { label: "22 Oct", value: 3240, text: "$3,240.00" },
  { label: "23 Oct", value: 2470, text: "$2,470.00" },
];
const salesChart = {
  data: salesSeries,
  bounds: [0, 4500],
  axisLabels: ["$4,500", "$3,000", "$1,500", "$0"],
  dates: ["19 Oct", "20 Oct", "22 Oct", "23 Oct"],
};
const names = [
  ["PV-1042", "Maya Chen", "maya.chen@example.test", "United Kingdom"],
  ["PV-1058", "Elliot Park", "elliot.park@example.test", "Singapore"],
  ["PV-1093", "Daniel Silva", "daniel.silva@example.test", "Portugal"],
  ["PV-1107", "Noor Haddad", "noor.haddad@example.test", "UAE"],
  ["PV-1126", "Luca Rossi", "luca.rossi@example.test", "Italy"],
  ["PV-1140", "Sofia Eriksen", "sofia.eriksen@example.test", "Denmark"],
];

function state(ctx) {
  if (!ctx.state.admin) ctx.state.admin = {};
  const s = ctx.state.admin;
  s.filters ||= {};
  s.accountTab ||= "Overview";
  s.audit ||= [];
  s.notes ||= [];
  s.balanceAccount ||= "PV-25018";
  s.balanceTarget ||= "26500.00";
  s.outcome ||= "";
  s.newsStatus ||= "Draft";
  s.newsVersion ||= 3;
  s.competitionStatus ||= "REGISTRATION_OPEN";
  s.payoutStage ||= "NOT_REQUESTED";
  s.role ||= "SUPER_ADMIN · sample";
  return s;
}
function head(title, description, actions = "") {
  return pageHead(title, description, actions) + sample;
}
function textarea(label, name, value = "", attrs = "") {
  return `<label class="field"><span>${label}</span><textarea name="${name}" rows="3" ${attrs}>${esc(value)}</textarea></label>`;
}
function check(label, name, attrs = "") {
  return `<label class="checkbox"><input type="checkbox" name="${name}" ${attrs}><span>${label}</span></label>`;
}
function timeline(items) {
  return `<ol class="admin-timeline">${items.map(([at, title, body]) => `<li><time class="mono muted small">${esc(at)}</time><div><strong>${esc(title)}</strong><p class="small muted">${esc(body)}</p></div></li>`).join("")}</ol>`;
}
function facts(title, rows, actions = "") {
  return panel(title, kv(rows), actions);
}
function signal(label, value, tone = "neutral", description = "") {
  return `<div class="admin-signal"><span>${esc(label)}</span>${badge(value, tone)}${description ? `<small class="muted">${esc(description)}</small>` : ""}</div>`;
}
function status(v) {
  const x = String(v).trim().toLowerCase().replaceAll("_", " "),
    affirmative = new Set([
      "approved",
      "active",
      "confirmed",
      "paid",
      "complete",
      "completed",
      "verified",
      "recorded",
      "flat snapshot",
    ]);
  let tone = "neutral";
  if (/uncertain|unconfirmed|unknown|unavailable|unverified|not observed|missing/.test(x))
    tone = "warning";
  else if (/^(not |no |inactive)/.test(x)) tone = "neutral";
  else if (/^(rejected|reject|failed|expired|breached|halted)/.test(x)) tone = "negative";
  else if (affirmative.has(x)) tone = "positive";
  else if (
    /pending|review|locked|held|requested|processing|resubmission|reconciliation issue/.test(x)
  )
    tone = "warning";
  else if (/published|allocated|sample active|active sample/.test(x)) tone = "info";
  return badge(v, tone);
}
function formButton(label = "Review operation") {
  return `<button class="btn btn-primary" type="submit">${label}</button>`;
}
function notice(s) {
  return (
    (s.notice ? alert(s.notice.title, s.notice.body, s.notice.tone) : "") +
    (s.pendingOperation || s.unresolvedOperation
      ? `<div class="admin-action-band"><span class="small warning">${s.unresolvedOperation ? "An uncertain operation requires an evidence observation." : "A sample operation is still pending."} New mutations are blocked.</span>${button("Inspect outstanding operation", "admin-resume-operation", "secondary")}</div>`
      : "")
  );
}

function readOnlyDetail(title, description, rows, sections, back) {
  return (
    head(title, description, back) +
    alert(
      "Read-only sample record",
      "This record has its own summary. Detailed evidence and mutations are unavailable in this fixture; no primary-trader data or authority is reused.",
      "info",
    ) +
    facts("Record summary", rows) +
    sections
      .map(([label, body]) => panel(label, empty("Evidence unavailable in this fixture", body)))
      .join("")
  );
}

function directory(ctx, key, headers, records, title = "Records", extra = "") {
  const s = state(ctx),
    f = s.filters[key] || { q: "", status: "All", page: 1, sort: "asc" };
  const statuses = [...new Set(records.map((r) => r.status).filter(Boolean))];
  let filtered = records.filter(
    (r) =>
      (f.status === "All" || r.status === f.status) &&
      (!f.q || r.search.toLowerCase().includes(f.q.toLowerCase())),
  );
  if (f.sort === "desc") filtered = [...filtered].reverse();
  const pages = Math.max(1, Math.ceil(filtered.length / 4)),
    p = Math.min(f.page || 1, pages),
    rows = filtered.slice((p - 1) * 4, p * 4);
  const tools = `<form class="table-tools admin-filter" data-action="admin-filter" data-key="${key}">${field("Search records", "q", "search", f.q, 'placeholder="ID, name or reference…"')}${select("Status", "status", ["All", ...statuses], f.status)}${select(
    "Order",
    "sort",
    [
      ["asc", "Oldest / A–Z"],
      ["desc", "Newest / Z–A"],
    ],
    f.sort,
  )}<button type="submit" class="btn btn-secondary">Apply filters</button></form>`;
  const content = rows.length
    ? table(
        headers,
        rows.map((r) => r.cells),
        { caption: `${title} — all records are sample data` },
      )
    : empty(
        "No matching records",
        "Change the search or status filter to see sample records.",
        button("Reset filters", "admin-reset", "secondary", `data-key="${key}"`),
      );
  return panel(
    title,
    tools +
      content +
      `<div class="admin-pagination"><span class="small muted">${filtered.length ? `${(p - 1) * 4 + 1}–${Math.min(p * 4, filtered.length)}` : "0"} of ${filtered.length} sample records</span><div class="row">${button("Previous", "admin-page", "ghost", `data-key="${key}" data-page="${p - 1}" ${p === 1 ? "disabled" : ""}`)}<span class="small">${p} / ${pages}</span>${button("Next", "admin-page", "ghost", `data-key="${key}" data-page="${p + 1}" ${p >= pages ? "disabled" : ""}`)}</div></div>` +
      extra,
  );
}
function record(cells, search, st = "") {
  return { cells, search, status: st };
}
function op(label, key, variant = "secondary", attrs = "") {
  return button(label, "admin-operation", variant, `data-op="${key}" ${attrs}`);
}

function overview(ctx) {
  const s = state(ctx);
  const matches = (text, date) =>
    !(
      (s.overviewSearch && !text.toLowerCase().includes(s.overviewSearch.toLowerCase())) ||
      (s.overviewFrom && date < s.overviewFrom) ||
      (s.overviewTo && date > s.overviewTo)
    );
  const recentTraders = names
    .slice(0, 3)
    .filter((r) => matches(r.join(" "), "2026-10-23"))
    .map(([id, n, email, c]) => [go(n, "trader", id), money(id), c, "23 Oct 2026"]);
  const recentPayments = [
    ["PAY-7832", "Maya Chen", "$19.00", ctx.state.paymentStatus],
    ["PAY-7814", "Elliot Park", "$29.00", "Manual review"],
    ["PAY-7799", "Daniel Silva", "$49.00", "Confirmed"],
  ]
    .filter((r) => matches(r.join(" "), "2026-10-23"))
    .map((r) => [go(r[0], "payment", r[0]), r[1], money(r[2]), status(r[3])]);
  return (
    head(
      "A clear view of operations.",
      "Friday, 23 October 2026 · Evidence first. Every decision leaves a trace.",
      go("Review system evidence", "health"),
    ) +
    `<div class="admin-overview-strip"><div><span class="admin-eyebrow">OPERATIONS DESK</span><h2>12 items need a considered decision</h2><p class="muted">Review qualification, identity and settlement in their own queues.</p></div><div class="admin-clock"><span class="mono">10:24 <small>UTC</small></span><span class="small muted">Sample observation time</span></div></div>` +
    `<div class="stats-row">${metric("Settled challenge sales", "$12,846.00", "Confirmed purchases · sample week")}${metric("Challenge review queue", "07", "Target evidence is not approval", "warning")}${metric("KYC cases", "03", "2 submitted · 1 under review")}${metric("Payout requests", "02", "$2,450.00 gross requested")}</div>` +
    `<div class="admin-main-grid"><div class="stack">${panel(
      "Your decision queues",
      `<div class="admin-queue-grid">${[
        ["Challenge qualification", "07", "Profit, consistency and flatness evidence", "reviews"],
        ["Identity verification", "03", "Protected documents and versioned decisions", "kyc"],
        ["Payment investigations", "02", "Provider observation ≠ settlement", "payments"],
        ["Funded activation", "01", "KYC and capacity prerequisites", "funded"],
      ]
        .map(
          ([t, n, d, p]) =>
            `<a class="admin-queue" href="#/admin/${p}"><span class="admin-queue-number mono">${n}</span><span><strong>${t}</strong><small>${d}</small></span><span aria-hidden="true">↗</span></a>`,
        )
        .join("")}</div>`,
    )}
 ${panel("Settled sales · current week", chart("bars", { ...salesChart, label: "Settled sales · sample 19–23 Oct · exact total $12,846.00", height: 210 }) + `<div class="row-between small muted"><span>Current week · observed through 23 Oct UTC</span>${go("Open metric evidence", "metric", "settled-sales")}</div>`)}
 ${panel("Friday operations", alert("Unresolved close evidence", "1 sample position requires investigation. Worker observation is unavailable; do not infer that the queue has drained.", "warning") + table(["Account", "Instrument", "Close state", "Next step"], [[go("PV-25018", "account", "PV-25018"), "EURUSD", status("Outcome uncertain"), go("Inspect Friday queue", "billing")]]))}</div>
 <aside class="stack">${panel("Operational evidence", signal("Engine readiness", "Unknown", "warning", "No live observation in this prototype") + signal("Payment provider", "Not observed", "neutral", "No provider request made") + signal("Reconciliation queue", "2 sample items", "info") + go("Inspect dependencies", "health"))}
 ${panel(
   "Recent decisions",
   timeline([
     ["10:18 UTC", "Qualification review held", "Missing settlement snapshot · Elliot Park"],
     ["10:04 UTC", "KYC review started", "Submission 2 · Maya Chen"],
     ["09:52 UTC", "Payment evidence refreshed", "No settlement conclusion recorded"],
   ]),
   go("View audit trail", "audit"),
 )}
 ${panel(
   "Desk access",
   kv([
     ["Signed in as", "Alex Morgan"],
     ["Role", badge(s.role, "info")],
     ["Financial mutation", "Fresh authorization required"],
     ["Environment", badge("Prototype only", "neutral")],
   ]),
   go("Review permissions", "security"),
 )}</aside></div>` +
    panel(
      "Platform census · sample snapshot",
      `<div class="grid-4">${metric("Total traders", "1,284", "Registered identities")}${metric("Active trading accounts", "512", "Lifecycle snapshot")}${metric("Active evaluations", "426", "Separate from review cases")}${metric("Funded accounts", "84", "Separate activation authority")}</div><p class="small muted" style="margin-top:18px">Settled incoming sales above represent gross cash revenue; no platform profit is inferred. Queue and census fixtures are illustrative aggregates.</p>`,
    ) +
    `<form class="table-tools" data-action="admin-overview-filter">${field("Search recent records", "q", "search", s.overviewSearch || "", 'placeholder="Trader, payment or ID…"')}${field("Recent records from UTC", "from", "date", s.overviewFrom || "2026-10-19")}${field("Through UTC", "to", "date", s.overviewTo || "2026-10-23")}${formButton("Filter recent records")}</form>` +
    `<div class="grid-2">${panel("Recent traders", recentTraders.length ? table(["Trader", "ID", "Country", "Registered UTC"], recentTraders) : empty("No recent traders match", "Adjust the recent-record search or UTC dates."), go("Trader directory", "traders"))}${panel("Recent payments", recentPayments.length ? table(["Payment", "Trader", "Expected USD", "State"], recentPayments) : empty("No recent payments match", "Adjust the recent-record search or UTC dates."), go("Payment ledger", "payments"))}</div>`
  );
}

function traders(ctx) {
  const s = state(ctx),
    records = names
      .map(([id, n, email, c], i) => ({
        id,
        n,
        email,
        c,
        i,
        verified: i === 3 ? "Unverified" : "Verified",
      }))
      .filter(
        (r) =>
          (!s.traderCountry || s.traderCountry === "All countries" || r.c === s.traderCountry) &&
          (!s.traderVerification ||
            s.traderVerification === "All verification states" ||
            r.verified === s.traderVerification),
      );
  return (
    head(
      "Trader directory",
      "Identity, lifecycle and commercial context without losing the individual record.",
    ) +
    `<form class="table-tools" data-action="admin-trader-filter">${select("Country", "country", ["All countries", ...names.map((r) => r[3])], s.traderCountry || "All countries")}${select("Email verification", "verification", ["All verification states", "Verified", "Unverified"], s.traderVerification || "All verification states")}${formButton("Apply identity filters")}</form>` +
    directory(
      ctx,
      "traders",
      [
        "Trader / display ID",
        "Email",
        "Country",
        "Email verification",
        "Account status",
        "Registered UTC",
        "Accounts",
        "",
      ],
      records.map(({ id, n, email, c, i, verified }) =>
        record(
          [
            `<strong>${n}</strong><small class="muted mono">${id}</small>`,
            email,
            c,
            status(verified),
            status(i === 3 ? "Restricted" : "Active"),
            [
              "12 Sep 2026",
              "14 Sep 2026",
              "18 Sep 2026",
              "22 Sep 2026",
              "1 Oct 2026",
              "3 Oct 2026",
            ][i],
            go(
              String([2, 1, 3, 1, 2, 1][i]) + " accounts",
              "account",
              ["PV-25018", "PV-25029", "PV-50112", "PV-10081", "PV-25018", "PV-25018"][i],
            ),
            go("Open profile", "trader", id),
          ],
          `${id} ${n} ${email} ${c}`,
          i === 3 ? "Restricted" : "Active",
        ),
      ),
      "Trader register",
    )
  );
}
function trader(ctx) {
  const row = ctx.detail ? names.find((n) => n[0] === ctx.detail) : names[0],
    s = state(ctx);
  if (!row)
    return readOnlyDetail(
      ctx.detail || "Unknown trader",
      "Trader record unavailable.",
      [["Record", esc(ctx.detail || "Unavailable")]],
      [["Trader history", "Open an existing sample directory record. No identity is inferred."]],
      go("Trader directory", "traders"),
    );
  if (row[0] !== "PV-1042")
    return readOnlyDetail(
      row[1],
      `${row[0]} · ${row[2]} · ${row[3]}`,
      [
        ["Identity", esc(row[1])],
        ["Email", esc(row[2])],
        ["Country", esc(row[3])],
        ["Contact verification", "Verified · synthetic fixture"],
        ["Profile scope", "Read-only secondary record"],
      ],
      [
        [
          "Linked evaluations & accounts",
          "Open this trader’s own register records; no detailed identity journey is provided in this fixture.",
        ],
        ["Orders & payments", "No detailed secondary financial history is supplied."],
        [
          "KYC, funded accounts & payouts",
          "Review the relevant own-record queue summary; actions remain unavailable here.",
        ],
        [
          "Risk, sessions & audit",
          "No secondary security or historical-risk evidence is supplied.",
        ],
      ],
      go("Trader directory", "traders"),
    );
  return (
    head(row[1], `${row[0]} · ${row[2]} · ${row[3]}`, go("All traders", "traders")) +
    `<div class="admin-profile-head"><div class="avatar">${row[1]
      .split(" ")
      .map((v) => v[0])
      .join(
        "",
      )}</div><div><strong>Trader profile</strong><p class="muted small">Joined 12 Sep 2026 · Contact verified · SAMPLE IDENTITY</p></div>${status("Active")}${status(ctx.state.kycStatus)}</div>` +
    `<div class="grid-3">${facts(
      "Identity & security",
      [
        ["Email", esc(row[2])],
        ["Contact verification", badge("Verified", "positive")],
        ["Sessions", "2 sample sessions"],
        ["Security restrictions", "None in sample snapshot"],
      ],
      go("Security context", "security"),
    )}${facts("Evaluation journey", [
      ["Attempt", go("EV-8061", "review", "EV-8061")],
      ["Account", go("PV-25018", "account", "PV-25018")],
      ["Qualification", status(ctx.state.reviewStatus)],
      ["Purchased rules", "One-Step weekly · v3"],
    ])}${facts("Funded & payouts", [
      ["Funded account", go("PV-F5008", "funded")],
      ["KYC case", go("KYC-481", "kyc-case", "KYC-481")],
      ["Payout", status(ctx.state.payoutStatus)],
      ["Payout request", go("PO-1098", "payouts")],
    ])}</div>` +
    panel(
      "Linked trading accounts",
      table(
        ["Account", "Purpose", "Lifecycle", "Balance / equity", "Positions", ""],
        [
          [
            go("PV-25018", "account", "PV-25018"),
            "Evaluation",
            status("Active"),
            money("$26,420.00 / $26,512.50"),
            "1",
            go("Inspect", "account", "PV-25018"),
          ],
          [
            go("PV-F5008", "account", "PV-F5008"),
            "Universal funded",
            status("Billing locked"),
            money("$52,400.00 / $52,400.00"),
            "0",
            go("Inspect", "account", "PV-F5008"),
          ],
        ],
      ),
    ) +
    `<div class="grid-2">${panel(
      "Orders & payments",
      table(
        ["Order", "Payment", "Settlement", ""],
        [
          [
            go("BO-2041", "bundle", "BO-2041"),
            go("PAY-7832", "payment", "PAY-7832"),
            status(ctx.state.paymentStatus),
            go("Investigate", "payment", "PAY-7832"),
          ],
          ["BO-1984", "PAY-7620", status("Confirmed"), go("Open ledger", "payments")],
        ],
      ),
    )}${panel(
      "Risk & account history",
      timeline([
        ["22 Oct · 16:30 UTC", "Daily reference stored", "Historical account evidence retained"],
        ["20 Oct · 12:40 UTC", "Admin lock released", "Lifecycle and risk guards revalidated"],
        [
          "19 Oct · 00:00 UTC",
          "Weekly entitlement started",
          "Confirmed payment, separate from trading eligibility",
        ],
      ]),
      go("Full account lifecycle", "account", "PV-25018"),
    )}</div>` +
    panel(
      "Relevant audit evidence",
      table(
        ["Time UTC", "Actor", "Event", "Result"],
        [
          ["23 Oct 10:04", "Alex Morgan", "KYC.START_REVIEW", status("Recorded")],
          ["22 Oct 12:40", "Sam Rivera", "ACCOUNT.UNLOCK", status("Confirmed")],
        ],
      ),
      go("Filter audit history", "audit"),
    )
  );
}
function accounts(ctx) {
  const s = state(ctx),
    data = [
      [
        "PV-25018",
        "Maya Chen",
        "Evaluation",
        s.accountLocked ? "Admin locked" : "Active",
        "$26,420.00",
        "$26,512.50",
        "1",
        "0",
        "84",
      ],
      [
        "PV-F5008",
        "Maya Chen",
        "Funded",
        "Billing locked",
        "$52,400.00",
        "$52,400.00",
        "0",
        "0",
        "126",
      ],
      [
        "PV-25029",
        "Elliot Park",
        "Evaluation",
        "Review pending",
        "$28,050.00",
        "$28,050.00",
        "0",
        "0",
        "62",
      ],
      [
        "PV-50112",
        "Daniel Silva",
        "Evaluation",
        "Active",
        "$49,640.00",
        "$49,552.00",
        "2",
        "1",
        "31",
      ],
      [
        "PV-10081",
        "Noor Haddad",
        "Evaluation",
        "Breached",
        "$96,210.00",
        "$96,210.00",
        "0",
        "0",
        "47",
      ],
    ];
  return (
    head(
      "Trading account register",
      "Balances are simulated principal. Operational controls preserve positions, orders and historical evidence.",
    ) +
    directory(
      ctx,
      "accounts",
      [
        "Account / trader",
        "Purpose",
        "Lifecycle",
        "Balance",
        "Equity",
        "Open / working",
        "Executions",
        "Updated UTC",
        "",
      ],
      data.map((r) =>
        record(
          [
            `<strong class="mono">${r[0]}</strong><small>${r[1]}</small>`,
            r[2],
            status(r[3]),
            money(r[4]),
            money(r[5]),
            `${r[6]} / ${r[7]}`,
            r[8],
            "10:24",
            go("Inspect", "account", r[0]),
          ],
          r.join(" "),
          r[3],
        ),
      ),
      "Accounts",
    )
  );
}
function account(ctx) {
  const s = state(ctx),
    id = ctx.detail || "PV-25018",
    tab = s.accountTab;
  const fixture = {
    "PV-25018": {
      balance: "$26,420.00",
      equity: "$26,512.50",
      pnl: "+$92.50",
      size: "$25,000",
      stage: "Evaluation",
      dailyReference: "$26,420.00",
      dailyFloor: "$25,891.60",
      riskFloor: "$25,363.20",
      dailyBuffer: "$620.90",
      riskBuffer: "$1,149.30",
    },
    "PV-F5008": {
      balance: "$52,400.00",
      equity: "$52,400.00",
      pnl: "$0.00",
      size: "$50,000",
      stage: "Funded",
      dailyReference: "Not applicable",
      dailyFloor: "Not applicable",
      riskFloor: "$49,000.00",
      dailyBuffer: "Not applicable",
      riskBuffer: "$3,400.00",
    },
    "PV-25029": {
      balance: "$28,050.00",
      equity: "$28,050.00",
      pnl: "$0.00",
      size: "$25,000",
      stage: "Evaluation",
    },
    "PV-50112": {
      balance: "$49,640.00",
      equity: "$49,552.00",
      pnl: "−$88.00",
      size: "$50,000",
      stage: "Evaluation",
    },
    "PV-10081": {
      balance: "$96,210.00",
      equity: "$96,210.00",
      pnl: "$0.00",
      size: "$100,000",
      stage: "Evaluation",
    },
    "UF-6087": {
      balance: "$25,690.00",
      equity: "$25,710.00",
      pnl: "+$20.00",
      size: "$25,000",
      stage: "Funded",
      riskFloor: "$24,500.00",
    },
    "UF-6070": {
      balance: "$101,240.00",
      equity: "$101,240.00",
      pnl: "$0.00",
      size: "$100,000",
      stage: "Funded",
      riskFloor: "$98,000.00",
    },
    "UF-6014": {
      balance: "$9,780.00",
      equity: "$9,780.00",
      pnl: "$0.00",
      size: "$10,000",
      stage: "Funded",
      riskFloor: "$9,800.00",
    },
  };
  const d = ctx.state.accounts?.find((a) => a.id === id) ||
    fixture[id] || {
      balance: "Unavailable",
      equity: "Unavailable",
      pnl: "Unavailable",
      size: "Unavailable",
      stage: "Competition",
    };
  const primary = id === "PV-25018",
    funded = d.stage === "Funded";
  const owner = ["PV-25018", "PV-F5008"].includes(id)
    ? "Maya Chen"
    : id === "PV-25029" || id === "UF-6087"
      ? "Elliot Park"
      : id === "PV-50112" || id === "UF-6070"
        ? "Daniel Silva"
        : id === "PV-10081" || id === "UF-6014"
          ? "Noor Haddad"
          : "Unavailable";
  const items = [
    "Overview",
    "Positions",
    "Orders",
    "Executions",
    "Purchased Rules",
    "Risk State",
    "Lifecycle Events",
    "Admin Audit",
    "Deletion Safety Preview",
  ];
  if (!primary) {
    const nav = `<div class="admin-tabs" role="tablist" aria-label="Account detail sections">${items.map((v) => `<button role="tab" aria-selected="${v === tab}" data-action="admin-tab" data-tab="${v}" class="${v === tab ? "is-active" : ""}">${v}</button>`).join("")}</div>`;
    let detail = "";
    if (tab === "Overview")
      detail =
        `<div class="stats-row">${metric("Principal", esc(d.size), "Simulated starting size")}${metric("Balance", esc(d.balance), "Own-record sample snapshot")}${metric("Equity", esc(d.equity), "Own-record sample snapshot")}${metric("Floating P&L", esc(d.pnl), "Own-record sample snapshot")}</div>` +
        facts("Account identity", [
          ["Account", money(id)],
          ["Owner", esc(owner)],
          ["Purpose", esc(d.stage)],
          ["Lifecycle", "Inspect source-returned account state"],
          ["Authority", badge("Read-only sample detail", "neutral")],
        ]);
    else if (tab === "Purchased Rules")
      detail = facts("Own-account policy", [
        ["Account size", esc(d.size)],
        ["Stage", esc(d.stage)],
        [
          "Maximum loss",
          funded ? "2% static from original funded principal" : "4% trailing for current One-Step",
        ],
        ["Daily drawdown", funded ? "No funded daily drawdown" : "2% evaluation daily allowance"],
        ["Profit target", funded ? "No funded profit target" : "12% current One-Step"],
        ["News", funded ? "Published [T−3m,T+3m) restriction" : "Evaluation news permitted"],
        ["Purchased snapshot", "Detailed immutable contract unavailable in this fixture"],
      ]);
    else if (tab === "Risk State")
      detail = facts("Own-account risk snapshot", [
        ["Equity", esc(d.equity)],
        ["Risk model", funded ? "Permanent static floor" : "Evaluation trailing floor"],
        ["Risk floor", esc(d.riskFloor || "Unavailable")],
        ["Daily reference", funded ? "Not applicable" : esc(d.dailyReference || "Unavailable")],
        ["Risk buffer", esc(d.riskBuffer || "Unavailable")],
        ["Readiness", badge("Unknown · no live observation", "warning")],
      ]);
    else if (tab === "Deletion Safety Preview")
      detail = alert(
        "Preview only · deletion unavailable",
        "Dependency evidence is unavailable for this secondary record. No erasure action is exposed.",
        "warning",
      );
    else
      detail = panel(
        tab,
        empty(
          "Detailed evidence unavailable",
          `No ${tab.toLowerCase()} fixture is supplied for ${id}. Missing evidence does not establish an empty, flat or safe account.`,
        ),
      );
    return (
      head(
        id,
        "Own-record financial and policy context · read-only sample detail.",
        go("Account register", "accounts"),
      ) +
      alert(
        "Secondary record boundary",
        "No financial, trading, lifecycle or historical evidence from PV-25018 is reused on this record.",
        "info",
      ) +
      nav +
      detail
    );
  }
  let body = "";
  if (tab === "Overview")
    body = `<div class="stats-row">${metric("Balance", esc(d.balance), "Simulated trading balance")}${metric("Equity snapshot", esc(d.equity), "23 Oct · 10:24 UTC")}${metric("Floating P&L", esc(d.pnl), "Captured illustrative mark")}${metric("Rule version", "v3", "Immutable purchase snapshot")}</div><div class="grid-2">${facts(
      "Account context",
      [
        ["Owner", go(owner, "trader", primary || funded ? "PV-1042" : "PV-1058")],
        ["Purpose", funded ? "Universal funded" : "One-Step weekly evaluation"],
        [
          "Lifecycle",
          status(
            primary && s.accountLocked ? "Admin locked" : id === "PV-10081" ? "Breached" : "Active",
          ),
        ],
        ["Account version", "18"],
        ["Created", "12 Sep 2026, 09:10 UTC"],
      ],
    )}${facts("Linked records", [
      ["Challenge", go("EV-8061", "review", "EV-8061")],
      ["Payment", go("PAY-7832", "payment", "PAY-7832")],
      ["Entitlement", "Paid through 25 Oct, 23:59 UTC"],
      ["Lock origin", primary && s.accountLocked ? "Admin operation" : "None"],
    ])}</div>`;
  if (tab === "Positions" && primary)
    body = panel(
      "Open positions",
      table(
        [
          "Position",
          "Symbol",
          "Side / volume",
          "Entry",
          "Executable price",
          "SL / TP",
          "Floating P&L",
        ],
        [
          [
            "POS-8437",
            "EURUSD",
            "Buy · 0.50",
            "1.08320",
            "1.08505",
            "1.08100 / 1.08900",
            money("+$92.50"),
          ],
        ],
      ) +
        alert(
          "Read-only inspection",
          "No Admin trade execution controls are introduced. Close authority remains with supported backend operations.",
          "info",
        ),
    );
  if (tab === "Positions" && !primary)
    body = panel(
      "Position snapshot",
      empty(
        "No position records in this fixture",
        "A missing detail fixture does not establish that this account is flat in production.",
      ),
    );
  if (tab === "Orders")
    body = panel(
      "Working orders",
      empty(
        "No working orders",
        "Sample snapshot is flat for orders. This does not prove that positions are flat.",
      ),
    );
  if (tab === "Executions" && primary)
    body = panel(
      "Execution ledger",
      table(
        ["Execution", "Order / position", "Symbol", "Side", "Volume", "Price", "Time UTC"],
        [
          ["EX-8021", "ORD-3320 / POS-8437", "EURUSD", "BUY", "0.50", "1.08320", "23 Oct 09:50:12"],
          [
            "EX-8018",
            "ORD-3316 / POS-8431",
            "GBPUSD",
            "SELL",
            "0.25",
            "1.30140",
            "23 Oct 09:25:06",
          ],
        ],
      ),
    );
  if (tab === "Executions" && !primary)
    body = panel(
      "Execution evidence",
      empty(
        "No detailed execution fixture",
        "Inspect authoritative records before any account decision.",
      ),
    );
  if (tab === "Purchased Rules")
    body = facts("Immutable purchased contract", [
      ["Product", esc(d.size) + (funded ? " Universal funded" : " One-Step weekly")],
      ["Product / rule version", "3 / 3"],
      [
        "Profit target",
        funded ? "No funded profit target" : "12% · exact amount from purchase snapshot",
      ],
      ["Daily loss allowance", funded ? "No funded daily drawdown" : "2% · server daily reference"],
      [
        "Maximum loss",
        funded
          ? "2% static from original funded principal"
          : "4% trailing · authoritative reference",
      ],
      ["Consistency", funded ? "Not applicable to funded profit target" : "Maximum 35%, inclusive"],
      ["Evaluation duration", "Unlimited while weekly entitlement remains valid"],
      [
        "News trading",
        funded ? "Published funded restriction [T−3m,T+3m)" : "Allowed in evaluation",
      ],
      ["Purchase snapshot", "Captured 12 Sep 2026, 09:10 UTC"],
    ]);
  if (tab === "Risk State")
    body = `${alert("Snapshot evidence", "Risk figures are illustrative. Never substitute a missing reference with zero or infer live trading readiness.", "warning")}<div class="grid-2">${facts(
      "Evaluation risk",
      [
        ["Daily starting reference", esc(d.dailyReference || "Unavailable")],
        ["Daily risk floor", esc(d.dailyFloor || (funded ? "Not applicable" : "Unavailable"))],
        ["Risk model", funded ? "Permanent 2% static floor" : "4% trailing"],
        ["Risk floor", esc(d.riskFloor || "Unavailable")],
        ["Current equity", esc(d.equity)],
        [
          "Daily / maximum-loss buffer",
          esc(d.dailyBuffer || "Unavailable") + " / " + esc(d.riskBuffer || "Unavailable"),
        ],
      ],
    )}${facts("Operational guards", [
      ["Admin lock", status(s.accountLocked ? "Locked" : "Not locked")],
      ["Billing", "Paid in sample"],
      ["Breach marker", "None in sample"],
      ["Engine readiness", badge("Not observed", "warning")],
      [
        "Funded news guard",
        funded ? "Separate published-event guard" : "Not applicable to evaluation",
      ],
      ["Reference time", "23 Oct 2026, 10:24 UTC"],
    ])}</div>`;
  if (tab === "Lifecycle Events")
    body = panel(
      "Durable lifecycle chronology",
      timeline([
        ["23 Oct 10:24 UTC", "Equity snapshot updated", "Source account version 18"],
        [
          "20 Oct 12:40 UTC",
          "Admin-origin lock released",
          "Risk and lifecycle guards passed revalidation",
        ],
        ["19 Oct 00:00 UTC", "Billing entitlement renewed", "Settlement retained independently"],
        ["12 Sep 09:10 UTC", "Evaluation provisioned", "Purchased rule snapshot v3 captured"],
      ]),
    );
  if (tab === "Admin Audit")
    body = panel(
      "Account mutation evidence",
      table(
        ["Time UTC", "Actor", "Action", "Reason", "Request ID"],
        [
          ["20 Oct 12:40", "Sam Rivera", "UNLOCK", "Investigation completed", "req-demo-128"],
          ["20 Oct 11:10", "Sam Rivera", "LOCK", "Account ownership review", "req-demo-116"],
        ],
      ),
      go("Open audit records", "audit"),
    );
  if (tab === "Deletion Safety Preview")
    body = `${alert("Deletion blocked · preview only", "This account has money, trade, rule and payment dependencies. This prototype exposes no account deletion action.", "negative")}${panel(
      "Dependency inventory",
      table(
        ["Dependency", "Count", "Retention consequence"],
        [
          ["Executions", "84", "Immutable trading evidence"],
          ["Positions", "1 open / 41 closed", "Open exposure and closed history"],
          ["Payments & orders", "2 / 2", "Financial provenance"],
          ["Purchased rule snapshots", "1", "Contract integrity"],
          ["Audit records", "16", "Governance evidence"],
        ],
      ),
    )}${facts("Safety verdict", [
      ["Deletion eligibility", badge("Blocked", "negative")],
      ["Preview observed at", time],
      ["Mutating endpoint", "No unrestricted erasure action established"],
      ["Recommended workflow", "Review account state and retention policy"],
    ])}`;
  return (
    head(
      id,
      "Account investigation · sample financial snapshot · no live execution authority",
      `${go("Account register", "accounts")}${primary ? op(s.accountLocked ? "Review unlock" : "Review lock", s.accountLocked ? "unlock" : "lock") : badge("Read-only sample detail", "neutral")}`,
    ) +
    `<div class="admin-tabs" role="tablist" aria-label="Account detail sections">${items.map((v) => `<button role="tab" aria-selected="${v === tab}" data-action="admin-tab" data-tab="${v}" class="${v === tab ? "is-active" : ""}">${v}</button>`).join("")}</div>` +
    body
  );
}

function payments(ctx) {
  const rows = [
    [
      "PAY-7832",
      "PV-1042",
      "$19.00",
      ctx.state.paymentStatus,
      "Invoice status needs authoritative reconciliation",
    ],
    ["PAY-7814", "PV-1058", "$29.00", "Manual review", "Amount mismatch"],
    ["PAY-7799", "PV-1093", "$49.00", "Confirmed", "—"],
    ["PAY-7782", "PV-1107", "$9.00", "Expired", "Invoice deadline passed"],
    ["PAY-7751", "PV-1126", "$99.00", "Confirmation pending", "Provider observations retained"],
  ];
  return (
    head(
      "Payment ledger",
      "Incoming purchase payments · settlement and fulfillment are separate decisions.",
      go("Bundle orders", "bundles"),
    ) +
    `<div class="stats-row">${metric("Confirmed cash sales", "$12,846.00", "Sample week · excludes unsettled invoices")}${metric("Manual review", "02", "Evidence requires investigation", "warning")}${metric("Unfulfilled settled orders", "01", "Inventory allocation unresolved")}</div>` +
    directory(
      ctx,
      "payments",
      [
        "Payment",
        "Trader",
        "Provider",
        "Expected amount",
        "State",
        "Review context",
        "Created / updated UTC",
        "",
      ],
      rows.map((r) =>
        record(
          [
            go(r[0], "payment", r[0]),
            go(r[1], "trader", r[1]),
            "Plisio",
            money(`${r[2]} USD`),
            status(r[3]),
            r[4],
            "23 Oct 09:42 / 10:20",
            go("Investigate", "payment", r[0]),
          ],
          r.join(" "),
          r[3],
        ),
      ),
      "Incoming payment records",
    )
  );
}
function payment(ctx) {
  const s = state(ctx),
    id = ctx.detail || "PAY-7832";
  if (id !== "PAY-7832") {
    const other = {
      "PAY-7814": ["Elliot Park", "$29.00", "Manual review", "Amount mismatch"],
      "PAY-7799": ["Daniel Silva", "$49.00", "Confirmed", "None"],
      "PAY-7782": ["Noor Haddad", "$9.00", "Expired", "Invoice deadline passed"],
      "PAY-7751": ["Luca Rossi", "$99.00", "Confirmation pending", "Awaiting final confirmation"],
    }[id];
    return readOnlyDetail(
      id,
      "Secondary payment investigation · own-record summary.",
      [
        ["Trader", other ? other[0] : "Unavailable"],
        ["Expected USD", other ? money(other[1]) : "Unavailable"],
        ["Provider", "Plisio · sample"],
        ["Settlement", other ? status(other[2]) : badge("Unknown", "warning")],
        ["Review context", other ? other[3] : "Unavailable"],
      ],
      [
        [
          "Invoice family & callbacks",
          "Detailed provider observations are unavailable for this record.",
        ],
        [
          "Reconciliation attempts",
          "No secondary attempt fixture is supplied; no settlement conclusion is inferred.",
        ],
        [
          "Inventory, fulfillment & audit",
          "Detailed allocation, fulfillment and audit evidence is unavailable. Mutation controls remain unavailable.",
        ],
      ],
      go("Payment ledger", "payments"),
    );
  }
  return (
    head(
      id,
      "Payment investigation · keep provider observations, settlement and account provisioning distinct.",
      go("Payment ledger", "payments"),
    ) +
    `<div class="admin-action-band"><div>${status(ctx.state.paymentStatus)}<span class="small muted">Invoice family INV-F-402 · version 7</span></div><div class="row">${op("Reconcile evidence", "reconcile")}${op("Request manual review", "manual-review")}${op("Retry fulfillment", "retry-fulfill", "secondary", ctx.state.paymentStatus !== "Confirmed" ? 'disabled title="Confirmed settlement is required"' : "")}</div></div>` +
    `<div class="admin-main-grid"><div class="stack">${facts("Authoritative payment record", [
      ["Payment ID", money(id)],
      ["Trader", go("Maya Chen · PV-1042", "trader", "PV-1042")],
      ["Expected amount", money("$19.00 USD")],
      ["Provider", "Plisio"],
      ["Settlement", status(ctx.state.paymentStatus)],
      ["Fulfillment", status(s.fulfillment || "Not provisioned")],
      [
        "Review reason",
        s.paymentReason ? esc(s.paymentReason) : "Authoritative provider status not yet observed",
      ],
      ["Created / updated", "23 Oct 09:42 / 10:20 UTC"],
    ])}
 ${panel(
   "Provider evidence & invoice family",
   table(
     ["Invoice", "Provider observation", "Received", "Authoritative conclusion"],
     [
       ["INV-402-A", "Payment detected", "23 Oct 09:45 UTC", badge("Not settlement", "warning")],
       ["INV-402-B", "No newer observation", "23 Oct 10:20 UTC", badge("Unknown", "neutral")],
     ],
   ) +
     kv([
       ["Transaction identifier", "tx-demo-7832 · synthetic reference"],
       ["Cryptocurrency / network", "USDT · sample provider-returned network"],
       ["Invoice expiry", "23 Oct 2026, 10:02 UTC"],
       [
         "Late payment semantics",
         "Retained for review; allocation requires fresh inventory checks",
       ],
     ]),
 )}
 ${panel(
   "Callbacks & reconciliation timeline",
   timeline([
     ["10:20 UTC", "Reconciliation attempt 2", "Provider unavailable in sample observation"],
     ["09:45 UTC", "Callback received", "Payment detected; settlement not confirmed"],
     ["09:42 UTC", "Invoice created", "Expected USD amount and product reservation captured"],
   ]),
 )}
 ${panel("Allocation & fulfillment", table(["Order", "Inventory", "Reservation", "Fulfillment"], [[go("BO-2041", "bundle", "BO-2041"), "$25K weekly", "Expired at 10:02 UTC", status(s.fulfillment || "Pending")]]) + alert("Allocate only with authority", "A confirmed payment does not recreate an expired reservation. Revalidate available capacity and payment version.", "warning"), op("Review manual allocation", "allocate"))}</div>
 <aside class="stack">${panel("Investigation checklist", check("Expected USD amount matches durable invoice", "amount") + check("Invoice family reviewed for duplicates", "family") + check("Provider callback provenance reviewed", "callback") + check("Inventory and fulfillment inspected", "inventory"))}${facts(
   "Evidence posture",
   [
     ["Settlement confidence", badge("Not determined", "warning")],
     ["Provider live access", "Disconnected in prototype"],
     ["Reconciliation attempts", "2 sample attempts"],
     ["Last observation", "23 Oct 10:20 UTC"],
     ["Replay identity", "demo-payment-7832"],
   ],
 )}${panel(
   "Audit context",
   timeline(
     s.audit
       .filter((a) => /payment|reconcile|fulfill|allocat/i.test(a.action))
       .slice(0, 3)
       .map((a) => [a.time, a.action, a.reason])
       .concat([["09:42 UTC", "Payment created", "Immutable order and amount reference retained"]]),
   ),
   go("Open audit trail", "audit"),
 )}</aside></div>`
  );
}

function reviews(ctx) {
  return (
    head(
      "Challenge review queue",
      "Qualification evidence supports a decision. A target hit never creates automatic funding.",
    ) +
    directory(
      ctx,
      "reviews",
      [
        "Attempt / trader",
        "Size",
        "Review state",
        "Target evidence",
        "Consistency",
        "Settlement / flatness",
        "Submitted UTC",
        "",
      ],
      [
        [
          "EV-8061",
          "Maya Chen",
          "$25,000",
          ctx.state.reviewStatus,
          "12.20% / 12%",
          "32.60% / ≤35%",
          "Settled · 0 positions / 0 orders",
        ],
        [
          "EV-8057",
          "Elliot Park",
          "$50,000",
          "Held",
          "12.40% / 12%",
          "34.10% / ≤35%",
          "Settlement snapshot missing",
        ],
        [
          "EV-8051",
          "Daniel Silva",
          "$10,000",
          "Pending review",
          "12.03% / 12%",
          "35.00% / ≤35%",
          "Settled · 0 / 0",
        ],
        [
          "EV-8044",
          "Noor Haddad",
          "$100,000",
          "Pending review",
          "12.80% / 12%",
          "30.20% / ≤35%",
          "1 unresolved order",
        ],
        [
          "EV-8026",
          "Luca Rossi",
          "$200,000",
          "Pending review",
          "12.09% / 12%",
          "33.90% / ≤35%",
          "Settled · 0 / 0",
        ],
      ].map((r) =>
        record(
          [
            `<strong class="mono">${r[0]}</strong><small>${r[1]}</small>`,
            money(r[2]),
            status(r[3]),
            r[4],
            r[5],
            r[6],
            "23 Oct 09:10",
            go("Review evidence", "review", r[0]),
          ],
          r.join(" "),
          r[3],
        ),
      ),
      "Qualification cases",
    )
  );
}
function review(ctx) {
  const s = state(ctx);
  if (ctx.detail && ctx.detail !== "EV-8061")
    return readOnlyDetail(
      ctx.detail,
      "Secondary qualification case · read-only evidence boundary.",
      [
        ["Attempt", money(ctx.detail)],
        ["State", ctx.detail === "EV-8057" ? status("Held") : status("Pending review")],
        ["Snapshot", "Detailed qualification fixture unavailable"],
      ],
      [
        [
          "Purchased rules",
          "Use the record’s own immutable purchased contract; no Maya Chen snapshot is inherited.",
        ],
        [
          "Profit, consistency & settlement",
          "Queue-level sample information is not sufficient evidence for a decision.",
        ],
        [
          "Historical risk, notes & decisions",
          "Detailed records unavailable. Approval, hold and rejection controls are disabled for this fixture.",
        ],
      ],
      go("Review queue", "reviews"),
    );
  return (
    head(
      ctx.detail || "EV-8061",
      "Qualification decision · immutable purchased contract and captured evidence.",
      go("Review queue", "reviews"),
    ) +
    `<div class="admin-action-band"><div>${status(ctx.state.reviewStatus)}<span class="muted small">Submitted 23 Oct 2026, 09:10 UTC · snapshot Q-8061-v4</span></div>${go("Trader profile", "trader", "PV-1042")}</div>` +
    `<div class="admin-main-grid"><div class="stack">${panel(
      "Qualification evidence",
      `<div class="grid-3">${metric("Net realized profit", "$3,050.00", "12.20% · target 12%")}${metric("Consistency", "32.60%", "Maximum 35%, inclusive")}${metric("Settlement snapshot", "Flat", "0 positions · 0 working orders")}</div>` +
        table(
          ["Requirement", "Purchased rule", "Captured evidence", "Verdict"],
          [
            [
              "Profit target",
              "12%",
              "$3,050.00 / $3,000.00",
              badge("Satisfied in sample", "positive"),
            ],
            ["Consistency", "≤35%", "32.60%", badge("Satisfied in sample", "positive")],
            [
              "Risk obligations",
              "No unresolved breach",
              "No unresolved sample obligation",
              badge("Snapshot only", "neutral"),
            ],
            [
              "Flatness",
              "Positions & working orders settled",
              "0 / 0 · version 4",
              badge("Captured", "positive"),
            ],
            ["Minimum days", "0", "8 observed days", badge("Satisfied in sample", "positive")],
          ],
        ),
    )}
 ${facts("Purchased rule snapshot", [
   ["Account / product", go("PV-25018 · $25K One-Step", "account", "PV-25018")],
   ["Rule / product version", "3 / 3"],
   ["Daily loss / trailing drawdown", "2% / 4% trailing"],
   ["Evaluation news", "Allowed"],
   ["Historical risk records", "2 historical warnings · no current disciplinary inference"],
 ])}
 ${panel("Review notes", `<form class="stack" data-action="admin-review-note">${textarea("Internal reviewer note", "note", "", 'required minlength="3" maxlength="2000"')}${formButton("Save sample note")}</form>` + s.notes.map((v) => `<div class="admin-note"><strong>Alex Morgan · 10:24 UTC</strong><p>${esc(v)}</p></div>`).join(""))}
 ${panel("Decision history", timeline([["09:10 UTC", "Pending Admin review", "Eligibility snapshot captured after settlement"], ...(s.reviewDecision ? [["10:24 UTC", s.reviewDecision, "Local sample decision only"]] : [])]))}</div><aside class="stack">${panel("Record a decision", alert("Funding remains a separate transition", "Approval can advance the qualification workflow. KYC, billing and funded capacity still govern activation.", "info") + `<div class="admin-decision-actions">${op("Approve qualification", "review-approve", "primary")}${op("Hold for evidence", "review-hold")}${op("Reject qualification", "review-reject", "danger")}</div><p class="small muted">Required: CHALLENGE_REVIEW_DECIDE authority, reason, fresh evidence and duplicate prevention.</p>`)}${facts(
   "Reviewer scope",
   [
     ["Reviewer", "Alex Morgan"],
     ["Authority", badge("Sample permission", "info")],
     ["Snapshot version", "4"],
     ["Decision outcome", "Explicitly selected in dialog"],
     ["Source of truth", "Backend validation at implementation time"],
   ],
 )}</aside></div>`
  );
}

function kyc(ctx) {
  return (
    head(
      "Identity review",
      "Review protected submissions with clear customer-safe feedback.",
      go("Funded activation queue", "funded"),
    ) +
    directory(
      ctx,
      "kyc",
      ["Case", "Trader", "Submission", "State", "Submitted UTC", "Reviewer", ""],
      [
        [
          "KYC-481",
          "Maya Chen",
          "2",
          ctx.state.kycStatus === "Not submitted" ? "Not submitted" : ctx.state.kycStatus,
          "23 Oct 08:40",
          "Alex Morgan",
        ],
        ["KYC-479", "Elliot Park", "1", "Submitted", "22 Oct 16:10", "Unassigned"],
        ["KYC-477", "Daniel Silva", "3", "Under review", "22 Oct 15:00", "Sam Rivera"],
        ["KYC-471", "Noor Haddad", "1", "Resubmission required", "21 Oct 11:35", "Sam Rivera"],
      ].map((r) =>
        record(
          [
            go(r[0], "kyc-case", r[0]),
            r[1],
            r[2],
            status(r[3]),
            r[4],
            r[5],
            go("Open case", "kyc-case", r[0]),
          ],
          r.join(" "),
          r[3],
        ),
      ),
      "KYC case register",
    )
  );
}
function kycCase(ctx) {
  const k = ctx.state.kycStatus,
    s = state(ctx),
    submitted = /submitted/i.test(k) && k !== "Not submitted",
    reviewing = /under.review/i.test(k);
  if (ctx.detail && ctx.detail !== "KYC-481")
    return readOnlyDetail(
      ctx.detail,
      "Secondary protected identity case.",
      [
        ["Case", money(ctx.detail)],
        [
          "Applicant",
          ctx.detail === "KYC-479"
            ? "Elliot Park"
            : ctx.detail === "KYC-477"
              ? "Daniel Silva"
              : ctx.detail === "KYC-471"
                ? "Noor Haddad"
                : "Unavailable",
        ],
        ["Review scope", "Own submission required"],
      ],
      [
        [
          "Applicant information & documents",
          "Private document fixtures are unavailable for this record. No primary-trader identity or document shapes are reused.",
        ],
        [
          "Verification & decision",
          "Start-review and decision controls are unavailable without this case’s own evidence and version.",
        ],
        ["Review history & audit", "Detailed immutable history unavailable in this fixture."],
      ],
      go("KYC queue", "kyc"),
    );
  return (
    head(
      ctx.detail || "KYC-481",
      "Protected identity review · all applicant details and document shapes are synthetic.",
      go("KYC queue", "kyc"),
    ) +
    `<div class="admin-action-band">${status(k)}<span class="small muted">Submission 2 · expected version 3 · applicant PV-1042</span>${go("Open trader", "trader", "PV-1042")}</div>` +
    `<div class="admin-main-grid"><div class="stack">${facts("Applicant · sample identity", [
      ["Legal name", "Maya Chen"],
      ["Date of birth", "14 May 1993 · synthetic"],
      ["Country", "United Kingdom"],
      ["Address", "12 Example Square · synthetic address"],
      ["Contact", "maya.chen@example.test"],
      ["Submitted", "23 Oct 2026, 08:40 UTC"],
    ])}
 ${panel(
   "Protected documents",
   `<div class="grid-3">${[
     ["Identity document", "ID front · image/jpeg"],
     ["Selfie", "Identity selfie · image/jpeg"],
     ["Proof of address", "Address proof · application/pdf"],
   ]
     .map(
       ([t, d]) =>
         `<div class="admin-document"><span aria-hidden="true">▤</span><strong>${t}</strong><small class="muted">${d}</small>${button("Open protected preview", "admin-document", "secondary", `data-document="${t}"`)}</div>`,
     )
     .join(
       "",
     )}</div><p class="small muted">Authenticated source download exists; this handoff proposes a protected viewer. No actual files, URLs or private records are included.</p>`,
 )}
 ${panel("Verification checklist", check("Identity fields match the submitted document", "match") + check("Document legible, complete and in date", "legible") + check("Address proof satisfies the configured criteria", "address") + check("Customer-safe corrections omit internal findings", "safe"))}
 ${panel(
   "Review history",
   timeline([
     [
       "23 Oct 08:40 UTC",
       "Submission 2 received",
       "New immutable submission; previous documents retained",
     ],
     [
       "22 Oct 14:10 UTC",
       "Resubmission requested",
       "Customer-safe reason: full document edges required",
     ],
   ]),
 )}</div>
 <aside class="stack">${panel("Decision panel", k === "Not submitted" ? alert("No submission to decide", "Submit a sample KYC case from the Trader Portal to continue this connected flow.", "info") : submitted ? op("Start review", "kyc-start", "primary") : reviewing ? `<div class="admin-decision-actions">${op("Approve identity", "kyc-approve", "primary")}${op("Request resubmission", "kyc-resubmit")}${op("Reject case", "kyc-reject", "danger")}</div>` : alert("Decision recorded", "This case has no additional decision in its current sample state. A resubmission creates new evidence.", "info"))}${facts(
   "Review protections",
   [
     ["Read authority", "KYC_READ"],
     ["Decision authority", "KYC_REVIEW"],
     ["Concurrency", "Expected version 3"],
     ["Customer-visible reason", "Separate from internal reason"],
     ["Protected files", "No public document links"],
   ],
 )}</aside></div>`
  );
}

function funded(ctx) {
  const s = state(ctx);
  return (
    head(
      "Funded account operations",
      "Universal funded · permanent 2% static floor from original principal. No daily or trailing funded loss rule.",
    ) +
    `<div class="stats-row">${metric("Active funded accounts", "84", "Sample register")}${metric("Awaiting activation", "01", "KYC and capacity gates")}${metric("Restricted accounts", "03", "Separate lifecycle restrictions")}${metric("Capacity / trader", "Server supplied", "Not inferred from balances")}</div>` +
    directory(
      ctx,
      "funded",
      [
        "Funded account / trader",
        "Lifecycle",
        "Principal",
        "Balance / equity",
        "Static floor",
        "KYC",
        "Inactivity deadline UTC",
        "",
      ],
      [
        [
          "PV-F5008",
          "Maya Chen",
          s.fundedActive ? "Active" : "Activation pending",
          "$50,000.00",
          "$52,400.00 / $52,400.00",
          "$49,000.00",
          ctx.state.kycStatus,
          "18 Nov 2026, 16:42",
        ],
        [
          "UF-6087",
          "Elliot Park",
          "Active",
          "$25,000.00",
          "$25,690.00 / $25,710.00",
          "$24,500.00",
          "Approved",
          "16 Nov 2026",
        ],
        [
          "UF-6070",
          "Daniel Silva",
          "Restricted",
          "$100,000.00",
          "$101,240.00 / $101,240.00",
          "$98,000.00",
          "Approved",
          "14 Nov 2026",
        ],
        [
          "UF-6014",
          "Noor Haddad",
          "Failed",
          "$10,000.00",
          "$9,780.00 / $9,780.00",
          "$9,800.00",
          "Approved",
          "—",
        ],
      ].map((r) =>
        record(
          [
            `<strong class="mono">${r[0]}</strong><small>${r[1]}</small>`,
            status(r[2]),
            money(r[3]),
            money(r[4]),
            money(r[5]),
            status(r[6]),
            r[7],
            r[0] === "PV-F5008" && !s.fundedActive
              ? op("Review activation", "funded-activate")
              : go("Inspect account", "account", r[0]),
          ],
          r.join(" "),
          r[2],
        ),
      ),
      "Funded account register",
    ) +
    panel(
      "Activation evidence",
      `<div class="grid-3">${signal("Qualification decision", ctx.state.reviewStatus, /approved/i.test(ctx.state.reviewStatus) ? "positive" : "warning")}${signal("Identity eligibility", ctx.state.kycStatus, /approved/i.test(ctx.state.kycStatus) ? "positive" : "warning")}${signal("Capacity evidence", "Illustrative only", "neutral", "Backend revalidation required")}</div>` +
        alert(
          "Inactivity rule",
          "30 days without a fully closed trade. Opening a position alone does not reset the deadline.",
          "info",
        ),
    )
  );
}

function payoutActions(stage) {
  return (
    {
      REQUESTED: [
        ["Start review", "payout-review"],
        ["Cancel request", "payout-cancel"],
      ],
      UNDER_REVIEW: [
        ["Approve", "payout-approve"],
        ["Reject", "payout-reject"],
        ["Cancel", "payout-cancel"],
      ],
      APPROVED: [
        ["Mark processing", "payout-processing"],
        ["Cancel", "payout-cancel"],
      ],
      PROCESSING: [["Record PAID evidence", "payout-paid"]],
    }[stage] || []
  );
}
function payouts(ctx) {
  const s = state(ctx),
    r = ctx.state.payoutRequest,
    hasPrimary = Boolean(r) && !/^not requested$/i.test(ctx.state.payoutStatus || "");
  const sharedStage = {
    Requested: "REQUESTED",
    "Under review": "UNDER_REVIEW",
    Approved: "APPROVED",
    Processing: "PROCESSING",
    Paid: "PAID",
    Cancelled: "CANCELLED",
    Rejected: "REJECTED",
  }[ctx.state.payoutStatus];
  if (sharedStage) s.payoutStage = sharedStage;
  if (hasPrimary && !s.payoutSync) {
    s.selectedPayout = "PO-1098";
    s.payoutSync = true;
  }
  const selected = s.selectedPayout || (hasPrimary ? "PO-1098" : "PO-1092"),
    primary = selected === "PO-1098" && hasPrimary,
    stage = primary ? s.payoutStage : "UNDER_REVIEW";
  const person = primary ? "Maya Chen" : "Elliot Park",
    gross = primary ? r.gross : "1450.00",
    net = primary ? r.net : "725.00",
    share = primary ? r.share : "50%",
    fundedId = primary ? r.fundedAccountId : "UF-6087";
  return (
    head(
      "Payout management",
      "Review request-state transitions and record external transfer evidence. This workspace does not send funds.",
    ) +
    `<div class="stats-row">${metric("Maya’s request", hasPrimary ? esc(ctx.state.payoutStatus) : "Not requested", "Captured Trader Portal submission")}${metric("Secondary sample request", "PO-1092", "Read-only · own trader context")}${metric("External transfers", "Manual evidence", "No automatic wallet transfer")}</div>` +
    `<div class="admin-payout-layout"><div class="stack">${panel(
      "Payout requests",
      `<form class="table-tools" data-action="admin-payout-search">${field("Search requests", "q", "search", s.payoutSearch || "", 'placeholder="Payout or trader…"')}${formButton("Search")}</form>` +
        (hasPrimary &&
        (!s.payoutSearch || "po-1098 maya chen".includes(s.payoutSearch.toLowerCase()))
          ? `<button class="admin-payout-item ${primary ? "is-selected" : ""}" data-action="admin-select-payout" data-id="PO-1098"><span><strong class="mono">PO-1098</strong>${status(s.payoutStage.replaceAll("_", " "))}</span><strong class="mono">${esc(r.gross)} <small>USD gross</small></strong><small>Maya Chen · ${esc(r.fundedAccountId)} · 23 Oct 09:30 UTC</small></button>`
          : "") +
        (!s.payoutSearch || "po-1092 elliot park".includes(s.payoutSearch.toLowerCase())
          ? `<button class="admin-payout-item ${!primary ? "is-selected" : ""}" data-action="admin-select-payout" data-id="PO-1092"><span><strong class="mono">PO-1092</strong>${status("Under review")}</span><strong class="mono">$1,450.00 <small>gross</small></strong><small>Elliot Park · UF-6087 · 22 Oct 16:10 UTC</small></button>`
          : "") +
        (!hasPrimary
          ? empty(
              "No request from Maya Chen",
              "Submit an eligible sample request in the Trader Portal to enter the connected review workflow.",
              link("Open trader payouts", "#/trader/payouts"),
            )
          : ""),
    )}
 ${panel("What PAID means", `<p class="muted small">A durable evidence record of an external payment. Recording PAID requires a provider reference, idempotency key, exact asset quantity, expected version and a fresh single-use authorization proof.</p>`)}</div>
 <div class="stack">${panel(
   `${primary ? "PO-1098" : "PO-1092"} · ${person}`,
   kv([
     ["Funded account", go(fundedId, "account", fundedId)],
     ["State", status(stage.replaceAll("_", " "))],
     ["Expected version", primary ? "Captured sample v4" : "Secondary sample v2"],
     ["Gross amount", money(gross + " USD")],
     ["Captured trader share", esc(share) + " · sample captured value"],
     ["Trader net", money(net + " USD")],
     [
       "Asset / network",
       primary ? esc(r.asset + " / " + r.network) : "USDT / TRON_TRC20 · synthetic",
     ],
     ["Destination", primary ? esc(r.destination) : "SECONDARY_DEMO_DESTINATION · not a wallet"],
     ["KYC", primary ? status(ctx.state.kycStatus) : status("Approved · secondary fixture")],
     [
       "Eligibility",
       primary
         ? "Captured at request; revalidate on transition"
         : "Own-record detailed eligibility unavailable",
     ],
   ]) +
     `<div class="divider"></div>` +
     (primary
       ? `<div class="row">${payoutActions(stage)
           .map(([l, k]) => op(l, k, /Approve|PAID|Start/.test(l) ? "primary" : "secondary"))
           .join(
             "",
           )}</div>${!payoutActions(stage).length ? alert("Terminal sample state", "No further transition is exposed for this request.", "info") : ""}`
       : alert(
           "Read-only secondary request",
           "PO-1092 has its own trader, amount and state. No PO-1098 controls or Maya Chen shared-state mutations apply.",
           "info",
         )),
 )}
 ${panel("Eligibility & history", primary ? timeline([["23 Oct 09:30 UTC", "Payout requested", "Gross, destination and applicable share captured"], ...(s.payoutHistory || []).map((v) => ["23 Oct 10:24 UTC", v, "Local outcome selected explicitly"])]) + alert("Do not infer eligibility from profit", "KYC, billing, timing, pending requests and backend rules govern eligibility. Illustrative principal is not withdrawable cash.", "warning") : empty("Detailed secondary history unavailable", "The request list exposes summary context only. No primary request evidence is inherited."))}</div></div>`
  );
}

function billing(ctx) {
  const s = state(ctx);
  return (
    head(
      "Weekly billing & Friday operations",
      "Saturday–Sunday UTC payment windows · separate entitlement, settlement and trading state.",
      op("Publish instrument schedule", "schedule-publish"),
    ) +
    `<div class="stats-row">${metric("Settled weekly payments", "$12,846.00", "Sample week; incoming cash")}${metric("Billing-locked accounts", "18", "Separate from risk restrictions")}${metric("Funded unlock payments", "$588.00", "Distinct payment purpose")}${metric("Unresolved Friday positions", "01", "Outcome evidence required", "warning")}</div>` +
    panel(
      "Friday close desk",
      alert(
        "Unresolved exposure requires investigation",
        "A close request or worker timer does not prove a fill. Keep uncertain attempts visible until authoritative position evidence is flat.",
        "negative",
      ) +
        table(
          ["Account", "Instrument", "Scheduled close UTC", "Position", "Attempts", "Outcome", ""],
          [
            [
              go("PV-25018", "account", "PV-25018"),
              "EURUSD",
              "23 Oct 20:55",
              "POS-8437 · 0.50",
              "2",
              status("Uncertain"),
              go("Inspect account", "account", "PV-25018"),
            ],
            [
              "UF-6087",
              "GBPUSD",
              "23 Oct 20:55",
              "None",
              "1",
              status("Flat snapshot"),
              "Read only",
            ],
          ],
        ),
    ) +
    `<div class="grid-2">${panel(
      "Subscriptions & locks",
      table(
        ["Account", "Stage", "Paid through UTC", "Entitlement", "Risk / trading"],
        [
          ["PV-25018", "Evaluation", "25 Oct 23:59", status("Active"), "Readiness unknown"],
          [
            "PV-F5008",
            "Funded",
            "18 Oct 23:59",
            status("Billing locked"),
            "Separate funded restrictions",
          ],
          ["PV-50112", "Evaluation", "25 Oct 23:59", status("Active"), "No sample breach"],
        ],
      ),
      go("Incoming renewal payments", "payments"),
    )}${panel("Worker evidence", signal("Friday close worker", "Not observed", "warning") + signal("Billing sweep", "Sample snapshot", "neutral", "23 Oct 10:10 UTC") + signal("Payment reconciliation", "2 pending samples", "warning") + signal("Referral settlement", "3 pending commission records", "info"))}</div>` +
    panel(
      "Published instrument schedules",
      table(
        ["Symbol", "Validity UTC", "Zone / source", "Friday marker", "Publication"],
        [
          [
            "EURUSD",
            "19–26 Oct 2026",
            "UTC · authorized sample schedule",
            "23 Oct 20:55",
            status(s.schedulePublished ? "Published sample v3" : "Published sample v2"),
          ],
          [
            "GBPUSD",
            "19–26 Oct 2026",
            "UTC · authorized sample schedule",
            "23 Oct 20:55",
            status("Published sample v2"),
          ],
        ],
      ) +
        `<p class="small muted">A real publication includes dated sessions, validity, provenance, verification timestamps and a reason. Missing or stale evidence is not a market-open signal.</p>`,
    ) +
    panel(
      "Referral attribution & commissions",
      table(
        ["Payment", "Attribution", "Settled amount", "Commission", "State"],
        [
          ["PAY-7799", "REF-DEMO-12", money("$49.00"), money("$4.90"), status("Recorded")],
          [
            "PAY-7832",
            "REF-DEMO-12",
            money("Unknown"),
            money("Not accrued"),
            status("Settlement pending"),
          ],
        ],
      ),
    )
  );
}

function inventory(ctx) {
  const s = state(ctx),
    windows = s.saleWindows || [];
  return (
    head(
      "Inventory & sale windows",
      "Capacity is reserved and allocated transactionally. A sale card cannot promise backend availability.",
      op("Create sale window", "sale-create", "primary"),
    ) +
    `<div class="stats-row">${metric("Current weekly products", "05", "Historical products excluded")}${metric("Available sample slots", "236", "Snapshot only")}${metric("Active reservations", "12", "Expiry revalidation required")}${metric("Payment window", "Closed", "Next: Sat 24 Oct, 00:00 UTC", "warning")}</div>` +
    directory(
      ctx,
      "inventory",
      [
        "Product",
        "Weekly fee",
        "Capacity",
        "Allocated",
        "Reserved",
        "Available",
        "Reservation expiry UTC",
        "",
      ],
      [
        ["$10,000", "$9.00", "100", "32", "2", "66"],
        ["$25,000", "$19.00", "100", "56", "5", "39"],
        ["$50,000", "$29.00", "100", "61", "3", "36"],
        ["$100,000", "$49.00", "100", "40", "2", "58"],
        ["$200,000", "$99.00", "50", "13", "0", "37"],
      ].map((r) =>
        record(
          [
            `<strong>${r[0]}</strong><small>One-Step weekly</small>`,
            money(r[1]),
            r[2],
            r[3],
            r[4],
            r[5],
            "24 Oct 00:15",
            op("Inspect allocation", "allocate"),
          ],
          r.join(" "),
          "Current",
        ),
      ),
      "Product capacity",
    ) +
    panel(
      "Sale windows",
      table(
        ["Window", "Opens UTC", "Closes UTC", "Capacity", "State", ""],
        [
          [
            "SW-102",
            "24 Oct 00:00",
            "25 Oct 23:59",
            "450",
            status("Scheduled"),
            op("Edit window", "sale-edit"),
          ],
          [
            "SW-101",
            "17 Oct 00:00",
            "18 Oct 23:59",
            "450",
            status("Closed"),
            badge("Historical", "neutral"),
          ],
          ...windows.map((w) => [
            esc(w.id),
            esc(w.start),
            esc(w.end),
            esc(w.capacity),
            status("Draft"),
            op("Edit window", "sale-edit"),
          ]),
        ],
      ),
    ) +
    panel(
      "Reservation evidence",
      table(
        ["Reservation", "Order", "Product", "Expires UTC", "State"],
        [
          [
            "RS-9831",
            go("BO-2041", "bundle", "BO-2041"),
            "$25K weekly",
            "23 Oct 10:02",
            status("Expired"),
          ],
          ["RS-9840", "BO-2047", "$50K weekly", "24 Oct 00:15", status("Reserved")],
        ],
      ),
    )
  );
}

function coupons(ctx) {
  const s = state(ctx);
  if (s.couponEditor) return couponEditor(ctx);
  return (
    head(
      "Coupon campaigns",
      "Discounts, free grants and settled revenue have distinct evidence.",
      button("Create campaign", "admin-coupon-open", "primary"),
    ) +
    `<div class="stats-row">${metric("Active campaigns", "02", "Upcoming UTC periods")}${metric("Redeemed discounts", "$128.20", "Sample total discount")}${metric("Settled cash", "$1,153.80", "Separate from free grants")}${metric("Free grants", "00", "Super Admin approval required")}</div>` +
    directory(
      ctx,
      "coupons",
      ["Code / campaign", "Discount", "Period UTC", "Restrictions", "Usage", "State", ""],
      [
        [
          "WEEKEND10",
          "Weekend welcome",
          "10%",
          "26 Oct–2 Nov",
          "First purchase · current products",
          "32 / 100",
          "Scheduled",
        ],
        [
          "RETURN5",
          "Returning traders",
          "$5.00 fixed",
          "26 Oct–2 Nov",
          "Renewal · $25K+",
          "12 / 50",
          "Draft",
        ],
        ...(s.coupons || []).map((c) => [
          c.code,
          c.campaign,
          c.discount,
          c.period,
          c.products,
          "0 / " + c.limit,
          "Draft",
        ]),
      ].map((r) =>
        record(
          [
            `<strong class="mono">${esc(r[0])}</strong><small>${esc(r[1])}</small>`,
            esc(r[2]),
            esc(r[3]),
            esc(r[4]),
            esc(r[5]),
            status(r[6]),
            button("Edit campaign", "admin-coupon-open", "ghost", `data-code="${esc(r[0])}"`),
          ],
          r.join(" "),
          r[6],
        ),
      ),
      "Campaign register",
    ) +
    panel(
      "Campaign governance",
      alert(
        "Immutable campaign identity",
        "Code and weekly period cannot be changed after creation. Create a new campaign for another week.",
        "info",
      ) +
        table(
          ["Measure", "Sample value", "Definition"],
          [
            ["Pending reservations", "4", "Discount budget held; not redeemed"],
            ["Redeemed", "44", "Completed redemptions"],
            ["Free grants", "0", "Zero-payment grants; excluded from settled revenue"],
            ["Campaign version", "3", "Concurrent edits must revalidate version"],
          ],
        ),
    )
  );
}
function couponEditor(ctx) {
  const s = state(ctx),
    c = s.couponEditor === "new" ? "" : s.couponEditor;
  return (
    head(
      c ? `Edit ${c}` : "Create coupon campaign",
      "Draft terms and inspect a server-supplied preview before privileged activation.",
      button("Back to campaigns", "admin-coupon-close", "ghost"),
    ) +
    `<form class="stack" data-action="admin-coupon-save"><div class="grid-2">${panel(
      "Campaign identity",
      `<div class="form-grid">${field("Coupon code", "code", "text", c || "", 'required pattern="[A-Z0-9_-]{3,24}" placeholder="WEEKEND10" ' + (c ? "readonly" : ""))}${field("Campaign name", "campaign", "text", c ? "Weekend welcome" : "", "required")}${select(
        "Discount type",
        "discountType",
        [
          ["PERCENTAGE", "Percentage"],
          ["FIXED", "Fixed USD amount"],
        ],
        "PERCENTAGE",
        'data-action="admin-coupon-type"',
      )}${field("Exact discount value", "discountValue", "text", "10", 'inputmode="decimal" required pattern="[0-9]+([.][0-9]{1,8})?"')}</div>${textarea("Description", "description", "Offer for the upcoming weekly window.")}`,
    )}
 ${panel("Eligibility & limits", `${select("Eligible products", "products", ["All current weekly products", "$25K / $50K / $100K / $200K"], "All current weekly products")}${select("Purpose", "purpose", ["First subscription purchase", "Subscription renewal", "Funded unlock"], "First subscription purchase")}<div class="form-grid">${field("Global usage limit", "limit", "number", "100", 'required min="1"')}${field("Discount budget USD", "budget", "text", "500.00", 'inputmode="decimal" required')}</div>${check("First purchase only", "firstPurchase", "checked")}${check("Keep as draft", "draft", "checked")}`)}</div>
 ${panel("UTC validity", `<div class="form-grid">${field("Upcoming Monday UTC period", "period", "date", "2026-10-26", "required " + (c ? "readonly" : ""))}${field("Starts at UTC", "start", "datetime-local", "2026-10-24T00:00", "required")}${field("Expires at UTC", "end", "datetime-local", "2026-10-26T00:00", "required")}</div>`)}
 ${panel(
   "Price preview",
   button("Request sample preview", "admin-coupon-preview", "secondary") +
     `<div class="admin-preview" id="admin-coupon-preview">${
       s.couponPreview
         ? table(
             ["Tier", "Base", "Discount", "Final"],
             [
               ["$25K", "$19.00", "$1.90", "$17.10"],
               ["$50K", "$29.00", "$2.90", "$26.10"],
             ],
           ) +
           `<p class="small muted">Fixed illustrative 10% scenario. Production preview comes from /coupons/estimate; no financial browser calculation.</p>`
         : alert(
             "Preview not requested",
             "Exact prices must come from the server. This prototype offers a labelled fixed sample scenario.",
             "info",
           )
     }</div>`,
 )}
 ${panel("Review & save", textarea("Audit reason", "reason", "", 'required minlength="3"') + alert("Activation is a separate approval", "A zero-payment campaign needs Super Admin approval and scoped fresh authorization. This form only saves a local sample draft.", "warning") + formButton("Save sample draft"))}</form>`
  );
}

function bundles(ctx) {
  const s = state(ctx);
  return (
    head(
      "Bundle orders",
      "Inspect purchased line items, incoming payments and fulfillment together.",
    ) +
    directory(
      ctx,
      "bundles",
      ["Order", "Trader", "Purchased items", "Total USD", "Payment", "Fulfillment", ""],
      [
        [
          "BO-2041",
          "Maya Chen",
          "$25K One-Step × 1",
          "$19.00",
          "PAY-7832",
          s.fulfillment || "Allocation review",
        ],
        ["BO-2038", "Elliot Park", "$50K One-Step × 2", "$58.00", "PAY-7814", "Pending settlement"],
        ["BO-2030", "Daniel Silva", "$100K One-Step × 1", "$49.00", "PAY-7799", "Complete"],
        ["BO-2024", "Noor Haddad", "$10K One-Step × 3", "$27.00", "PAY-7782", "Expired"],
      ].map((r) =>
        record(
          [
            go(r[0], "bundle", r[0]),
            r[1],
            r[2],
            money(r[3]),
            go(r[4], "payment", r[4]),
            status(r[5]),
            go("Order detail", "bundle", r[0]),
          ],
          r.join(" "),
          r[5],
        ),
      ),
      "Purchased orders",
    )
  );
}
function bundle(ctx) {
  const s = state(ctx);
  if (ctx.detail && ctx.detail !== "BO-2041") {
    const other = {
      "BO-2038": ["Elliot Park", "$50K One-Step × 2", "$58.00", "PAY-7814", "Pending settlement"],
      "BO-2030": ["Daniel Silva", "$100K One-Step × 1", "$49.00", "PAY-7799", "Complete"],
      "BO-2024": ["Noor Haddad", "$10K One-Step × 3", "$27.00", "PAY-7782", "Expired"],
    }[ctx.detail];
    return readOnlyDetail(
      ctx.detail,
      "Secondary purchased order · own financial summary.",
      [
        ["Trader", other ? other[0] : "Unavailable"],
        ["Purchased items", other ? other[1] : "Unavailable"],
        ["Total", other ? money(other[2]) : "Unavailable"],
        ["Payment", other ? go(other[3], "payment", other[3]) : "Unavailable"],
        ["Fulfillment", other ? status(other[4]) : badge("Unknown", "warning")],
      ],
      [
        [
          "Purchased line evidence",
          "Detailed immutable product version and discount breakdown are unavailable for this fixture.",
        ],
        [
          "Inventory & fulfillment",
          "No secondary reservation or allocation fixture is supplied. Allocation controls remain unavailable.",
        ],
        ["Event history & audit", "No primary order history is reused."],
      ],
      go("Bundle orders", "bundles"),
    );
  }
  return (
    head(
      ctx.detail || "BO-2041",
      "Bundle fulfillment investigation · preserve purchased terms and payment provenance.",
      go("All orders", "bundles"),
    ) +
    `<div class="grid-2">${facts("Order summary", [
      ["Trader", go("Maya Chen · PV-1042", "trader", "PV-1042")],
      ["Total", money("$19.00 USD")],
      ["Payment", go("PAY-7832", "payment", "PAY-7832")],
      ["Payment state", status(ctx.state.paymentStatus)],
      ["Fulfillment", status(s.fulfillment || "Inventory review")],
      ["Created", "23 Oct 09:42 UTC"],
    ])}${facts("Allocation evidence", [
      ["Product", "Current $25K One-Step weekly"],
      ["Reservation", "RS-9831 · expired"],
      ["Allocation", "Not assigned in sample"],
      ["Available capacity", "39 slots · stale sample snapshot"],
      ["Required checks", "Settlement, capacity, order version"],
      ["Replay key", "demo-allocation-2041"],
    ])}</div>` +
    panel(
      "Purchased items",
      table(
        [
          "Line",
          "Product / version",
          "Qty",
          "Exact unit price",
          "Discount",
          "Line total",
          "Fulfillment",
        ],
        [
          [
            "1",
            "$25K weekly · v3",
            "1",
            money("$19.00"),
            money("$0.00"),
            money("$19.00"),
            status(s.fulfillment || "Pending"),
          ],
        ],
      ),
    ) +
    panel(
      "Manual intervention",
      alert(
        "Allocation is not payment confirmation",
        "A late confirmed payment may need transactional allocation. Re-check inventory and retain historical reservation evidence.",
        "warning",
      ) + op("Review transactional allocation", "allocate"),
    ) +
    panel(
      "Order event history",
      timeline([
        ["23 Oct 10:02 UTC", "Reservation expired", "History retained; do not fabricate capacity"],
        ["23 Oct 09:45 UTC", "Provider observed payment", "No confirmed settlement yet"],
        ["23 Oct 09:42 UTC", "Checkout created", "Product version and exact price captured"],
      ]),
    )
  );
}

function analytics(ctx) {
  const s = state(ctx),
    domain = s.analyticsDomain || "Sales";
  const domains = ["Users", "Sales", "Evaluation", "Funded", "Payouts", "Affiliates", "Coupons"];
  const series = {
    Users: [22, 31, 40, 47, 46],
    Evaluation: [3, 4, 5, 7, 5],
    Funded: [1, 2, 0, 3, 1],
    Payouts: [500, 750, 1000, 1250, 750],
    Affiliates: [68, 95, 124, 181, 216],
    Coupons: [6, 7, 11, 12, 8],
  };
  const units = {
    Users: "new traders",
    Evaluation: "approval decisions",
    Funded: "new activations",
    Payouts: "PAID gross USD",
    Affiliates: "commissions USD",
    Coupons: "redemptions",
  };
  const daily =
    domain === "Sales"
      ? salesSeries
      : series[domain].map((v, i) => ({
          label: 19 + i + " Oct",
          value: v,
          text: ["Payouts", "Affiliates"].includes(domain)
            ? "$" + v + ".00"
            : v + " " + units[domain],
        }));
  const high = { Users: 60, Evaluation: 9, Funded: 3, Payouts: 1500, Affiliates: 240, Coupons: 15 }[
    domain
  ];
  const graphOptions =
    domain === "Sales"
      ? salesChart
      : {
          data: daily,
          bounds: [0, high],
          axisLabels: [String(high), String((high * 2) / 3), String(high / 3), "0"],
          dates: ["19 Oct", "20 Oct", "22 Oct", "23 Oct"],
        };
  return (
    head(
      "Business analytics",
      "Exact illustrative values stay beside their definitions, exclusions and durable source.",
      button("Export sample CSV", "admin-export", "secondary"),
    ) +
    `<form class="table-tools" data-action="admin-analytics-filter">${field("From UTC", "from", "date", s.analyticsFrom || "2026-10-19")}${field("To UTC", "to", "date", s.analyticsTo || "2026-10-25")}${select("Metric domain", "domain", domains, domain)}${formButton("Apply period")}</form>` +
    `<div class="stats-row">${metric("Confirmed sales", "$12,846.00", "Gross settled incoming payments")}${metric("New traders", "186", "Registered identities in period")}${metric("Qualification decisions", "24", "Not automatic funded activations")}${metric("PAID payout evidence", "$4,250.00", "Recorded external settlement")}</div>` +
    `<div class="grid-2">${panel(`${domain} · daily series`, chart("bars", { ...graphOptions, label: `Illustrative ${domain === "Sales" ? "settled sales" : units[domain]} · 19–23 Oct UTC`, height: 230 }) + go("Exact metric evidence", "metric", "settled-sales"))}${panel(
      "Evaluation progression",
      chart("distribution", {
        label: "Sample evaluation lifecycle counts",
        height: 230,
        data: [
          { label: "Active", value: 426, text: "426 accounts" },
          { label: "Pending review", value: 7, text: "7 accounts" },
          { label: "Approved", value: 24, text: "24 accounts" },
          { label: "Failed", value: 83, text: "83 accounts" },
        ],
        bounds: [0, 450],
        axisLabels: ["450 accounts", "300 accounts", "150 accounts", "0"],
        dates: ["Active", "Pending", "Approved", "Failed"],
      }) +
        table(
          ["Lifecycle", "Sample count"],
          [
            ["Active", "426"],
            ["Pending review", "7"],
            ["Approved", "24"],
            ["Failed", "83"],
          ],
        ),
    )}</div>` +
    panel(
      `${domain} metric ledger`,
      table(
        ["Metric", "Exact sample value", "Source / exclusion", "Freshness UTC", ""],
        [
          [
            "Settled challenge sales",
            money("$12,846.00"),
            "CONFIRMED incoming payments; excludes grants",
            "23 Oct 10:20",
            go("Inspect definition", "metric", "settled-sales"),
          ],
          [
            "Evaluation approvals",
            "24",
            "Admin decisions; excludes held/rejected",
            "23 Oct 10:20",
            go("Inspect definition", "metric", "evaluation-approvals"),
          ],
          [
            "Funded active accounts",
            "84",
            "Durable funded lifecycle; excludes pending",
            "23 Oct 10:20",
            go("Inspect definition", "metric", "funded-active"),
          ],
          [
            "Payout PAID gross",
            money("$4,250.00"),
            "Durable PAID records only",
            "23 Oct 10:20",
            go("Inspect definition", "metric", "payout-paid"),
          ],
          [
            "Affiliate commissions",
            money("$684.00"),
            "Settled attribution; no projected revenue",
            "23 Oct 10:20",
            go("Inspect definition", "metric", "affiliate-commission"),
          ],
          [
            "Coupon free grants",
            "0",
            "Separate zero-payment count",
            "23 Oct 10:20",
            go("Inspect definition", "metric", "coupon-grants"),
          ],
        ],
      ),
    ) +
    alert(
      "Missing data remains visible",
      "Realtime Engine exposure and external transfer reconciliation are not observed in this standalone artifact. Charts are illustrative, not independent business evidence.",
      "info",
    )
  );
}
function metricDetail(ctx) {
  const id = ctx.detail || "settled-sales",
    defs = {
      "settled-sales": [
        "Settled challenge sales",
        "$12,846.00",
        "SUM(expected_usd_amount) for qualifying CONFIRMED incoming purchases",
        "Invoice creation, awaiting payment, grants, expired and failed invoices",
        "Commerce payment ledger",
      ],
      "evaluation-approvals": [
        "Evaluation approvals",
        "24",
        "COUNT of authoritative APPROVE qualification decisions in period",
        "Target hits without a decision, holds and rejections",
        "Challenge review decision ledger",
      ],
      "funded-active": [
        "Active funded accounts",
        "84",
        "COUNT of funded instances with active lifecycle at snapshot",
        "Activation-pending, failed and inactive instances",
        "Funded account instances",
      ],
      "payout-paid": [
        "PAID payout gross",
        "$4,250.00",
        "SUM of gross amount for durable PAID settlement records",
        "Requested, approved or processing payouts",
        "Payout settlement records",
      ],
      "affiliate-commission": [
        "Affiliate commissions",
        "$684.00",
        "Settled commission amounts returned by attribution service",
        "Unsettled invoice projections and grants",
        "Affiliate commission ledger",
      ],
      "coupon-grants": [
        "Coupon free grants",
        "0",
        "COUNT of approved zero-payment grant redemptions",
        "Actual incoming settled revenue",
        "Coupon redemptions",
      ],
    },
    d = defs[id] || defs["settled-sales"];
  return (
    head(
      d[0],
      "Metric evidence · authoritative shape, illustrative values · UTC period.",
      go("Back to analytics", "analytics"),
    ) +
    `<div class="admin-metric-hero"><span class="admin-eyebrow">EXACT SAMPLE VALUE</span><strong class="mono">${d[1]}</strong><span class="muted">19 Oct 2026, 00:00 UTC → 26 Oct 2026, 00:00 UTC</span></div>` +
    `<div class="grid-2">${facts("Definition & calculation", [
      ["Metric key", money(id)],
      ["Definition", d[0]],
      ["Formula", esc(d[2])],
      ["Exclusions", esc(d[3])],
      ["Durable source", d[4]],
      ["Freshness", "23 Oct 2026, 10:20 UTC"],
      ["Evidence classification", badge("Illustrative fixture", "neutral")],
    ])}${panel(
      "Daily evidence",
      table(
        ["UTC day", "Exact sample amount", "Source rows"],
        [
          ["19 Oct", "$1,904.00", "62"],
          ["20 Oct", "$2,342.00", "78"],
          ["21 Oct", "$2,890.00", "94"],
          ["22 Oct", "$3,240.00", "102"],
          ["23 Oct", "$2,470.00", "80"],
        ],
      ) +
        `<p class="small muted">Daily sample amounts correspond to settled-sales only. Other metrics require their own source-returned daily series; unavailable here.</p>`,
    )}</div>` +
    panel(
      "Related measures & context",
      table(
        ["Related measure", "Evidence boundary", ""],
        [
          ["Weekly tier sales", "Current products only", go("Tier comparison", "tiers")],
          [
            "Settlement state",
            "Provider observations are distinct",
            go("Incoming ledger", "payments"),
          ],
          [
            "Trading symbol context",
            "No symbol dimension in this monetary measure",
            badge("Not applicable", "neutral"),
          ],
        ],
      ),
    )
  );
}
function tiers(ctx) {
  return (
    head(
      "Weekly tier analytics",
      "The five current live-sale tiers. Historical retired products remain outside this catalog.",
    ) +
    panel(
      "Current weekly product comparison",
      table(
        [
          "Account tier",
          "Weekly fee",
          "Sales",
          "Active evals",
          "Approved",
          "Failed",
          "Billing active / locked",
          "Settled cash",
        ],
        [
          ["$10,000", "$9.00", "144", "126", "7", "11", "118 / 8", "$1,296.00"],
          ["$25,000", "$19.00", "186", "154", "12", "20", "142 / 12", "$3,534.00"],
          ["$50,000", "$29.00", "92", "75", "5", "12", "71 / 4", "$2,668.00"],
          ["$100,000", "$49.00", "58", "46", "4", "8", "40 / 6", "$2,842.00"],
          ["$200,000", "$99.00", "24", "21", "1", "2", "19 / 2", "$2,376.00"],
        ].map((r) => r.map(money)),
      ),
    ) +
    `<div class="grid-2">${panel(
      "Sample sales mix",
      chart("bars", {
        label: "Illustrative current weekly tier sales counts",
        height: 230,
        data: [
          { label: "$10K", value: 144, text: "144 sales" },
          { label: "$25K", value: 186, text: "186 sales" },
          { label: "$50K", value: 92, text: "92 sales" },
          { label: "$100K", value: 58, text: "58 sales" },
          { label: "$200K", value: 24, text: "24 sales" },
        ],
        bounds: [0, 210],
        axisLabels: ["210 sales", "140 sales", "70 sales", "0"],
        dates: ["$10K", "$25K", "$100K", "$200K"],
      }),
    )}${facts("Policy context", [
      ["Model", "One-Step weekly evaluation"],
      ["Target", "12%"],
      ["Daily allowance", "2%"],
      ["Maximum drawdown", "4% trailing"],
      ["Consistency", "≤35%, inclusive"],
      ["Duration", "Unlimited with valid weekly entitlement"],
      ["Catalog authority", "Server catalog; table is illustrative"],
    ])}</div>` +
    alert(
      "Aggregation boundary",
      "Tier totals are independent sample fixtures, not a reconciliation of the overview week. Production comparisons must use aligned UTC periods and exact server aggregates.",
      "info",
    )
  );
}

function health(ctx) {
  const s = state(ctx);
  return (
    head(
      "System health",
      "Readiness is a conclusion supported by observations. Missing evidence stays unknown.",
      button("Refresh sample observations", "admin-health-refresh", "secondary"),
    ) +
    alert(
      "Overall readiness: UNKNOWN",
      "This offline prototype has no API, database, Engine, provider or Worker connection. Sample backlog figures do not establish runtime health.",
      "warning",
    ) +
    `<div class="stats-row">${metric("System readiness", "Unknown", "No live probes", "warning")}${metric("Last sample fixture", "10:24 UTC", "23 Oct 2026 · fixed sample")}${metric("Pending payment samples", "02", "Historical queue illustration")}${metric("Critical unresolved samples", "01", "Friday execution uncertainty", "warning")}</div>` +
    panel(
      "Dependency evidence matrix",
      table(
        ["Dependency", "Readiness", "Latest observation", "Evidence required", ""],
        [
          [
            "Admin API",
            badge("Unknown", "warning"),
            "No request made",
            "Authenticated readiness response",
            button(
              "Inspect evidence",
              "admin-health-detail",
              "ghost",
              'data-dependency="Admin API"',
            ),
          ],
          [
            "PostgreSQL",
            badge("Unknown", "warning"),
            "Not connected",
            "Dependency probe and pool observation",
            button(
              "Inspect evidence",
              "admin-health-detail",
              "ghost",
              'data-dependency="PostgreSQL"',
            ),
          ],
          [
            "Engine / market data",
            badge("Unknown", "warning"),
            "No quote feed",
            "Account readiness, quote freshness, reconciliation",
            button(
              "Inspect evidence",
              "admin-health-detail",
              "ghost",
              'data-dependency="Engine / market data"',
            ),
          ],
          [
            "Plisio",
            badge("Unknown", "warning"),
            "No provider call",
            "Provider diagnostics; payment status independently",
            button("Inspect evidence", "admin-health-detail", "ghost", 'data-dependency="Plisio"'),
          ],
          [
            "Worker",
            badge("Unknown", "warning"),
            "No heartbeat",
            "Job activity, backlog and recovery evidence",
            button("Inspect evidence", "admin-health-detail", "ghost", 'data-dependency="Worker"'),
          ],
        ],
      ),
    ) +
    `<div class="grid-2">${panel(
      "Queue & reconciliation evidence",
      table(
        ["Queue", "Sample backlog", "Outcome evidence"],
        [
          ["Payment reconciliation", "2", "Latest attempt unavailable"],
          ["Friday closes", "1", "1 uncertain position close"],
          ["Competition reconciliation", "1", "Critical sample issue open"],
          ["Funded activation", "1", "KYC / capacity pending"],
        ],
      ),
      go("Friday operations", "billing"),
    )}${panel(
      "Incident evidence",
      timeline([
        [
          "23 Oct 10:20 UTC",
          "PAY-7832 provider unavailable",
          "Settlement outcome remains unconfirmed",
        ],
        [
          "23 Oct 10:10 UTC",
          "Friday close outcome uncertain",
          "Inspect position authority before retry",
        ],
        [
          "23 Oct 09:58 UTC",
          "Competition reconciliation unresolved",
          "Do not finalize with critical evidence gaps",
        ],
      ]),
      go("Competition investigation", "competition", "CP-2026-10"),
    )}</div>` +
    (s.healthRefresh
      ? alert(
          "Sample evidence reloaded",
          "The same offline fixture was re-rendered. No live dependency was probed.",
          "info",
        )
      : "")
  );
}

function news(ctx) {
  const s = state(ctx),
    events = s.newsEvents || [
      {
        time: "2026-10-29T12:30",
        currency: "USD",
        name: "Illustrative high-impact event",
        impact: "HIGH",
      },
    ];
  return (
    head(
      "News calendar",
      "Manual Monday-to-Monday UTC publication · funded restriction [T−3m, T+3m).",
      op("Create weekly draft", "news-draft", "primary"),
    ) +
    `<form class="table-tools" data-action="admin-news-week">${field("Week starting Monday UTC", "week", "date", s.newsWeek || "2026-10-26")}${formButton("Open week")}</form>` +
    `<div class="admin-action-band"><div>${status(s.newsStatus)}<span class="small muted">26 Oct 00:00 → 2 Nov 00:00 UTC · draft version ${s.newsVersion}</span></div><div class="row">${button("Add event", "admin-news-add", "secondary")}${op("Review & publish", "news-publish", "primary")}</div></div>` +
    `<div class="grid-2">${panel("Weekly draft", events.map((e, i) => `<div class="admin-news-event"><div class="admin-date-tile"><strong>${esc(e.time.slice(8, 10))}</strong><span>OCT · UTC</span></div><div><strong>${esc(e.name)}</strong><p class="muted small">${esc(e.currency)} · ${esc(e.time.replace("T", " "))} UTC · ${esc(e.impact)}</p><span class="small warning">Funded preview: ${i === 0 ? "12:27 ≤ time < 12:33 UTC" : "exact [T−3m,T+3m) from server"}</span></div>${badge(e.impact, "warning")}</div>`).join("") + `<div class="divider"></div><p class="small muted">Events are invented sample entries, not a real economic calendar. Exact published times must be manually authorized.</p>`)}${panel(
      "Policy preview",
      signal("Evaluation trading", "News permitted", "info") +
        signal("Funded trading", "3-minute pre / post restriction", "warning") +
        kv([
          ["Interval semantics", "Start inclusive · end exclusive"],
          ["Disciplinary strikes", "No news disciplinary strikes"],
          ["Missing weekly publication", "Does not itself block otherwise eligible trading"],
          ["Admin unlock", "Does not bypass funded news guard"],
        ]),
    )}</div>` +
    panel(
      "Publication controls",
      alert(
        "Review then confirm publication",
        "Source supports a one-person review/confirmation and scoped reauthentication. It does not require an invented second approver for this calendar.",
        "info",
      ) +
        `<div class="row">${op("Publish reviewed draft", "news-publish")}${op("Correct / cancel event", "news-correct")}</div>`,
    ) +
    panel(
      "Immutable history",
      timeline([
        [
          "23 Oct 10:24 UTC",
          `Draft v${s.newsVersion} · ${s.newsStatus}`,
          "Local fixture only; no real restriction published",
        ],
        ["20 Oct 13:20 UTC", "Previous week published", "Sample publication v2 retained"],
        ["20 Oct 12:50 UTC", "Draft reviewed", "Sample diff and exact UTC times inspected"],
      ]),
    )
  );
}

function competitions(ctx) {
  const s = state(ctx);
  return (
    head(
      "Competition operations",
      "Lifecycle, ranking evidence and reward fulfillment in one traceable workspace.",
      op("Create competition draft", "competition-create", "primary"),
    ) +
    directory(
      ctx,
      "competitions",
      ["Competition", "Lifecycle", "Registration UTC", "Capacity", "Ranking / issues", ""],
      [
        [
          "CP-2026-10",
          "October precision cup",
          s.competitionStatus,
          "24 Oct–26 Oct",
          "84 / 100",
          "Rank v12 · 1 open incident",
        ],
        [
          "CP-2026-09",
          "September precision cup",
          "COMPLETED",
          "21 Sep–23 Sep",
          "100 / 100",
          "Final rank validated",
        ],
        ...(s.competitions || []).map((v) => [
          v.id,
          v.title,
          "DRAFT",
          v.start + " UTC",
          "0 / " + v.capacity,
          "Not started",
        ]),
      ].map((r) =>
        record(
          [
            `<strong>${esc(r[1])}</strong><small class="mono">${esc(r[0])}</small>`,
            status(r[2].replaceAll("_", " ")),
            esc(r[3]),
            esc(r[4]),
            esc(r[5]),
            go("Operations", "competition", r[0]),
          ],
          r.join(" "),
          r[2],
        ),
      ),
      "Competition register",
    ) +
    panel(
      "Lifecycle guardrails",
      `<div class="admin-lifecycle">${["DRAFT", "REGISTRATION OPEN", "STARTING", "LIVE", "ENDING", "RECONCILING", "FINALIZED", "COMPLETED"].map((v) => `<span>${v}</span>`).join("")}</div><p class="small muted">Every transition remains backend validated. Critical reconciliation incidents and unsettled real entries can prevent finalization.</p>`,
    )
  );
}
function competition(ctx) {
  const s = state(ctx),
    st = s.competitionStatus;
  if (ctx.detail && ctx.detail !== "CP-2026-10")
    return readOnlyDetail(
      ctx.detail,
      ctx.detail === "CP-2026-09"
        ? "September precision cup · completed secondary competition."
        : "Competition evidence unavailable.",
      [
        [
          "Competition",
          ctx.detail === "CP-2026-09" ? "September precision cup" : money(ctx.detail),
        ],
        [
          "Lifecycle",
          ctx.detail === "CP-2026-09" ? status("Completed") : badge("Unknown", "warning"),
        ],
        ["Capacity", ctx.detail === "CP-2026-09" ? "100 / 100" : "Unavailable"],
        [
          "Ranking",
          ctx.detail === "CP-2026-09" ? "Final rank validated · sample summary" : "Unavailable",
        ],
      ],
      [
        [
          "Schedule & rules",
          "Own immutable rule and schedule details are unavailable in this fixture.",
        ],
        ["Participants & scoring", "No October participant or rank evidence is inherited."],
        [
          "Reconciliation & reward fulfillment",
          "No own-record detailed incident or award fixture is supplied. Lifecycle mutations remain unavailable.",
        ],
      ],
      go("Competitions", "competitions"),
    );
  const lifecycle =
    st === "DRAFT"
      ? ["Open registration", "competition-register"]
      : st === "REGISTRATION_OPEN"
        ? ["Start competition", "competition-start"]
        : st === "LIVE"
          ? ["End competition", "competition-end"]
          : st === "RECONCILING"
            ? ["Review finalization", "competition-finalize"]
            : ["Inspect rewards", "competition-rewards"];
  return (
    head(
      "October precision cup",
      `${ctx.detail || "CP-2026-10"} · Scoring and lifecycle evidence · sample contest.`,
      go("All competitions", "competitions"),
    ) +
    `<div class="admin-action-band"><div>${status(st.replaceAll("_", " "))}<span class="small muted">Version 8 · rule v3 · rank v12</span></div><div class="row">${op(lifecycle[0], lifecycle[1], "primary")}${op("Cancel competition", "competition-cancel", "danger")}</div></div>` +
    `<div class="stats-row">${metric("Registered / capacity", "84 / 100", "Sample participants")}${metric("Rank version", "12", "Calculated 23 Oct 10:15 UTC")}${metric("Open incidents", "01", "Critical reconciliation blocker", "warning")}${metric("Reward fulfillment", "Not eligible", "Finalization incomplete")}</div>` +
    `<div class="grid-2">${facts("Schedule & rules", [
      ["Registration opens", "24 Oct 2026, 00:00 UTC"],
      ["Registration closes", "26 Oct 2026, 00:00 UTC"],
      ["Scheduled start", "26 Oct 2026, 09:00 UTC"],
      ["Duration", "7 days"],
      ["Scoring", "Source-returned ranking rules v3"],
      ["Eligibility", "Server snapshot; no rank editing from this view"],
    ])}${panel("Finalization evidence", signal("Real entries settled", "Unverified", "warning") + signal("Critical incidents", "1 open", "negative") + signal("Final rank validation", "Pending", "warning") + signal("Reward allocations", "Not released", "neutral") + alert("Finalization remains blocked", "The sample contains a critical reconciliation issue. Closing the calendar does not prove settlement.", "warning"))}</div>` +
    panel(
      "Participants & ranking",
      table(
        ["Rank", "Entry / alias", "Score", "Equity", "Max drawdown", "Status", ""],
        [
          [
            "1",
            "CE-881 · NorthStar",
            "8.42%",
            "$10,842.00",
            "1.20%",
            status("Active"),
            go("Inspect account", "account", "CP-A-881"),
          ],
          [
            "2",
            "CE-872 · Driftline",
            "7.96%",
            "$10,796.00",
            "1.40%",
            status("Active"),
            go("Inspect account", "account", "CP-A-872"),
          ],
          [
            "—",
            "CE-860 · Atlas",
            "—",
            "Unknown",
            "Unknown",
            status("Reconciliation issue"),
            op("Inspect incident", "competition-incident"),
          ],
        ],
      ),
    ) +
    `<div class="grid-2">${panel("Reconciliation incidents", table(["Issue", "Entry", "Severity", "Evidence"], [["RI-204", "CE-860", badge("Critical", "negative"), "Final equity snapshot missing"]]), op("Review reconciliation", "competition-incident"))}${panel(
      "Rewards & fulfillment",
      table(
        ["Placement", "Configured reward", "Award state"],
        [
          ["1", "Purchased-rule reward from server config", status("Not allocated")],
          ["2–3", "Configured evaluation reward", status("Not allocated")],
        ],
      ) +
        `<p class="small muted">No invented cash prize transfer. Reward configuration and durable award fulfillment stay authoritative.</p>`,
    )}</div>`
  );
}

function admins(ctx) {
  const s = state(ctx);
  return (
    head(
      "Admin identities",
      "Least-privilege access, fresh authorization and reviewable changes.",
      op("Invite administrator", "admin-invite", "primary"),
    ) +
    directory(
      ctx,
      "admins",
      ["Admin", "Role", "Status", "Permission scope", "Security", "Last active UTC", ""],
      [
        [
          "Alex Morgan",
          "SUPER_ADMIN",
          "Active",
          "Operations / reviews",
          "TOTP enrolled",
          "23 Oct 10:24",
        ],
        [
          "Sam Rivera",
          "SUPER_ADMIN",
          "Active",
          "Role-derived authority",
          "TOTP enrolled",
          "23 Oct 09:58",
        ],
        ["Taylor Brooks", "ADMIN", "Invited", "Read-only insights", "Setup pending", "—"],
        ...(s.adminInvites || []).map((a) => [
          a.name,
          a.role,
          "Invited",
          "Proposed permission set",
          "Setup pending",
          "—",
        ]),
      ].map((r) =>
        record(
          [
            `<strong>${esc(r[0])}</strong><small>${esc(r[0].toLowerCase().replace(" ", "."))}@example.test</small>`,
            esc(r[1]),
            status(r[2]),
            esc(r[3]),
            esc(r[4]),
            esc(r[5]),
            op("Review access", "access-review"),
          ],
          r.join(" "),
          r[2],
        ),
      ),
      "Privileged identity register",
    ) +
    `<div class="grid-2">${panel("Access management", alert("Fresh authorization required", "Invitations, access changes and session revocation use scoped password/TOTP reauthentication in the source application. This prototype accepts no real credentials.", "warning") + `<div class="row">${op("Request access review", "access-review")}${op("Revoke admin sessions", "admin-revoke")}</div>`)}${facts(
      "Role policy",
      [
        ["ADMIN", "Explicit permission list"],
        ["SUPER_ADMIN", "Permissions derive from role"],
        ["Invitation", "Secure single-use setup flow"],
        ["Access review", "Governance record + independent decision"],
        ["Demo actor", "Alex Morgan"],
      ],
    )}</div>` +
    panel(
      "Invitation acceptance preview",
      `<p class="muted">A recipient sets credentials and enrolls an authenticator through a secure invitation, separately from this operations session.</p>${go("Open invitation setup", "invitation")}`,
    )
  );
}
function governance(ctx) {
  const s = state(ctx);
  return (
    head(
      "Governance & approvals",
      "Four eyes for privileged access and balance change requests. Request creation is separate from execution.",
      op("Create access review", "access-review", "primary"),
    ) +
    `<div class="admin-governance-banner"><span class="admin-eyebrow">SEPARATION OF DUTIES</span><h2>A requester cannot approve their own request.</h2><p class="muted">An independent authorized identity reviews the exact proposed payload. Approval does not execute a balance change.</p></div>` +
    panel(
      "Approval requests",
      table(
        ["Request", "Requested change", "Target", "Requester", "State", "Decision authority"],
        [
          [
            "GV-441",
            "ADMIN_ACCESS_REVIEW",
            "Taylor Brooks",
            "Alex Morgan",
            status(s.accessApproval || "Requested"),
            badge("Independent reviewer required", "warning"),
          ],
          [
            "GV-438",
            "FORCE_SET_BALANCE",
            "$26,420.00 → $26,500.00",
            "Sam Rivera",
            status(s.balanceApproval || "Requested"),
            op("Review as Alex Morgan", "governance-decide"),
          ],
          ...(s.governanceRequests || []).map((g) => [
            esc(g.id),
            esc(g.type),
            esc(g.target),
            "Alex Morgan",
            status("Requested"),
            badge("Self approval blocked", "warning"),
          ]),
        ],
      ),
    ) +
    `<div class="grid-2">${facts(
      "Selected request · GV-438",
      [
        ["Action", "FORCE_SET_BALANCE"],
        ["Target", go("PV-25018", "balance")],
        ["Requested balance", money("$26,500.00")],
        ["Requester", "Sam Rivera"],
        ["Reason", "Ledger correction · synthetic reference COR-218"],
        ["Decision actor", "Alex Morgan · independent identity"],
        ["State", status(s.balanceApproval || "Requested")],
      ],
      op("Review independent decision", "governance-decide"),
    )}${panel(
      "Own request · GV-441",
      alert(
        "You cannot decide this request",
        "Alex Morgan created this access request. A different authorized reviewer must make the decision.",
        "warning",
      ) +
        kv([
          ["Proposed role", "ADMIN"],
          ["Proposed permission", "ANALYTICS_READ"],
          ["Target", "Taylor Brooks"],
          ["History", "Request created 23 Oct 10:00 UTC"],
        ]) +
        button("Self approval unavailable", "admin-noop", "secondary", "disabled"),
    )}</div>` +
    panel(
      "Governance history",
      timeline([
        [
          "23 Oct 10:00 UTC",
          "Access review requested",
          "Requester Alex Morgan; self approval denied by design",
        ],
        [
          "22 Oct 16:10 UTC",
          "Balance correction requested",
          "Requester Sam Rivera; pending independent review",
        ],
        ...(s.balanceApproval
          ? [
              [
                "23 Oct 10:24 UTC",
                `Balance request ${s.balanceApproval}`,
                "Decision only; no balance mutation executed",
              ],
            ]
          : []),
      ]),
    )
  );
}

function audit(ctx) {
  const s = state(ctx),
    base = [
      {
        time: "23 Oct 10:04 UTC",
        actor: "Alex Morgan",
        action: "KYC.START_REVIEW",
        target: "KYC-481",
        request: "req-demo-204",
        result: "Recorded",
        reason: "Identity review started",
      },
      {
        time: "23 Oct 09:52 UTC",
        actor: "System",
        action: "PAYMENT.RECONCILE",
        target: "PAY-7832",
        request: "req-demo-198",
        result: "Uncertain",
        reason: "Provider response unavailable",
      },
      {
        time: "22 Oct 12:40 UTC",
        actor: "Sam Rivera",
        action: "ACCOUNT.UNLOCK",
        target: "PV-25018",
        request: "req-demo-128",
        result: "Confirmed",
        reason: "Admin-origin lock released after guard validation",
      },
      {
        time: "22 Oct 11:10 UTC",
        actor: "Sam Rivera",
        action: "ACCOUNT.LOCK",
        target: "PV-25018",
        request: "req-demo-116",
        result: "Confirmed",
        reason: "Ownership review",
      },
      {
        time: "21 Oct 14:20 UTC",
        actor: "Alex Morgan",
        action: "NEWS.DRAFT_SAVE",
        target: "NEWS-2026-43",
        request: "req-demo-094",
        result: "Recorded",
        reason: "Weekly draft captured",
      },
    ];
  const records = [...s.audit, ...base];
  return (
    head(
      "Audit trail",
      "Immutable event evidence · search actor, action, entity or request reference.",
    ) +
    `<form class="table-tools admin-audit-filters" data-action="admin-audit-filter">${field("Actor", "actor", "text", s.auditActor || "", 'placeholder="Any actor"')}${field("Action", "action", "text", s.auditAction || "", 'placeholder="e.g. PAYMENT"')}${field("Entity type", "entityType", "text", s.auditEntityType || "", 'placeholder="e.g. KYC"')}${field("Entity / request ID", "entity", "text", s.auditEntity || "", 'placeholder="PV-25018"')}${field("From UTC", "from", "date", s.auditFrom || "2026-10-19")}${field("To UTC", "to", "date", s.auditTo || "2026-10-25")}${formButton("Filter audit")}</form>` +
    directory(
      ctx,
      "audit",
      ["Timestamp UTC", "Actor", "Action", "Target", "Request ID", "Result", ""],
      records
        .filter(
          (a) =>
            (!s.auditActor || a.actor.toLowerCase().includes(s.auditActor.toLowerCase())) &&
            (!s.auditAction || a.action.toLowerCase().includes(s.auditAction.toLowerCase())) &&
            (!s.auditEntityType ||
              a.action.toLowerCase().includes(s.auditEntityType.toLowerCase())) &&
            (!s.auditEntity ||
              (a.target + " " + a.request).toLowerCase().includes(s.auditEntity.toLowerCase())),
        )
        .map((a, i) =>
          record(
            [
              a.time,
              a.actor,
              `<span class="mono">${esc(a.action)}</span>`,
              esc(a.target),
              `<span class="mono small">${esc(a.request)}</span>`,
              status(a.result),
              button(
                "Inspect record",
                "admin-audit-record",
                "ghost",
                `data-record="${esc(JSON.stringify(a))}"`,
              ),
            ],
            Object.values(a).join(" "),
            a.result,
          ),
        ),
      "Governance evidence",
    ) +
    alert(
      "Prototype audit is ephemeral",
      "These are synthetic fixture events and local interaction entries. Reload resets local changes; nothing is an actual durable audit record.",
      "info",
    )
  );
}

function breakGlass(ctx) {
  const s = state(ctx);
  return (
    head(
      "Break-glass operations",
      "Emergency authority · strict purpose, bounded elevation and an evidence trail.",
    ) +
    `<div class="admin-severe"><div class="admin-severe-icon">!</div><div><span class="admin-eyebrow">EMERGENCY CONTROL PLANE</span><h2>Privileged actions can affect every trading account.</h2><p>Use a documented incident, fresh scoped authorization and an explicit typed confirmation. This local prototype cannot change any runtime.</p></div></div>` +
    `<div class="grid-2">${panel(
      "Emergency elevation",
      kv([
        ["Sample status", status(s.breakGlass ? "Active sample elevation" : "Inactive")],
        ["Scope", "Emergency operational controls"],
        ["Duration", "15 minutes in source; prototype has no real elevation"],
        ["Incident reference", s.incident ? esc(s.incident) : "Not provided"],
        ["Authorization", "Password + authenticator code required in production"],
      ]) +
        op(
          s.breakGlass ? "Review revocation" : "Review activation",
          s.breakGlass ? "break-revoke" : "break-activate",
          "danger",
        ),
    )}
 ${panel(
   "Global new-order halt",
   kv([
     ["Sample new-order state", status(s.halted ? "Halted" : "No sample halt")],
     ["Elevation prerequisite", status(s.breakGlass ? "Sample active" : "Not active")],
     ["Existing positions", "Separate closure / protection obligations"],
     ["Effect", "New-order admission; no implied liquidation"],
   ]) +
     op(
       s.halted ? "Review resume" : "Review global halt",
       s.halted ? "resume" : "halt",
       "danger",
       s.breakGlass ? "" : 'disabled title="Emergency elevation is required"',
     ),
 )}</div>` +
    panel(
      "Emergency evidence",
      timeline([
        ...(s.breakGlassHistory || []).map((v) => [
          "23 Oct 10:24 UTC",
          v,
          "Explicit sample outcome; no live side effects",
        ]),
        [
          "No current incident",
          "No real emergency action recorded",
          "Source authority remains unchanged",
        ],
      ]),
    ) +
    alert(
      "Confirmations are deliberate",
      "Dialogs require an incident reason, a non-secret demo reauthentication acknowledgement and the exact operation phrase. Never enter a real password or authenticator code.",
      "warning",
    )
  );
}
function balance(ctx) {
  const s = state(ctx),
    p = s.balancePreview;
  return (
    head(
      "Balance adjustment",
      "Privileged, audited financial operation · fixed sample correction bound to governance GV-438.",
      go("Governance approvals", "governance"),
    ) +
    alert(
      "Financial integrity boundary",
      "This screen previews a fixed illustrative correction. It does not calculate or mutate any real balance, equity, risk floor or trade history.",
      "negative",
    ) +
    `<div class="admin-main-grid"><div class="stack">${panel(
      "Request a preview",
      `<form class="stack" data-action="admin-balance-preview">${select(
        "Trading account",
        "account",
        [
          ["PV-25018", "PV-25018 · Maya Chen · evaluation"],
          ["PV-F5008", "PV-F5008 · Maya Chen · funded"],
        ],
        "PV-25018",
      )}${field("Current balance · sample USD", "current", "text", "26420.00", "readonly")}${field("Requested target balance · exact USD", "targetBalance", "text", s.balanceTarget || "26500.00", 'required inputmode="decimal" pattern="(0|[1-9][0-9]*)([.][0-9]{1,8})?"')}${textarea("Business reason", "reason", "", 'required minlength="3"')}${field("Supporting reference", "reference", "text", "", 'required placeholder="COR-218"')}${formButton("Inspect sample preview")}</form>`,
    )}
 ${
   p
     ? panel(
         "Before / after · illustrative server preview",
         table(
           ["Measure", "Before", "Requested after", "Evidence"],
           [
             [
               "Balance",
               "$26,420.00",
               money(s.balanceTarget),
               "Fixed GV-438 target; no browser calculation",
             ],
             ["Equity", "$26,512.50", "Unavailable", "Fresh backend preview required"],
             [
               "Daily / trailing floor",
               "Existing durable references",
               "Unavailable",
               "No inferred rule mutation",
             ],
             ["Open positions", "1", "1", "Adjustment never closes positions"],
           ],
         ) +
           alert(
             "Open position acknowledged",
             "A balance change affects financial state while exposure remains. Production must revalidate account version 18, expected balance 26420.00, account PV-25018 and GV-438 target 26500.00.",
             "warning",
           ) +
           `<div class="row">${op("Request independent approval", "balance-request")}${op("Review execution", "balance-execute", "danger")}</div>`,
       )
     : ""
 }</div>
 <aside class="stack">${facts("Execution prerequisites", [
   ["Governance request", "GV-438"],
   ["Independent approval", status(s.balanceApproval || "Requested")],
   ["Emergency elevation", status(s.breakGlass ? "Sample active" : "Inactive")],
   ["Fresh authorization", "Required per operation"],
   ["Expected balance", money("$26,420.00")],
   ["Open exposure", "1 sample position"],
   ["Replay identity", "demo-balance-correction-218"],
 ])}${panel(
   "Evidence trail",
   timeline([
     ["22 Oct 16:10 UTC", "Correction proposed", "Sam Rivera requested $26,500.00"],
     ["23 Oct 10:24 UTC", "Current sample state inspected", "No real operation executed"],
   ]),
 )}</aside></div>`
  );
}

function security(ctx) {
  const s = state(ctx),
    sessions = [
      ["S-104", "Current session", "Desktop browser · London, GB", "23 Oct 10:24 UTC"],
      ["S-088", "Other session", "Tablet browser · London, GB", "22 Oct 18:12 UTC"],
    ].filter((r) => !s.revoked?.includes(r[0]));
  return (
    head(
      "Admin security",
      "Fresh authorization, current session context and controlled revocation.",
      go("Admin login preview", "login"),
    ) +
    `<div class="grid-3">${facts("Your identity", [
      ["Admin", "Alex Morgan"],
      ["Role", badge("SUPER_ADMIN · sample", "info")],
      ["TOTP", "Enrolled · sample state"],
      ["Permission context", "Operations, review, analytics"],
    ])}${facts("Authorization posture", [
      ["Sensitive operations", "Scoped fresh authorization"],
      ["Proof usage", "Single-use where required"],
      ["CSRF", "Backend-protected mutations"],
      ["Prototype credentials", "No live credentials accepted"],
    ])}${panel("Security states", `<div class="stack">${button("Preview authorization denied", "admin-denied", "secondary")}${button("Preview expired session", "admin-expired", "secondary")}${go("Invitation setup", "invitation")}</div>`)}</div>` +
    panel(
      "Active Admin sessions",
      table(
        ["Session", "Device / approximate region", "Last seen UTC", "Action"],
        sessions.map((r) => [
          `${esc(r[0])}<small>${esc(r[1])}</small>`,
          r[2],
          r[3],
          r[0] === "S-104" ? badge("This session", "info") : op("Revoke session", "session-revoke"),
        ]),
      ) + `<div class="divider"></div>${op("Sign out all sessions", "session-all", "danger")}`,
    ) +
    panel(
      "Fresh authorization design",
      `<p class="muted">Production forms request the current password and authenticator code, then obtain a scoped proof. To protect users of this public artifact, dialogs demonstrate that gate with a non-secret acknowledgement. No authentication proof is created.</p>`,
    )
  );
}
function login(ctx) {
  const s = state(ctx);
  return `<div class="admin-auth-wrap"><div class="admin-auth-story"><span class="admin-eyebrow">PROP VENTURAS / OPERATIONS</span><h1>Authority comes<br>with evidence.</h1><p>Secure access to platform operations, financial review and governance.</p><div class="admin-auth-grid"><span>ROLE-BOUND ACCESS</span><span>FRESH AUTHORIZATION</span><span>AUDITED DECISIONS</span></div>${sample}</div><div class="admin-auth-form">${panel(s.loginStep ? "Additional authentication" : "Admin access", `<p class="muted small">Standalone interaction preview. Do not enter any real credentials.</p><form class="stack" data-action="admin-login">${s.loginStep ? alert("Authenticator step", "Production requires a six-digit authenticator code. Choose a sample outcome here; no code is collected.", "info") + select("Demo authentication result", "authResult", ["Verified", "Invalid code", "Session expired"], "Verified") : field("Work email · sample only", "email", "email", "jordan.lee@example.test", "required") + field("Non-secret demo phrase", "demoPhrase", "text", "", 'required placeholder="Type DEMO ACCESS" autocomplete="off"')}${formButton(s.loginStep ? "Continue sample session" : "Continue to authentication")}</form><div class="divider"></div>${go("Invitation setup", "invitation")}${go("Return to operations", "overview")}`)}</div></div>`;
}
function invitation(ctx) {
  return `<div class="admin-auth-wrap"><div class="admin-auth-story"><span class="admin-eyebrow">PROP VENTURAS / PRIVILEGED IDENTITY</span><h1>Your access.<br>Clearly defined.</h1><p>Review your proposed role and complete secure setup using a single-use invitation.</p>${sample}</div><div class="admin-auth-form">${panel(
    "Accept administrator invitation",
    kv([
      ["Invited identity", "taylor.brooks@example.test"],
      ["Proposed role", "ADMIN"],
      ["Permissions", "ANALYTICS_READ"],
      ["Invited by", "Alex Morgan"],
      ["Expiry", "26 Oct 2026, 10:00 UTC · sample"],
    ]) +
      `<form class="stack" data-action="admin-invitation">${check("I understand the proposed role and permissions", "role", "required")}${check("Preview password setup (12+ characters in production)", "passwordSetup", "required")}${check("Preview authenticator enrollment", "totpSetup", "required")}${field("Non-secret demo confirmation", "confirm", "text", "", 'required placeholder="Type ACCEPT DEMO"')}${formButton("Complete sample setup")}</form><p class="small muted">No invitation token, password, QR secret or authenticator code is included or accepted.</p>`,
    go("Admin login", "login"),
  )}</div></div>`;
}

export function render(ctx) {
  const s = state(ctx),
    pages = {
      overview,
      traders,
      trader,
      accounts,
      account,
      payments,
      payment,
      reviews,
      review,
      kyc,
      "kyc-case": kycCase,
      funded,
      payouts,
      billing,
      inventory,
      coupons,
      bundles,
      bundle,
      analytics,
      metric: metricDetail,
      tiers,
      health,
      news,
      competitions,
      competition,
      admins,
      governance,
      audit,
      "break-glass": breakGlass,
      balance,
      security,
      login,
      invitation,
    };
  return `<div class="admin-workspace">${notice(s)}${(pages[ctx.page] || overview)(ctx)}</div>`;
}

const specs = {
  lock: {
    title: "Lock trading account",
    key: "lock",
    target: "PV-25018",
    text: "Blocks account admission under Admin authority. Positions, orders, balances and history remain intact. The backend must revalidate permissions and account version.",
    permission: "ACCOUNT_OPERATIONS_MANAGE",
    confirm: "LOCK ACCOUNT",
  },
  unlock: {
    title: "Unlock Admin-origin lock",
    target: "PV-25018",
    text: "Only an Admin-origin lock may be released. Billing, breach, lifecycle and funded-news guards can still prevent trading.",
    permission: "ACCOUNT_OPERATIONS_MANAGE",
    confirm: "UNLOCK ACCOUNT",
  },
  reconcile: {
    title: "Reconcile payment evidence",
    target: "PAY-7832",
    text: "Fetch provider evidence and compare durable invoice-family records. A successful reconciliation request does not itself prove confirmed settlement.",
    permission: "PAYMENTS_REVIEW",
    extra: "reconcile",
  },
  "manual-review": {
    title: "Retain manual review",
    target: "PAY-7832",
    text: "Keep this payment under investigation with an auditable review reason. Do not mark paid from a provider observation alone.",
    permission: "PAYMENTS_REVIEW",
  },
  "retry-fulfill": {
    title: "Retry confirmed-payment fulfillment",
    target: "PAY-7832",
    text: "Requires CONFIRMED settlement, an eligible unfulfilled checkout and current inventory. Preserve idempotency and inspect durable evidence before retry.",
    permission: "PAYMENTS_REVIEW",
    guard: "confirmed",
  },
  allocate: {
    title: "Review transactional inventory allocation",
    target: "BO-2041",
    text: "Check confirmed payment and fresh available inventory in the same authorized transaction. An expired reservation is not a capacity promise.",
    permission: "INVENTORY_MANAGE",
    guard: "confirmed",
    extra: "allocate",
  },
  "review-approve": {
    title: "Approve qualification",
    target: "EV-8061",
    text: "Record approval against the captured qualification snapshot. KYC and funded activation remain separate backend gates.",
    permission: "CHALLENGE_REVIEW_DECIDE",
    extra: "review",
  },
  "review-hold": {
    title: "Hold qualification review",
    target: "EV-8061",
    text: "Keep the attempt under review and state exactly which evidence is missing.",
    permission: "CHALLENGE_REVIEW_DECIDE",
    extra: "review",
  },
  "review-reject": {
    title: "Reject qualification",
    target: "EV-8061",
    text: "Record the reason against immutable purchased rules and retained evidence. This is a serious review decision.",
    permission: "CHALLENGE_REVIEW_DECIDE",
    extra: "review",
    confirm: "REJECT QUALIFICATION",
  },
  "kyc-start": {
    title: "Start identity review",
    target: "KYC-481",
    text: "Move a submitted case into review using the expected version. No identity decision is made yet.",
    permission: "KYC_REVIEW",
  },
  "kyc-approve": {
    title: "Approve identity case",
    target: "KYC-481",
    text: "Record a version-bound decision after protected-document review. Internal findings remain separate from customer-safe copy.",
    permission: "KYC_REVIEW",
    extra: "kyc",
  },
  "kyc-resubmit": {
    title: "Request a new submission",
    target: "KYC-481",
    text: "Specify customer-safe required corrections. The previous submission remains immutable.",
    permission: "KYC_REVIEW",
    extra: "kyc",
  },
  "kyc-reject": {
    title: "Reject identity case",
    target: "KYC-481",
    text: "Record the review reason without exposing internal findings to the trader.",
    permission: "KYC_REVIEW",
    extra: "kyc",
  },
  "funded-activate": {
    title: "Review funded activation",
    target: "PV-F5008",
    text: "Qualification approval, approved KYC, billing and per-trader capacity are revalidated by the server. A local click creates no funded authority.",
    permission: "FUNDED_MANAGE",
    guard: "funded",
  },
  "payout-review": {
    title: "Start payout review",
    target: "PO-1098",
    text: "REQUESTED → UNDER_REVIEW. Expected version 4 must match the current durable request.",
    permission: "PAYOUTS_MANAGE",
  },
  "payout-approve": {
    title: "Approve payout request",
    target: "PO-1098",
    text: "UNDER_REVIEW → APPROVED. Approval does not send any cryptocurrency.",
    permission: "PAYOUTS_MANAGE",
  },
  "payout-reject": {
    title: "Reject payout request",
    target: "PO-1098",
    text: "UNDER_REVIEW → REJECTED with an auditable reason.",
    permission: "PAYOUTS_MANAGE",
  },
  "payout-cancel": {
    title: "Cancel payout request",
    target: "PO-1098",
    text: "Cancel only from a source-supported request state after a version check.",
    permission: "PAYOUTS_MANAGE",
  },
  "payout-processing": {
    title: "Mark provider processing",
    target: "PO-1098",
    text: "APPROVED → PROCESSING with fresh PAYOUT_PROVIDER_SEND authorization. This prototype never sends funds.",
    permission: "PAYOUTS_MANAGE",
    reauth: true,
    confirm: "MARK PROCESSING",
  },
  "payout-paid": {
    title: "Record external PAID evidence",
    target: "PO-1098",
    text: "PROCESSING → PAID. Record the actual external provider outcome using a fresh single-use PAYOUT_MARK_PAID proof and the expected version. No transfer is sent here.",
    permission: "PAYOUTS_MANAGE",
    reauth: true,
    confirm: "RECORD PAID",
    extra: "paid",
  },
  "schedule-publish": {
    title: "Publish an instrument schedule",
    target: "SCHEDULE-v3",
    text: "Authorized schedule publication controls sessions and Friday close. Production requires validated provenance and complete dated sessions.",
    permission: "PRODUCTS_MANAGE",
    reauth: true,
    extra: "schedule",
    confirm: "PUBLISH SCHEDULE",
  },
  "sale-create": {
    title: "Create a sale-window draft",
    target: "NEW-SALE-WINDOW",
    text: "Set UTC availability and capacity for current products. Backend eligibility and reservations remain authoritative.",
    permission: "INVENTORY_MANAGE",
    extra: "sale",
  },
  "sale-edit": {
    title: "Edit sale-window draft",
    target: "SW-102",
    text: "Existing allocations and reservations constrain capacity reductions. Source window version must be revalidated.",
    permission: "INVENTORY_MANAGE",
    extra: "sale",
  },
  "news-draft": {
    title: "Create weekly news draft",
    target: "NEWS-2026-44",
    text: "Choose an upcoming Monday UTC. This creates a draft only and does not restrict funded trading.",
    permission: "NEWS_CALENDAR_MANAGE",
    extra: "newsweek",
  },
  "news-publish": {
    title: "Review & confirm news publication",
    target: "NEWS-2026-44",
    text: "Inspect the exact UTC event diff and funded restriction intervals, then confirm the reviewed version. Source uses one-person review and scoped reauthentication.",
    permission: "NEWS_CALENDAR_MANAGE",
    reauth: true,
    confirm: "PUBLISH NEWS",
    extra: "newspublish",
  },
  "news-correct": {
    title: "Correct or cancel published event",
    target: "NEWS-EVENT-DEMO",
    text: "Publish a versioned correction/cancellation. Retain previous publication and draft history.",
    permission: "NEWS_CALENDAR_MANAGE",
    reauth: true,
    extra: "newscorrect",
  },
  "competition-create": {
    title: "Create competition draft",
    target: "NEW-COMPETITION",
    text: "Capture proposed schedule, capacity, scoring and server-supported reward configuration as a draft.",
    permission: "COMPETITIONS_MANAGE",
    extra: "competition",
  },
  "competition-register": {
    title: "Open competition registration",
    target: "CP-2026-10",
    text: "DRAFT → REGISTRATION_OPEN after eligibility, schedule and configuration checks.",
    permission: "COMPETITIONS_MANAGE",
    reauth: true,
  },
  "competition-start": {
    title: "Start competition",
    target: "CP-2026-10",
    text: "Start is an audited lifecycle operation. Account provisioning and readiness may remain pending after acknowledgment.",
    permission: "COMPETITIONS_MANAGE",
    reauth: true,
    confirm: "START COMPETITION",
  },
  "competition-end": {
    title: "End competition",
    target: "CP-2026-10",
    text: "Begin ending and reconciliation. This does not imply all participants are flat or final ranks validated.",
    permission: "COMPETITIONS_MANAGE",
    reauth: true,
    confirm: "END COMPETITION",
  },
  "competition-finalize": {
    title: "Inspect finalization prerequisites",
    target: "CP-2026-10",
    text: "Finalization requires settled real entries and resolved critical reconciliation evidence. This sample remains blocked.",
    permission: "COMPETITIONS_MANAGE",
    guard: "competition",
  },
  "competition-cancel": {
    title: "Cancel competition",
    target: "CP-2026-10",
    text: "Dangerous lifecycle transition with retained participant, settlement and reward evidence.",
    permission: "COMPETITIONS_MANAGE",
    reauth: true,
    confirm: "CANCEL COMPETITION",
  },
  "competition-incident": {
    title: "Reconciliation incident RI-204",
    target: "CE-860",
    text: "Critical issue: final equity snapshot missing. Investigate durable account evidence before any resolution. No arbitrary rank editing is exposed.",
    permission: "COMPETITIONS_READ",
    guard: "competition",
  },
  "competition-rewards": {
    title: "Reward evidence",
    target: "CP-2026-10",
    text: "Reward allocation and fulfillment require a validated final rank. No invented cash prize transfer is available.",
    permission: "COMPETITIONS_READ",
    guard: "competition",
  },
  "admin-invite": {
    title: "Invite an administrator",
    target: "NEW-ADMIN",
    text: "Propose a role and explicit permission scope. The source uses a secure invitation and fresh authorization. No email is sent by this prototype.",
    permission: "SUPER_ADMIN · ADMIN_IDENTITY_MANAGEMENT proof",
    reauth: true,
    extra: "invite",
  },
  "access-review": {
    title: "Request privileged access review",
    target: "Taylor Brooks",
    text: "Create ADMIN_ACCESS_REVIEW with an exact proposed payload. The requester cannot approve their own request.",
    permission: "SUPER_ADMIN · ADMIN_GOVERNANCE_DECISION proof",
    reauth: true,
    extra: "access",
  },
  "admin-revoke": {
    title: "Revoke Admin sessions",
    target: "Taylor Brooks",
    text: "Fresh authorization and an audit reason are required. Revalidate identity and permission scope.",
    permission: "SUPER_ADMIN · ADMIN_IDENTITY_MANAGEMENT proof",
    reauth: true,
    confirm: "REVOKE SESSIONS",
  },
  "governance-decide": {
    title: "Independent decision · GV-438",
    target: "PV-25018",
    text: "Requested by Sam Rivera. You are Alex Morgan, an independent sample reviewer. Decide the exact $26,500.00 target; approval does not execute it.",
    permission: "SUPER_ADMIN · ADMIN_GOVERNANCE_DECISION proof",
    reauth: true,
    extra: "governance",
  },
  "break-activate": {
    title: "Activate emergency elevation",
    target: "GLOBAL",
    text: "Emergency elevation lasts 15 minutes in the source and permits privileged workflows. Document the incident and use fresh password/TOTP authorization in production.",
    permission: "SUPER_ADMIN · BREAK_GLASS_ACTIVATION proof",
    reauth: true,
    confirm: "ACTIVATE BREAK GLASS",
    severe: true,
    extra: "incident",
  },
  "break-revoke": {
    title: "Revoke emergency elevation",
    target: "GLOBAL",
    text: "End sample emergency elevation. Existing actions remain in audit history.",
    permission: "SUPER_ADMIN · BREAK_GLASS_ACTION proof",
    reauth: true,
    confirm: "REVOKE BREAK GLASS",
    severe: true,
  },
  halt: {
    title: "Halt all new orders",
    target: "GLOBAL NEW ORDER ADMISSION",
    text: "A global incident control. Existing position protection and close obligations remain separate. Revalidate active elevation and Engine response.",
    permission: "SUPER_ADMIN · BREAK_GLASS_ACTION proof",
    reauth: true,
    confirm: "HALT NEW ORDERS",
    severe: true,
  },
  resume: {
    title: "Resume new-order admission",
    target: "GLOBAL NEW ORDER ADMISSION",
    text: "Resuming requires explicit incident evidence and a fresh authorization. Risk and account guards still apply.",
    permission: "SUPER_ADMIN · BREAK_GLASS_ACTION proof",
    reauth: true,
    confirm: "RESUME NEW ORDERS",
    severe: true,
  },
  "balance-request": {
    title: "Request independent balance approval",
    target: "PV-25018",
    text: "Submit FORCE_SET_BALANCE with exact requested target. This request requires another authorized reviewer and executes no balance mutation.",
    permission: "SUPER_ADMIN · ADMIN_GOVERNANCE_DECISION proof",
    extra: "balancerequest",
  },
  "balance-execute": {
    title: "Review privileged balance execution",
    target: "PV-25018",
    text: "Requires approved governance bound to this target, active emergency elevation, fresh scoped proof, expected balance, open-position acknowledgement and a stable replay key.",
    permission: "SUPER_ADMIN · FORCE_SET_BALANCE proof",
    reauth: true,
    confirm: "SET BALANCE",
    guard: "balance",
    severe: true,
    extra: "balance",
  },
  "session-revoke": {
    title: "Revoke another session",
    target: "S-088",
    text: "End this sample session only. This is a local interaction; no real identity or cookie is changed.",
    permission: "Authenticated own Admin session",
  },
  "session-all": {
    title: "Sign out all sessions",
    target: "CURRENT ADMIN",
    text: "Source revokes authenticated Admin sessions. This prototype returns to its login preview.",
    permission: "Authenticated own Admin session",
    confirm: "SIGN OUT ALL",
  },
};

function operationExtra(spec, s, ctx) {
  switch (spec.extra) {
    case "reconcile":
      return select(
        "Explicit sample provider outcome",
        "paymentOutcome",
        [
          "Awaiting payment",
          "Payment detected",
          "Confirmation pending",
          "Confirmed",
          "Expired",
          "Failed",
          "Manual review",
          "Settlement uncertain",
        ],
        ctx.state.paymentStatus,
      );
    case "allocate":
      return kv([
        ["Confirmed payment", status(ctx.state.paymentStatus)],
        ["Current order", "BO-2041"],
        ["Available inventory", "Must be revalidated; sample 39 slots"],
        ["Allocation method", "Transactional backend operation"],
      ]);
    case "review":
      return (
        kv([
          ["Snapshot", "Q-8061-v4"],
          ["Flat positions / orders", "0 / 0 · captured sample"],
          ["Target / consistency", "12.20% / 32.60%"],
        ]) + textarea("Additional review notes", "notes")
      );
    case "kyc":
      return (
        textarea(
          "Customer-safe reason",
          "customerReason",
          "",
          spec.title.includes("new submission") ? 'required minlength="3"' : 'maxlength="500"',
        ) + textarea("Required corrections, one per line", "corrections")
      );
    case "paid":
      return (
        field(
          "Provider name · sample",
          "provider",
          "text",
          "",
          'required placeholder="External provider"',
        ) +
        field(
          "Provider transfer reference · synthetic only",
          "providerReference",
          "text",
          "",
          "required",
        ) +
        field("Provider idempotency key · synthetic", "providerKey", "text", "", "required") +
        field(
          "Exact asset quantity · 8 decimal places",
          "assetQuantity",
          "text",
          "",
          'required pattern="[0-9]+[.][0-9]{8}" placeholder="500.00000000"',
        )
      );
    case "schedule":
      return (
        textarea(
          "Authorized schedule payload · sample only",
          "schedule",
          '{"symbol":"EURUSD","zone":"UTC","source":"authorized-demo","verifiedAt":"2026-10-23T10:00:00Z","validFrom":"2026-10-26T00:00:00Z","validTo":"2026-11-02T00:00:00Z","sessions":[]}',
          "required",
        ) +
        alert(
          "Validation required",
          "This sample draft omits real sessions. Publication cannot establish a real trading schedule.",
          "warning",
        )
      );
    case "sale":
      return `<div class="form-grid">${field("Opens UTC", "start", "datetime-local", "2026-10-24T00:00", "required")}${field("Closes UTC", "end", "datetime-local", "2026-10-26T00:00", "required")}${field("Capacity", "capacity", "number", "450", 'required min="1"')}${select("Product restriction", "product", ["Current weekly catalog", "$25K weekly"], "Current weekly catalog")}</div>`;
    case "newsweek":
      return field("Week starting Monday UTC", "week", "date", "2026-10-26", "required");
    case "newspublish":
      return (
        kv([
          ["Draft version", String(s.newsVersion)],
          ["Events", String((s.newsEvents || [{}]).length)],
          ["Review scope", "Exact event time, currency, impact, restriction window"],
        ]) + check("I reviewed the event diff and UTC restriction previews", "reviewed", "required")
      );
    case "newscorrect":
      return (
        select(
          "Correction action",
          "correction",
          ["Correct event details", "Cancel event"],
          "Correct event details",
        ) +
        textarea("Corrected event description", "eventDescription", "Illustrative corrected event")
      );
    case "competition":
      return (
        field("Competition title", "title", "text", "", "required") +
        field("Registration opens UTC", "start", "datetime-local", "2026-11-02T00:00", "required") +
        field("Participant capacity", "capacity", "number", "100", 'required min="1"') +
        select(
          "Start mode",
          "mode",
          ["Scheduled start", "Participant threshold"],
          "Scheduled start",
        ) +
        textarea(
          "Rule configuration · draft",
          "rules",
          "Scoring and rewards must use source-supported configuration.",
          "required",
        )
      );
    case "invite":
      return (
        field("Display name", "displayName", "text", "", "required") +
        field(
          "Work email · synthetic only",
          "email",
          "email",
          "",
          'required placeholder="name@example.test"',
        ) +
        select("Proposed role", "role", ["ADMIN", "SUPER_ADMIN"], "ADMIN") +
        select(
          "Permission scope for ADMIN",
          "scope",
          ["ANALYTICS_READ", "KYC_READ", "PAYMENT_READ"],
          "ANALYTICS_READ",
        )
      );
    case "access":
      return (
        select("Target Admin", "target", ["Taylor Brooks", "Alex Morgan"], "Taylor Brooks") +
        select("Proposed role", "role", ["ADMIN", "SUPER_ADMIN"], "ADMIN") +
        select(
          "Proposed permission for ADMIN",
          "permission",
          ["ANALYTICS_READ", "KYC_REVIEW", "PAYMENT_REVIEW"],
          "ANALYTICS_READ",
        )
      );
    case "governance":
      return (
        select("Independent decision", "decision", ["APPROVED", "REJECTED"], "APPROVED") +
        kv([
          ["Requester", "Sam Rivera"],
          ["Reviewer", "Alex Morgan"],
          ["Payload", 'targetBalance: "26500.00"'],
          ["Self decision", "Blocked for requests authored by Alex Morgan"],
        ])
      );
    case "incident":
      return field(
        "Incident reference",
        "incident",
        "text",
        "",
        'required placeholder="INC-DEMO-218"',
      );
    case "balance":
      return (
        check("I acknowledge that one open sample position remains", "openPositions", "required") +
        kv([
          ["Expected balance", "$26,420.00"],
          ["Requested target", esc(s.balanceTarget || "26500.00")],
          ["Governance request", "GV-438"],
        ])
      );
    case "balancerequest":
      return kv([
        ["Target balance", esc(s.balanceTarget || "26500.00")],
        ["Requester", "Alex Morgan"],
        ["Independent approval", "Required before execution"],
      ]);
    default:
      return "";
  }
}
function guard(spec, s, ctx) {
  if (spec.guard === "confirmed" && ctx.state.paymentStatus !== "Confirmed")
    return "Confirmed settlement is required. Inspect provider and durable payment evidence first.";
  if (
    spec.guard === "funded" &&
    (!/approved/i.test(ctx.state.reviewStatus) || !/approved/i.test(ctx.state.kycStatus))
  )
    return "Qualification approval and approved KYC are required. Complete the connected review and KYC flows first; capacity remains a backend check.";
  if (spec.guard === "competition")
    return "The sample has a critical unresolved reconciliation issue and an unverified settlement snapshot. No finalization or reward authority is available.";
  if (
    spec.guard === "balance" &&
    (!s.breakGlass ||
      s.balanceApproval !== "Approved" ||
      s.balanceAccount !== "PV-25018" ||
      s.balanceTarget !== "26500.00" ||
      !s.balanceApprovalPayload ||
      s.balanceApprovalPayload.account !== "PV-25018" ||
      s.balanceApprovalPayload.target !== "26500.00" ||
      s.balanceApprovalPayload.expected !== "26420.00")
  )
    return "Execution is bound to GV-438: PV-25018, expected balance 26420.00, target 26500.00, requested by Sam Rivera and independently approved by Alex Morgan. Active sample emergency elevation is also required. Other targets or accounts are blocked.";
  return "";
}
function showOperation(key, ctx) {
  const s = state(ctx),
    spec = specs[key];
  if (!spec) return;
  if (s.pendingOperation || s.unresolvedOperation) {
    showOutstanding(ctx);
    return;
  }
  if (key.startsWith("payout-") && (!ctx.state.payoutRequest || s.selectedPayout === "PO-1092")) {
    ctx.toast("Payout mutations apply only to Maya’s submitted PO-1098 sample request.");
    return;
  }
  s.operation = key;
  const blocked = guard(spec, s, ctx);
  ctx.modal(
    spec.title,
    `<form class="stack ${spec.severe ? "admin-severe-form" : ""}" data-action="admin-operation-submit" data-op="${key}">${alert(spec.severe ? "Severe privileged operation" : "Review operation", spec.text, spec.severe ? "negative" : "info")}${kv(
      [
        ["Target", esc(spec.target)],
        ["Required authority", money(spec.permission)],
        ["Execution environment", badge("Local prototype only", "neutral")],
      ],
    )}${blocked ? alert("Prerequisite not satisfied", blocked, "warning") : ""}${operationExtra(spec, s, ctx)}${textarea("Audit reason · internal sample note", "reason", "", 'required minlength="3" maxlength="2000"')}${spec.reauth ? check("Demo fresh authorization reviewed — never enter real credentials", "reauth", "required") + `<p class="small muted">Production: current password + authenticator code → scoped proof. No password or code is collected here.</p>` : ""}${spec.confirm ? field(`Type ${spec.confirm} to confirm`, "confirmation", "text", "", 'required autocomplete="off" placeholder="' + spec.confirm + '"') : ""}${select(
      "Explicit prototype result",
      "outcome",
      [
        ["success", "Confirmed sample outcome"],
        ["failure", "Rejected / failed"],
        ["uncertain", "Response uncertain"],
        ["denied", "Authorization denied"],
      ],
      "success",
    )}<div class="row">${button("Cancel", "admin-close", "secondary")}<button type="submit" class="btn ${spec.severe ? "btn-danger" : "btn-primary"}" ${blocked ? "disabled" : ""}>Submit sample operation</button></div></form>`,
  );
}

function showOutstanding(ctx) {
  const s = state(ctx),
    p = s.pendingOperation || s.unresolvedOperation;
  if (!p) return;
  const spec = specs[p.key];
  if (s.unresolvedOperation)
    ctx.modal(
      "Uncertain operation · inspect evidence",
      `<form class="stack" data-action="admin-observe-operation">${alert("New mutations remain blocked", "The prior response did not establish whether the operation applied. Observe the same operation identity before any retry.", "warning")}${kv(
        [
          ["Operation", esc(spec.title)],
          ["Target", esc(spec.target)],
          ["Stable sample identity", money(p.id)],
          ["Payload", "Original submitted values retained in memory"],
        ],
      )}${select(
        "Explicit sample evidence observation",
        "observation",
        [
          ["unknown", "Still unknown — remain blocked"],
          ["recorded", "Authoritative sample record confirms original operation"],
          ["not-applied", "Authoritative sample record confirms not applied"],
        ],
        "unknown",
      )}${formButton("Record sample observation")}</form>`,
    );
  else
    ctx.modal(
      "Operation pending",
      `<div class="stack">${alert("Sample request awaiting resolution", "Closing this dialog does not cancel the outstanding operation. New mutations are blocked until this exact sample request resolves.", "info")}<div class="admin-pending-indicator" aria-label="Pending"><span></span><span></span><span></span></div>${kv(
        [
          ["Operation", esc(spec.title)],
          ["Selected outcome", esc(p.values.outcome)],
          ["Stable sample identity", money(p.id)],
        ],
      )}${button("Resolve selected sample outcome", "admin-operation-resolve", "primary")}</div>`,
    );
}

function finishOperation(key, v, ctx, identity = "") {
  const s = state(ctx),
    spec = specs[key];
  if (v.outcome !== "success") {
    const uncertain = v.outcome === "uncertain",
      denied = v.outcome === "denied";
    s.notice = {
      title: uncertain
        ? "Outcome uncertain"
        : denied
          ? "Authorization denied"
          : "Operation rejected",
      body: uncertain
        ? "No state conclusion recorded. Inspect authoritative evidence before retrying with the same operation identity."
        : denied
          ? "Your sample authority is insufficient. Request the required access through governance."
          : "The sample operation failed validation. Review the reason and refresh evidence before retrying.",
      tone: uncertain ? "warning" : "negative",
    };
    if (uncertain) s.unresolvedOperation = { key, values: { ...v }, id: identity };
    s.audit.unshift({
      time: "23 Oct 10:24 UTC",
      actor: "Alex Morgan",
      action: key.toUpperCase(),
      target: spec.target,
      request: identity,
      result: uncertain ? "Uncertain" : denied ? "Denied" : "Failed",
      reason: v.reason,
    });
    ctx.closeModal();
    ctx.rerender();
    return;
  }
  switch (key) {
    case "lock":
      s.accountLocked = true;
      break;
    case "unlock":
      s.accountLocked = false;
      break;
    case "reconcile":
      ctx.state.paymentStatus = v.paymentOutcome;
      s.paymentReason = "Explicitly selected sample reconciliation outcome";
      break;
    case "manual-review":
      ctx.state.paymentStatus = "Manual review";
      s.paymentReason = v.reason;
      break;
    case "retry-fulfill":
    case "allocate":
      s.fulfillment = "Allocated sample";
      break;
    case "review-approve":
      ctx.state.reviewStatus = "Approved";
      s.reviewDecision = "Approved";
      break;
    case "review-hold":
      ctx.state.reviewStatus = "Held";
      s.reviewDecision = "Held";
      break;
    case "review-reject":
      ctx.state.reviewStatus = "Rejected";
      s.reviewDecision = "Rejected";
      break;
    case "kyc-start":
      ctx.state.kycStatus = "Under review";
      break;
    case "kyc-approve":
      ctx.state.kycStatus = "Approved";
      break;
    case "kyc-resubmit":
      ctx.state.kycStatus = "Resubmission required";
      s.kycCustomerReason = v.customerReason;
      break;
    case "kyc-reject":
      ctx.state.kycStatus = "Rejected";
      break;
    case "funded-activate":
      s.fundedActive = true;
      break;
    case "payout-review":
      s.payoutStage = "UNDER_REVIEW";
      ctx.state.payoutStatus = "Under review";
      break;
    case "payout-approve":
      s.payoutStage = "APPROVED";
      ctx.state.payoutStatus = "Approved";
      break;
    case "payout-reject":
      s.payoutStage = "REJECTED";
      ctx.state.payoutStatus = "Rejected";
      break;
    case "payout-cancel":
      s.payoutStage = "CANCELLED";
      ctx.state.payoutStatus = "Cancelled";
      break;
    case "payout-processing":
      s.payoutStage = "PROCESSING";
      ctx.state.payoutStatus = "Processing";
      break;
    case "payout-paid":
      s.payoutStage = "PAID";
      ctx.state.payoutStatus = "Paid";
      break;
    case "schedule-publish":
      s.schedulePublished = true;
      break;
    case "sale-create":
      (s.saleWindows ||= []).push({
        id: "SW-LOCAL-" + (s.saleWindows.length + 1),
        start: v.start.replace("T", " "),
        end: v.end.replace("T", " "),
        capacity: v.capacity,
      });
      break;
    case "sale-edit":
      s.saleWindowEdit = v;
      break;
    case "news-draft":
      s.newsStatus = "Draft";
      s.newsVersion++;
      s.newsWeek = v.week;
      break;
    case "news-publish":
      s.newsStatus = "Published sample";
      break;
    case "news-correct":
      s.newsStatus = "Corrected sample";
      s.newsVersion++;
      break;
    case "competition-create":
      (s.competitions ||= []).push({
        id: "CP-LOCAL-" + (s.competitions.length + 1),
        title: v.title,
        start: v.start,
        capacity: v.capacity,
      });
      break;
    case "competition-register":
      s.competitionStatus = "REGISTRATION_OPEN";
      break;
    case "competition-start":
      s.competitionStatus = "LIVE";
      break;
    case "competition-end":
      s.competitionStatus = "RECONCILING";
      break;
    case "competition-cancel":
      s.competitionStatus = "CANCELLED";
      break;
    case "admin-invite":
      (s.adminInvites ||= []).push({ name: v.displayName, role: v.role });
      break;
    case "access-review":
      (s.governanceRequests ||= []).push({
        id: "GV-LOCAL-" + (s.governanceRequests.length + 1),
        type: "ADMIN_ACCESS_REVIEW",
        target: v.target,
      });
      break;
    case "governance-decide":
      s.balanceApproval = v.decision === "APPROVED" ? "Approved" : "Rejected";
      s.balanceApprovalPayload =
        v.decision === "APPROVED"
          ? {
              account: "PV-25018",
              target: "26500.00",
              expected: "26420.00",
              version: "18",
              request: "GV-438",
              requester: "Sam Rivera",
              approver: "Alex Morgan",
            }
          : null;
      break;
    case "break-activate":
      s.breakGlass = true;
      s.incident = v.incident;
      break;
    case "break-revoke":
      s.breakGlass = false;
      break;
    case "halt":
      s.halted = true;
      break;
    case "resume":
      s.halted = false;
      break;
    case "balance-request":
      (s.governanceRequests ||= []).push({
        id: "GV-LOCAL-" + (s.governanceRequests.length + 1),
        type: "FORCE_SET_BALANCE",
        target: s.balanceTarget,
      });
      break;
    case "balance-execute":
      s.balanceExecuted = true;
      break;
    case "session-revoke":
      s.revoked = ["S-088"];
      break;
  }
  if (key.startsWith("payout-")) (s.payoutHistory ||= []).push(spec.title);
  if (["break-activate", "break-revoke", "halt", "resume"].includes(key))
    (s.breakGlassHistory ||= []).push(spec.title);
  s.audit.unshift({
    time: "23 Oct 10:24 UTC",
    actor: "Alex Morgan",
    action: key.toUpperCase(),
    target: spec.target,
    request: identity,
    result: "Sample recorded",
    reason: v.reason,
  });
  s.notice = {
    title: "Sample outcome recorded",
    body: `${spec.title}. Local demonstration only; no backend authority, external payment or real mutation was created.`,
    tone: "info",
  };
  ctx.closeModal();
  ctx.rerender();
  if (key === "session-all") ctx.navigate("#/admin/login");
}

export function action(name, el, event, ctx) {
  if (!name.startsWith("admin-")) return false;
  const s = state(ctx),
    form = el.tagName === "FORM" ? el : el.closest("form");
  if (
    (s.pendingOperation || s.unresolvedOperation) &&
    [
      "admin-coupon-save",
      "admin-news-save-event",
      "admin-balance-preview",
      "admin-review-note",
    ].includes(name)
  ) {
    showOutstanding(ctx);
    return true;
  }
  const values = () => Object.fromEntries(new FormData(form).entries());
  switch (name) {
    case "admin-filter": {
      if (event.type !== "submit") break;
      const v = values();
      s.filters[el.dataset.key] = { q: v.q, status: v.status, sort: v.sort, page: 1 };
      ctx.rerender();
      break;
    }
    case "admin-reset":
      s.filters[el.dataset.key] = { q: "", status: "All", sort: "asc", page: 1 };
      ctx.rerender();
      break;
    case "admin-page": {
      const k = el.dataset.key;
      s.filters[k] ||= { q: "", status: "All", sort: "asc" };
      s.filters[k].page = Number(el.dataset.page);
      ctx.rerender();
      break;
    }
    case "admin-tab":
      s.accountTab = el.dataset.tab;
      ctx.rerender();
      break;
    case "admin-operation":
      showOperation(el.dataset.op, ctx);
      break;
    case "admin-operation-submit": {
      if (event.type !== "submit") break;
      if (s.pendingOperation || s.unresolvedOperation) {
        showOutstanding(ctx);
        break;
      }
      const v = values(),
        key = el.dataset.op,
        spec = specs[key];
      if (spec.confirm && v.confirmation !== spec.confirm) {
        ctx.toast(`Type ${spec.confirm} exactly.`);
        break;
      }
      if (v.reason.trim().length < 3) {
        ctx.toast("Enter a reason with at least three characters.");
        break;
      }
      if (guard(spec, s, ctx)) {
        ctx.toast("Operation blocked by prerequisites.");
        break;
      }
      if (["sale-create", "sale-edit"].includes(key) && v.start >= v.end) {
        ctx.toast("The sale window must end after it opens.");
        break;
      }
      if (key === "news-draft" && new Date(v.week + "T00:00:00Z").getUTCDay() !== 1) {
        ctx.toast("Select a Monday UTC week.");
        break;
      }
      s.operationSequence = (s.operationSequence || 0) + 1;
      s.pendingOperation = { key, values: v, id: "local-demo-" + key + "-" + s.operationSequence };
      showOutstanding(ctx);
      ctx.rerender();
      break;
    }
    case "admin-operation-resolve":
      if (s.pendingOperation) {
        const p = s.pendingOperation;
        s.pendingOperation = null;
        finishOperation(p.key, p.values, ctx, p.id);
      }
      break;
    case "admin-resume-operation":
      showOutstanding(ctx);
      break;
    case "admin-observe-operation":
      if (event.type === "submit" && s.unresolvedOperation) {
        const v = values(),
          p = s.unresolvedOperation;
        if (v.observation === "unknown") {
          ctx.toast("Observation remains unknown. New mutations stay blocked.");
          showOutstanding(ctx);
          break;
        }
        s.unresolvedOperation = null;
        if (v.observation === "recorded") {
          finishOperation(p.key, { ...p.values, outcome: "success" }, ctx, p.id);
        } else {
          s.audit.unshift({
            time: "23 Oct 10:24 UTC",
            actor: "Alex Morgan",
            action: "OPERATION.OBSERVED_NOT_APPLIED",
            target: specs[p.key].target,
            request: p.id,
            result: "Not applied",
            reason: "Explicit sample authoritative observation",
          });
          s.notice = {
            title: "Sample evidence confirms not applied",
            body: "The original operation identity was inspected and is no longer unresolved. A new reviewed sample request may be created.",
            tone: "info",
          };
          ctx.closeModal();
          ctx.rerender();
        }
      }
      break;
    case "admin-close":
      ctx.closeModal();
      break;
    case "admin-review-note":
      if (event.type === "submit") {
        s.notes.unshift(values().note);
        ctx.toast("Sample internal note saved.");
        ctx.rerender();
      }
      break;
    case "admin-document":
      ctx.modal(
        "Protected document preview",
        `<div class="stack">${badge("SYNTHETIC DOCUMENT SHAPE", "info")}<div class="admin-protected-preview"><span class="admin-eyebrow">${esc(el.dataset.document)}</span><div class="admin-doc-portrait">SAMPLE</div><div class="admin-doc-lines"><i></i><i></i><i></i></div><strong>No personal document is included</strong></div>${alert("Protected view interaction", "Implementation must use authenticated document access, permission checks and safe handling of downloaded content. This artifact contains no document URL.", "info")}${button("Close preview", "admin-close", "primary")}</div>`,
      );
      break;
    case "admin-payout-search":
      if (event.type === "submit") {
        s.payoutSearch = values().q;
        ctx.rerender();
      }
      break;
    case "admin-select-payout":
      s.selectedPayout = el.dataset.id;
      ctx.rerender();
      break;
    case "admin-coupon-open":
      s.couponEditor = el.dataset.code || "new";
      s.couponPreview = false;
      ctx.rerender();
      break;
    case "admin-coupon-close":
      s.couponEditor = null;
      ctx.rerender();
      break;
    case "admin-coupon-type":
      break;
    case "admin-coupon-preview": {
      const v = values();
      const target = document.getElementById("admin-coupon-preview");
      if (v.discountType !== "PERCENTAGE" || v.discountValue !== "10") {
        target.innerHTML = alert(
          "Preview unavailable for custom terms",
          "This fixed sample only includes a 10% scenario. Request the production server estimate for other values.",
          "warning",
        );
      } else {
        target.innerHTML =
          table(
            ["Tier", "Base", "Discount", "Final"],
            [
              ["$25K", "$19.00", "$1.90", "$17.10"],
              ["$50K", "$29.00", "$2.90", "$26.10"],
            ],
          ) +
          `<p class="small muted">Fixed illustrative 10% preview; server calculates production amounts.</p>`;
      }
      break;
    }
    case "admin-coupon-save":
      if (event.type === "submit") {
        const v = values();
        if (v.start >= v.end) {
          ctx.toast("Validity must end after it starts.");
          break;
        }
        if (new Date(v.period + "T00:00:00Z").getUTCDay() !== 1) {
          ctx.toast("Weekly period must start on Monday UTC.");
          break;
        }
        (s.coupons ||= []).push({
          code: v.code,
          campaign: v.campaign,
          discount: v.discountValue + (v.discountType === "PERCENTAGE" ? "%" : " USD fixed"),
          period: v.period,
          products: v.products,
          limit: v.limit,
        });
        s.couponEditor = null;
        ctx.toast("Local draft saved. No campaign activated.");
        ctx.rerender();
      }
      break;
    case "admin-analytics-filter":
      if (event.type === "submit") {
        const v = values();
        if (v.from > v.to) {
          ctx.toast("Choose a valid UTC date range.");
          break;
        }
        s.analyticsDomain = v.domain;
        s.analyticsFrom = v.from;
        s.analyticsTo = v.to;
        ctx.rerender();
      }
      break;
    case "admin-export": {
      const blob = new Blob(
        [
          "metric,exact_sample_value,evidence\nsettled_sales,12846.00,ILLUSTRATIVE_FIXTURE\nnew_traders,186,ILLUSTRATIVE_FIXTURE\npayout_paid_gross,4250.00,ILLUSTRATIVE_FIXTURE\n",
        ],
        { type: "text/csv" },
      );
      const url = URL.createObjectURL(blob),
        a = document.createElement("a");
      a.href = url;
      a.download = "prop-venturas-SAMPLE-analytics.csv";
      a.click();
      URL.revokeObjectURL(url);
      ctx.toast("Illustrative sample CSV exported.");
      break;
    }
    case "admin-health-refresh":
      s.healthRefresh = true;
      ctx.rerender();
      break;
    case "admin-health-detail":
      ctx.modal(
        el.dataset.dependency + " evidence",
        `<div class="stack">${alert("No live observation", "No request was made to this dependency. Readiness stays unknown.", "warning")}${kv(
          [
            ["Dependency", esc(el.dataset.dependency)],
            ["Timestamp", "Unavailable"],
            ["Probe result", "Not observed"],
            ["Fixture context", "23 Oct 2026 · illustrative only"],
          ],
        )}${go("Audit evidence", "audit")}${button("Close", "admin-close", "secondary")}</div>`,
      );
      break;
    case "admin-news-week":
      if (event.type === "submit") {
        const v = values();
        if (new Date(v.week + "T00:00:00Z").getUTCDay() !== 1) {
          ctx.toast("Select a Monday UTC.");
          break;
        }
        s.newsWeek = v.week;
        ctx.rerender();
        ctx.toast("Sample week selected. Event fixture remains illustrative.");
      }
      break;
    case "admin-news-add":
      ctx.modal(
        "Add a draft event",
        `<form class="stack" data-action="admin-news-save-event">${field("Event name", "eventName", "text", "", "required")}${field("Exact event time UTC", "eventTime", "datetime-local", "2026-10-29T12:30", "required")}${select("Currency", "currency", ["USD", "EUR", "GBP", "JPY", "CAD", "AUD", "NZD", "CHF"], "USD")}${select("Impact", "impact", ["HIGH", "MEDIUM", "LOW"], "HIGH")}${alert("Draft only", "Funded restrictions apply to the reviewed published schedule, not this unsaved form.", "info")}${formButton("Add sample draft event")}</form>`,
      );
      break;
    case "admin-news-save-event":
      if (event.type === "submit") {
        const v = values();
        s.newsEvents ||= [
          {
            time: "2026-10-29T12:30",
            currency: "USD",
            name: "Illustrative high-impact event",
            impact: "HIGH",
          },
        ];
        s.newsEvents.push({
          time: v.eventTime,
          currency: v.currency,
          name: v.eventName,
          impact: v.impact,
        });
        s.newsStatus = "Draft";
        s.newsVersion++;
        ctx.closeModal();
        ctx.rerender();
      }
      break;
    case "admin-audit-filter":
      if (event.type === "submit") {
        const v = values();
        if (v.from > v.to) {
          ctx.toast("Choose a valid UTC date range.");
          break;
        }
        s.auditActor = v.actor;
        s.auditAction = v.action;
        s.auditEntity = v.entity;
        s.auditEntityType = v.entityType;
        s.auditFrom = v.from;
        s.auditTo = v.to;
        ctx.rerender();
      }
      break;
    case "admin-audit-record": {
      const a = JSON.parse(el.dataset.record);
      ctx.modal(
        "Audit record detail",
        `<div class="stack">${badge("SAMPLE EVENT", "neutral")}${kv([
          ["Timestamp UTC", esc(a.time)],
          ["Actor", esc(a.actor)],
          ["Action", money(a.action)],
          ["Target", esc(a.target)],
          ["Request ID", money(a.request)],
          ["Result", status(a.result)],
          ["Reason", esc(a.reason)],
          ["Integrity", "Synthetic local fixture; not durable production evidence"],
        ])}${button("Close record", "admin-close", "secondary")}</div>`,
      );
      break;
    }
    case "admin-balance-preview":
      if (event.type === "submit") {
        const v = values();
        if (v.account !== s.balanceAccount || v.targetBalance !== s.balanceTarget) {
          s.balanceApproval = null;
          s.balanceApprovalPayload = null;
        }
        s.balanceTarget = v.targetBalance;
        s.balanceAccount = v.account;
        s.balanceReason = v.reason;
        if (v.account !== "PV-25018" || v.targetBalance !== "26500.00") {
          s.balancePreview = false;
          s.notice = {
            title: "Preview outside the fixed correction fixture",
            body: "Only PV-25018, expected 26420.00 → target 26500.00, version 18 and independent GV-438 approval are implemented in this demonstration. The changed account or target invalidated prior approval.",
            tone: "warning",
          };
          ctx.rerender();
          break;
        }
        s.balancePreview = true;
        ctx.rerender();
      }
      break;
    case "admin-denied":
      ctx.modal(
        "Authorization denied",
        `<div class="stack">${alert("403 · Permission required", "This operation is outside your current role. Request an access review; do not retry a privileged mutation blindly.", "negative")}${go("Request access review", "governance")}${button("Close", "admin-close", "secondary")}</div>`,
      );
      break;
    case "admin-expired":
      ctx.modal(
        "Session expired",
        `<div class="stack">${alert("Your Admin session has ended", "Sign in again before any operation. Unsaved financial or governance actions must be revalidated.", "warning")}${link("Open Admin login", "#/admin/login", "primary")}${button("Close", "admin-close", "secondary")}</div>`,
      );
      break;
    case "admin-login":
      if (event.type === "submit") {
        const v = values();
        if (!s.loginStep) {
          if (v.demoPhrase !== "DEMO ACCESS") {
            ctx.toast("Type the non-secret phrase DEMO ACCESS.");
            break;
          }
          s.loginStep = true;
          ctx.rerender();
        } else if (v.authResult === "Verified") {
          s.loginStep = false;
          ctx.navigate("#/admin/overview");
          ctx.toast("Sample Admin session opened. No real authentication.");
        } else
          ctx.toast(
            v.authResult === "Invalid code"
              ? "Sample authenticator rejected. Try the Verified scenario."
              : "Sample session expired. Reopen the login preview.",
          );
      }
      break;
    case "admin-invitation":
      if (event.type === "submit") {
        if (values().confirm !== "ACCEPT DEMO") {
          ctx.toast("Type ACCEPT DEMO exactly.");
          break;
        }
        ctx.toast("Sample invitation accepted. No identity created.");
        ctx.navigate("#/admin/login");
      }
      break;
    case "admin-noop":
      break;
    default:
      return false;
  }
  return true;
}
