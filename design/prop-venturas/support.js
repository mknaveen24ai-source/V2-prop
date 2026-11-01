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
  kv,
  empty,
  pageHead,
} from "./shared.js";

export const routes = [
  { id: "overview", title: "Support overview", group: "Workspace", icon: "overview" },
  { id: "tickets", title: "Ticket directory", group: "Workspace", icon: "ticket" },
  { id: "queues", title: "Queue workflows", group: "Workspace", icon: "grid" },
  { id: "competitions", title: "Competition context", group: "Investigations", icon: "challenge" },
  { id: "security", title: "Security & sessions", group: "Account", icon: "shield" },
  { id: "ticket", title: "Ticket workspace", group: "Workspace", icon: "mail", hidden: true },
  { id: "login", title: "Support agent sign in", group: "Account", icon: "logout", hidden: true },
];

const AGENT = "Alex Morgan";
const AGENT_ID = "2b849f17-24fb-4a3a-872f-90aed4151490";
const TRANSFER_ID = "8d2e24be-47a1-4b4d-8710-d75d3c27b9ed";
const now = () => new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
const statusTone = (value) =>
  /resolved|closed/i.test(value)
    ? "positive"
    : /escalated|urgent/i.test(value)
      ? "negative"
      : /waiting|pending|high/i.test(value)
        ? "warning"
        : /open|new/i.test(value)
          ? "info"
          : "neutral";
const closed = (ticket) => /resolved|closed/i.test(ticket.status);
const mine = (ticket) =>
  ticket.assigned === AGENT || ticket.assigned === "Me" || ticket.assigned === AGENT_ID;
const unassigned = (ticket) => !ticket.assigned || ticket.assigned === "Unassigned";
const isInternal = (message) => message.internal === true || message.visibility === "INTERNAL_NOTE";
const ticketLink = (ticket) =>
  `<a class="support-ticket-link" href="#/support/ticket/${encodeURIComponent(ticket.id)}"><span class="mono">${esc(ticket.id)}</span><strong>${esc(ticket.subject)}</strong></a>`;
const outcomes = [
  ["success", "Confirmed in sample record"],
  ["failure", "Request rejected"],
  ["uncertain", "Response lost / outcome uncertain"],
];
const btn = (label, action, attrs = "", variant = "secondary") =>
  button(label, action, variant, attrs);
const textarea = (label, name, value = "", attrs = "") =>
  `<label class="field"><span>${esc(label)}</span><textarea name="${esc(name)}" rows="4" ${attrs}>${esc(value)}</textarea></label>`;

function init(ctx) {
  const state = ctx.state;
  if (!state.support) state.support = {};
  const s = state.support;
  if (!s.initialized) {
    Object.assign(s, {
      initialized: true,
      query: "",
      status: "",
      priority: "",
      category: "",
      assignment: "",
      from: "",
      to: "",
      page: 1,
      queue: "all",
      mode: "reply",
      contextAllowed: true,
      outcome: "success",
      competition: "PV-COMP-016",
      competitionLoaded: true,
      competitionView: "entry",
      feedback: null,
      pending: null,
      uncertain: null,
      drafts: {},
      revoked: [],
      securityState: "ready",
      loginState: "",
    });
    const fixtures = [
      [
        "TK-2047",
        "Invoice confirmed, account still provisioning",
        "Payment",
        "High",
        "Waiting internal",
        AGENT,
        "Maya Chen",
        "PV-1042",
        "10:12",
        "Payment confirmation is visible. My evaluation has not appeared yet. Invoice PV-INV-6032.",
      ],
      [
        "TK-2046",
        "Competition score explanation",
        "Competition",
        "Normal",
        "Open",
        "Unassigned",
        "Noah Williams",
        "PV-1098",
        "10:08",
        "Could you explain how my score in the October competition is calculated?",
      ],
      [
        "TK-2045",
        "Cannot reconnect to the terminal",
        "Technical",
        "Urgent",
        "Escalated",
        AGENT,
        "Sofia Rossi",
        "PV-1116",
        "09:56",
        "My terminal keeps reconnecting. I am asking for a connection investigation.",
      ],
      [
        "TK-2044",
        "Document review clarification",
        "KYC",
        "Normal",
        "Waiting on customer",
        AGENT,
        "Ethan Patel",
        "PV-1084",
        "09:31",
        "Which part of the document needs to be resubmitted?",
      ],
      [
        "TK-2043",
        "Weekly renewal window question",
        "Challenge",
        "Low",
        "Resolved",
        "Jordan Lee",
        "Liam Evans",
        "PV-1035",
        "09:02",
        "Is the Saturday–Sunday payment window measured in UTC?",
      ],
      [
        "TK-2042",
        "Payout review status",
        "Payout",
        "High",
        "Open",
        "Unassigned",
        "Amara Okafor",
        "PV-1120",
        "08:44",
        "Please help me understand the current review process. I am not asking for a new payout.",
      ],
      [
        "TK-2041",
        "Profile contact update",
        "Account",
        "Low",
        "New",
        "Unassigned",
        "Olivia Martin",
        "PV-1068",
        "08:20",
        "Where can I update my profile contact information?",
      ],
      [
        "TK-2040",
        "Stop-loss rejection explanation",
        "Trading",
        "High",
        "Open",
        AGENT,
        "Lucas Silva",
        "PV-1101",
        "08:10",
        "I need help understanding a rejected protection modification.",
      ],
      [
        "TK-2039",
        "General product information",
        "General",
        "Low",
        "Closed",
        "Jordan Lee",
        "Emma Wilson",
        "PV-1072",
        "07:48",
        "Thank you for clarifying the evaluation rules.",
      ],
    ];
    state.tickets ??= [];
    for (const [
      id,
      subject,
      category,
      priority,
      status,
      assigned,
      customer,
      traderId,
      time,
      text,
    ] of fixtures) {
      if (!state.tickets.some((ticket) => ticket.id === id))
        state.tickets.push({
          id,
          subject,
          category,
          priority,
          status,
          assigned,
          customer,
          traderId,
          updated: `23 Oct 2026, ${time} UTC`,
          created: "23 Oct 2026, 07:40 UTC",
          date: "2026-10-23",
          messages: [
            { author: "trader", text, time: `${time} UTC`, internal: false },
            ...(id === "TK-2047"
              ? [
                  {
                    author: "support",
                    text: "Internal investigation: keep provider payment confirmation separate from account fulfillment. Escalate if authoritative fulfillment evidence remains unavailable.",
                    time: "10:14 UTC",
                    internal: true,
                  },
                ]
              : []),
          ],
          history: [],
        });
    }
  }
  for (const t of state.tickets) {
    t.messages ??= [];
    t.history ??= [];
  }
  return s;
}

function feedback(s, ctx) {
  if (s.pending)
    return alert(
      "Request pending",
      `${esc(s.pending.label)}. Controls are temporarily unavailable while this sample request is in progress.`,
      "info",
    );
  if (s.uncertain)
    return `<div class="support-feedback">${alert("Outcome uncertain — review before retrying", "The response was lost. The last observed record remains visible. Further mutations are blocked until a sample refresh confirms the current state.", "warning")}${btn("Refresh & review evidence", "support-reconcile")}</div>`;
  if (!s.feedback) return "";
  return alert(s.feedback.title, esc(s.feedback.text), s.feedback.tone);
}

function filtered(ctx, queue = init(ctx).queue) {
  const s = init(ctx);
  return ctx.state.tickets.filter((t) => {
    const q = s.query.toLowerCase();
    const target = [
      t.id,
      t.subject,
      ...(s.contextAllowed ? [t.customer ?? "Maya Chen", t.traderId ?? "PV-1042"] : []),
    ]
      .join(" ")
      .toLowerCase();
    if (q && !target.includes(q)) return false;
    if (s.status && t.status.toLowerCase() !== s.status.toLowerCase()) return false;
    if (s.priority && t.priority !== s.priority) return false;
    if (
      s.category &&
      t.category !== s.category &&
      !(s.category === "Payment" && t.category === "Billing")
    )
      return false;
    if (
      (s.assignment === "me" && !mine(t)) ||
      (s.assignment === "unassigned" && !unassigned(t)) ||
      (s.assignment === "other" && (mine(t) || unassigned(t)))
    )
      return false;
    const day = t.date ?? "2026-10-23";
    if ((s.from && day < s.from) || (s.to && day > s.to)) return false;
    return queue === "unassigned"
      ? unassigned(t) && !closed(t)
      : queue === "mine"
        ? mine(t) && !closed(t)
        : queue === "waiting"
          ? /waiting on customer/i.test(t.status)
          : queue === "escalated"
            ? /escalated/i.test(t.status)
            : queue === "resolved"
              ? closed(t)
              : queue === "urgent"
                ? t.priority === "Urgent" && !closed(t)
                : queue === "open"
                  ? !closed(t)
                  : true;
  });
}

function ticketRows(tickets, permitted = true) {
  return tickets.map((t) => [
    ticketLink(t),
    `<span>${permitted ? esc(t.customer ?? "Maya Chen") : "Restricted customer"}</span><div class="small muted mono">${permitted ? esc(t.traderId ?? "PV-1042") : "Permission required"}</div>`,
    esc(t.category),
    badge(t.priority, statusTone(t.priority)),
    badge(t.status, statusTone(t.status)),
    `<span class="support-owner">${unassigned(t) ? '<span class="support-owner-dot"></span>' : `<span class="avatar support-mini-avatar">${esc((t.assigned ?? "").slice(0, 1))}</span>`}${esc(t.assigned || "Unassigned")}</span>`,
    `<span class="small">${esc(t.updated)}</span>`,
    link("Open", `#/support/ticket/${encodeURIComponent(t.id)}`, "ghost"),
  ]);
}

function queueCounts(ctx) {
  const tickets = ctx.state.tickets;
  return [
    [
      "open",
      "Open tickets",
      tickets.filter((t) => !closed(t)).length,
      "All active conversations",
      "ticket",
    ],
    [
      "unassigned",
      "Unassigned",
      tickets.filter((t) => unassigned(t) && !closed(t)).length,
      "Ready for a first response",
      "users",
    ],
    [
      "mine",
      "Assigned to me",
      tickets.filter((t) => mine(t) && !closed(t)).length,
      "Your active work",
      "user",
    ],
    [
      "waiting",
      "Pending customer",
      tickets.filter((t) => /waiting on customer/i.test(t.status)).length,
      "Waiting for their next message",
      "clock",
    ],
    [
      "escalated",
      "Escalated",
      tickets.filter((t) => /escalated/i.test(t.status)).length,
      "Specialist review requested",
      "warning",
    ],
    [
      "resolved",
      "Recently resolved",
      tickets.filter((t) => closed(t)).length,
      "Resolved or closed sample tickets",
      "check",
    ],
  ];
}

function overview(ctx) {
  const s = init(ctx);
  const activeMine = ctx.state.tickets.filter((t) => mine(t) && !closed(t));
  const queueTiles = queueCounts(ctx)
    .map(
      ([id, label, count, description, name]) =>
        `<button class="support-queue-tile" data-action="support-queue" data-queue="${id}"><span class="support-queue-icon">${icon(name)}</span><span class="support-queue-number mono">${count}</span><span class="support-queue-title">${label}</span><span class="small muted">${description}</span><span class="support-tile-arrow" aria-hidden="true">↗</span></button>`,
    )
    .join("");
  return (
    pageHead(
      "A clear view of every conversation.",
      "Support operations · Friday, 23 October 2026 · All timestamps UTC",
      link("Browse all tickets", "#/support/tickets", "primary"),
    ) +
    `
    <section class="support-welcome"><div><span class="support-eyebrow">AGENT WORKSPACE / SAMPLE DATA</span><h2>Good morning, Alex.</h2><p>Your queue is ready. Start with unassigned conversations or pick up where you left off.</p><div class="row">${badge("Support agent", "brand")}<span class="small muted">Customer care team · ${esc(AGENT)}</span></div></div><div class="support-welcome-mark" aria-hidden="true">${icon("support")}<span>Clarity.<br>Care.<br>Resolution.</span></div></section>
    <div class="support-queue-grid">${queueTiles}</div>
    <div class="support-overview-grid">${panel("Your active conversations", activeMine.length ? table(["Ticket", "Customer", "Category", "Priority", "Status", "Owner", "Updated", ""], ticketRows(activeMine.slice(0, 4), s.contextAllowed), { caption: "Sample tickets assigned to Alex Morgan" }) : empty("Your queue is clear", "Claim an unassigned ticket to start helping a customer."), btn("View my queue", "support-queue", 'data-queue="mine"', "ghost"))}
      <div class="stack">${panel("Next best action", `<div class="support-next-action"><span class="support-circle-number">01</span><h3>Give an unassigned ticket an owner.</h3><p class="muted">Claim a conversation, review the record, then send a clear first reply.</p>${btn("Open unassigned queue →", "support-queue", 'data-queue="unassigned"', "primary")}</div>`)}${panel("Your role, clearly defined", `<div class="support-boundary">${icon("shield")}<p>Investigate permitted context, communicate, and escalate to Super Admin when a decision requires their authority.</p></div><p class="small muted">Financial outcomes, trading restrictions, rankings and prize fulfillment remain with their authorized owners.</p>`)}</div></div>
    <p class="small muted">Counts are calculated from the tickets in this prototype. Service-level and response-time measurements are unavailable.</p>${feedback(s, ctx)}`
  );
}

function filters(s) {
  return `<form class="support-filter-form" data-action="support-filter"><div class="support-filter-top">${field("Search conversations", "query", "search", s.query, 'placeholder="Ticket, subject, customer or trader ID"')}${select(
    "Queue",
    "queue",
    [
      ["all", "All tickets"],
      ["open", "Open tickets"],
      ["unassigned", "Unassigned"],
      ["mine", "Assigned to me"],
      ["waiting", "Pending customer"],
      ["escalated", "Escalated"],
      ["resolved", "Resolved / closed"],
      ["urgent", "Urgent"],
    ],
    s.queue,
  )}${button("Apply filters", "support-filter-submit", "primary", 'type="submit"')}</div><details class="support-advanced-filters"><summary>Refine by status, priority, category, owner and date</summary><div class="support-filter-grid">${select("Status", "status", ["", "New", "Open", "Waiting on customer", "Waiting internal", "Escalated", "Resolved", "Closed"], s.status)}${select("Priority", "priority", ["", "Low", "Normal", "High", "Urgent"], s.priority)}${select("Category", "category", ["", "Trading", "Challenge", "Account", "KYC", "Payout", "Payment", "Competition", "Technical", "General"], s.category)}${select(
    "Assignment",
    "assignment",
    [
      ["", "Any owner"],
      ["me", "Assigned to me"],
      ["unassigned", "Unassigned"],
      ["other", "Another agent"],
    ],
    s.assignment,
  )}${field("From (UTC)", "from", "date", s.from)}${field("To (UTC)", "to", "date", s.to)}</div></details></form>`;
}

function directory(ctx) {
  const s = init(ctx);
  const matches = filtered(ctx);
  const pageSize = 6;
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  s.page = Math.min(s.page, pages);
  const visible = matches.slice((s.page - 1) * pageSize, s.page * pageSize);
  return (
    pageHead(
      "Ticket directory",
      "A focused workspace for every customer conversation.",
      btn("Reset filters", "support-reset"),
    ) +
    feedback(s, ctx) +
    panel(
      "Find the right conversation",
      filters(s),
      badge(`${matches.length} sample tickets`, "neutral"),
    ) +
    panel(
      s.queue === "all"
        ? "All conversations"
        : `${{ open: "Open", unassigned: "Unassigned", mine: "My", waiting: "Waiting", escalated: "Escalated", resolved: "Resolved", urgent: "Urgent" }[s.queue]} queue`,
      matches.length
        ? table(
            [
              "Ticket / subject",
              "Customer",
              "Category",
              "Priority",
              "Status",
              "Assigned agent",
              "Last update · UTC",
              "",
            ],
            ticketRows(visible, s.contextAllowed),
            { caption: `${matches.length} matching sample tickets` },
          )
        : empty(
            "No conversations match these filters.",
            "Try another customer, status or date range.",
            btn("Clear all filters", "support-reset"),
          ),
      "",
      "support-directory-panel",
    ) +
    `<nav class="support-pagination" aria-label="Ticket pagination"><span class="small muted">${matches.length ? (s.page - 1) * pageSize + 1 : 0}–${Math.min(s.page * pageSize, matches.length)} of ${matches.length} tickets</span><div class="row">${btn("← Previous", "support-page", `data-page="${s.page - 1}" ${s.page <= 1 ? "disabled" : ""}`)}<span class="small mono">Page ${s.page} / ${pages}</span>${btn("Next →", "support-page", `data-page="${s.page + 1}" ${s.page >= pages ? "disabled" : ""}`)}</div></nav><p class="small muted">Pagination in this preview operates on the sample conversations.</p>`
  );
}

function actionControls(t, s) {
  const blocked = !!s.pending || !!s.uncertain;
  const controls = [];
  if (unassigned(t))
    controls.push(
      btn(
        "Claim ticket",
        "support-lifecycle",
        `data-kind="claim" data-ticket="${esc(t.id)}" ${blocked ? "disabled" : ""}`,
        "primary",
      ),
    );
  if (mine(t))
    controls.push(
      btn(
        "Release",
        "support-lifecycle",
        `data-kind="release" data-ticket="${esc(t.id)}" ${blocked ? "disabled" : ""}`,
      ),
      btn(
        "Transfer",
        "support-lifecycle",
        `data-kind="transfer" data-ticket="${esc(t.id)}" ${blocked ? "disabled" : ""}`,
      ),
    );
  if (!/escalated/i.test(t.status))
    controls.push(
      btn(
        "Escalate",
        "support-lifecycle",
        `data-kind="escalate" data-ticket="${esc(t.id)}" ${blocked ? "disabled" : ""}`,
      ),
    );
  if (closed(t))
    controls.push(
      btn(
        "Reopen ticket",
        "support-lifecycle",
        `data-kind="reopen" data-ticket="${esc(t.id)}" ${blocked ? "disabled" : ""}`,
      ),
    );
  else if (mine(t))
    controls.push(
      btn(
        "Resolve ticket",
        "support-lifecycle",
        `data-kind="resolve" data-ticket="${esc(t.id)}" ${blocked ? "disabled" : ""}`,
        "primary",
      ),
    );
  return `<div class="support-ticket-actions">${controls.join("")}</div>`;
}

function detail(ctx) {
  const s = init(ctx);
  const t = ctx.state.tickets.find((t) => t.id === ctx.detail);
  if (!t)
    return (
      pageHead(
        "Conversation unavailable",
        "This ticket was not returned in the permitted sample records.",
      ) +
      empty(
        "Ticket not found",
        "Choose a ticket from the directory.",
        link("Back to directory", "#/support/tickets", "primary"),
      )
    );
  const internal = s.mode === "note";
  const customerName = s.contextAllowed ? (t.customer ?? "Maya Chen") : "Customer";
  const draft = s.drafts[`${t.id}:${s.mode}`] ?? "";
  const blocked = !!s.pending || !!s.uncertain || (!internal && !mine(t));
  const related = ctx.state.tickets.filter(
    (ticket) => ticket.id !== t.id && (ticket.traderId ?? "PV-1042") === (t.traderId ?? "PV-1042"),
  );
  const messages = t.messages
    .map(
      (m) =>
        `<article class="support-message ${isInternal(m) ? "support-internal-note" : m.author === "trader" || m.author === "customer" ? "support-customer-message" : "support-agent-message"}"><div class="support-message-header"><span class="avatar">${isInternal(m) ? icon("lock") : esc(m.author === "trader" || m.author === "customer" ? customerName.slice(0, 1) : "A")}</span><div><strong>${esc(isInternal(m) ? "Internal note · Support only" : m.author === "trader" || m.author === "customer" ? customerName : AGENT)}</strong><span class="small muted">${isInternal(m) ? "Never visible to the customer" : m.author === "trader" || m.author === "customer" ? "Customer" : "Public support reply"}</span></div><time class="small muted">${esc(m.time ?? m.createdAt ?? "Time unavailable")}</time></div><p>${esc(m.text ?? m.body ?? "")}</p></article>`,
    )
    .join("");
  return (
    `<div class="support-breadcrumb"><a href="#/support/tickets">← Ticket directory</a><span>/</span><span class="mono">${esc(t.id)}</span></div>` +
    pageHead(
      t.subject,
      `${esc(t.id)} · Customer conversation · SAMPLE DATA`,
      badge(t.status, statusTone(t.status)) +
        (unassigned(t) && !closed(t)
          ? `<span class="support-mobile-primary">${btn("Claim ticket", "support-lifecycle", `data-kind="claim" data-ticket="${esc(t.id)}" ${s.pending || s.uncertain ? "disabled" : ""}`, "primary")}</span>`
          : ""),
    ) +
    feedback(s, ctx) +
    `
    <div class="support-ticket-workspace"><aside class="support-ticket-info stack">${panel(
      "Ticket information",
      kv([
        ["Ticket ID", `<span class="mono">${esc(t.id)}</span>`],
        ["Status", badge(t.status, statusTone(t.status))],
        ["Priority", badge(t.priority, statusTone(t.priority))],
        ["Category", esc(t.category)],
        ["Created · UTC", esc(t.created ?? "23 Oct 2026, 09:42 UTC")],
        ["Last update · UTC", esc(t.updated)],
        ["Assigned agent", esc(t.assigned || "Unassigned")],
      ]) + actionControls(t, s),
    )}${panel("References", `<div class="support-reference"><span class="small muted">Customer-reported account</span><span class="mono">${esc(t.accountId ?? "PV-25018")}</span></div>${t.category === "Payment" || t.category === "Billing" ? '<div class="support-reference"><span class="small muted">Customer-reported invoice</span><span class="mono">PV-INV-6032</span></div>' : ""}<p class="small muted">References aid investigation; they do not confirm ownership, payment settlement or entitlement.</p>`)}</aside>
    <section class="support-conversation">${panel("Conversation", `<div class="support-conversation-stream">${messages || empty("No messages returned", "Conversation evidence is unavailable.")}</div>`, `<span class="small muted">${t.messages.filter((m) => !isInternal(m)).length} public · ${t.messages.filter(isInternal).length} internal</span>`)}
      <section class="panel support-composer ${internal ? "support-note-composer" : ""}"><div class="support-composer-tabs" role="group" aria-label="Message visibility"><button data-action="support-mode" data-mode="reply" aria-pressed="${!internal}" class="${!internal ? "is-active" : ""}">${icon("mail")} Reply to customer</button><button data-action="support-mode" data-mode="note" aria-pressed="${internal}" class="${internal ? "is-active" : ""}">${icon("lock")} Internal note</button></div><form data-action="support-compose" data-ticket="${esc(t.id)}"><div class="support-composer-body">${textarea(internal ? "Internal note — visible to support agents only" : `Public reply to ${customerName}`, "message", draft, 'required maxlength="10000" placeholder="Write a clear, helpful message…"')}${!internal && !mine(t) ? alert("Claim this ticket to reply", "Public replies require ticket ownership. Internal notes have a separate permission.", "warning") : `<p class="small ${internal ? "warning" : "muted"}">${internal ? "This note stays inside the support workspace. It will not appear in the Trader Portal." : "Your reply will appear in the customer’s Trader Portal conversation."}</p>`}<div class="support-composer-footer">${select("Demo response outcome", "outcome", outcomes, s.outcome)}${button(internal ? "Add internal note" : "Send public reply", "support-compose-submit", internal ? "secondary" : "primary", `type="submit" ${blocked ? "disabled" : ""}`)}</div></div></form></section>
      ${panel(
        "Ticket history",
        `<ol class="support-history">${(t.history.length
          ? t.history
          : [
              {
                title: "Customer created the ticket",
                detail: "Initial message received. No assignment decision recorded.",
                time: t.created ?? "23 Oct 2026, 09:42 UTC",
              },
            ]
        )
          .slice()
          .reverse()
          .map(
            (item) =>
              `<li><span class="support-history-point"></span><strong>${esc(item.title)}</strong><p>${esc(item.detail ?? "")}</p><time class="small muted">${esc(item.time)}</time></li>`,
          )
          .join("")}</ol>`,
      )}</section>
    <aside class="support-customer-context stack">${panel(
      "Customer context",
      `<div class="support-customer-heading"><span class="avatar support-customer-avatar">${s.contextAllowed ? esc((t.customer ?? "Maya Chen").slice(0, 1)) : "?"}</span><div><h3>${s.contextAllowed ? esc(t.customer ?? "Maya Chen") : "Restricted customer"}</h3><span class="small mono muted">${s.contextAllowed ? esc(t.traderId ?? "PV-1042") : "Context unavailable"}</span></div></div>${
        s.contextAllowed
          ? kv([
              [
                "Contact",
                esc(
                  `${(t.customer ?? "maya.chen").toLowerCase().replace(/\s+/g, ".")}@example.test`,
                ),
              ],
              ["User state", badge("Active", "neutral")],
              ["Country", "Not returned in this sample"],
              ["Verification", "Verification unavailable"],
            ])
          : alert(
              "Permission required",
              "context.user.read is required for customer identity and contact context.",
              "warning",
            )
      }<p class="small muted">Sample contact details. Verification evidence is unavailable; contact visibility does not imply email verification.</p>${btn(s.contextAllowed ? "Demo: restrict customer context" : "Demo: permit customer context", "support-context", "", "ghost")}`,
    )}${panel("Account & payment context", `<span class="support-readonly-label">${icon("lock")} LIMITED SUPPORT READ</span><p>Authoritative account balances, payment settlement and trading eligibility are unavailable in this support workspace.</p><p class="small muted">Use the customer’s references to escalate. Customer statements remain unverified evidence.</p>`)}${panel("Related tickets", s.contextAllowed ? (related.length ? related.map((ticket) => `<a class="support-related-ticket" href="#/support/ticket/${encodeURIComponent(ticket.id)}"><span class="mono small">${esc(ticket.id)}</span><strong>${esc(ticket.subject)}</strong>${badge(ticket.status, statusTone(ticket.status))}</a>`).join("") : '<p class="small muted">No related tickets in this sample.</p>') : '<p class="small muted">Customer context permission is required.</p>')}${panel("Need a privileged decision?", `<p class="small muted">Escalation routes evidence to Super Admin. Support cannot change balances, settle payments, override trading risk, edit ranks or fulfill prizes.</p>${btn("Escalate with evidence", "support-lifecycle", `data-kind="escalate" data-ticket="${esc(t.id)}" ${s.pending || s.uncertain || /escalated/i.test(t.status) ? "disabled" : ""}`)}`)}</aside></div>`
  );
}

function queues(ctx) {
  const s = init(ctx);
  const tiles = queueCounts(ctx);
  const workflows = [
    [
      "01",
      "Unassigned → owned",
      "Choose a ticket, inspect the customer’s message and claim it. Another agent’s assignment must be respected.",
      "unassigned",
      "Claim a conversation",
    ],
    [
      "02",
      "Owned → clear next step",
      "Reply publicly or leave a distinctly private note. If another agent is better placed, transfer using their known agent ID.",
      "mine",
      "Open my conversations",
    ],
    [
      "03",
      "Specialist decision needed",
      "Add a reason and concise evidence summary. Escalation goes to Super Admin; it does not execute their decision.",
      "escalated",
      "Review escalations",
    ],
    [
      "04",
      "Resolved → reopened",
      "Resolve after the issue is addressed. When a permitted customer or agent reopens it, the conversation returns to Open.",
      "resolved",
      "Review resolved tickets",
    ],
  ];
  return (
    pageHead(
      "Every conversation has a next step.",
      "Move work forward with clear ownership and an evidence trail.",
      link("Ticket directory", "#/support/tickets", "primary"),
    ) +
    feedback(s, ctx) +
    `<div class="support-queue-strip">${tiles.map(([id, label, count]) => `<button data-action="support-queue" data-queue="${id}"><span>${label}</span><strong class="mono">${count}</strong><span aria-hidden="true">↗</span></button>`).join("")}</div><div class="support-workflow-grid">${workflows.map(([n, title, body, queue, label]) => `<article class="panel support-workflow"><span class="support-eyebrow">WORKFLOW ${n}</span><h2>${title}</h2><p>${body}</p>${btn(`${label} →`, "support-queue", `data-queue="${queue}"`)}</article>`).join("")}</div>${panel("Operational guardrails", `<div class="support-guardrails"><div><h3>Ownership is explicit.</h3><p>Public reply, release, transfer and resolution require the ticket to belong to this agent.</p></div><div><h3>Uncertainty stays visible.</h3><p>A lost response blocks further actions until the refreshed record can be reviewed.</p></div><div><h3>Privacy follows the message.</h3><p>Internal notes retain private visibility across the shared Trader–Support demo flow.</p></div></div>`)}`
  );
}

function competitions(ctx) {
  const s = init(ctx);
  const example = /^(PV-COMP-016|PV-ENTRY-0804|PV-25018)$/i.test(s.competition);
  let content = "";
  if (s.competitionLoaded)
    content = !example
      ? empty(
          "No competition context matched.",
          "Try PV-COMP-016, PV-ENTRY-0804 or PV-25018 to inspect the sample investigation.",
        )
      : `
    <div class="support-investigation-summary"><div><span class="support-eyebrow">OCTOBER TRADING COMPETITION</span><h2>One record. Every relevant piece of evidence.</h2><span class="mono small">PV-COMP-016 / PV-ENTRY-0804</span></div>${badge("Read-only investigation", "info")}</div>
    <div class="stats-row">${metric("Recorded rank", "#14", "Snapshot · 23 Oct 2026, 10:00 UTC")}${metric("Recorded score", "7.4200", "Exact sample score, not a live ranking")}${metric("Prize eligibility", "Undetermined", "Finalization evidence not available")}${metric("Entry status", "Active", "No disqualification recorded")}</div>
    ${panel(
      "Participant entry",
      kv([
        ["Competition", "PV-COMP-016 · October Trading Competition"],
        ["Entry", '<span class="mono">PV-ENTRY-0804</span>'],
        ["Public account", '<span class="mono">PV-25018</span>'],
        ["Participant type", "Trader"],
        ["Registered", "19 Oct 2026, 07:22 UTC"],
        ["Recorded profit", "7.4200% · SAMPLE DATA"],
        ["Recorded net P&L", "$1,855.00 · Simulated"],
        ["Maximum drawdown", "1.1800% · SAMPLE DATA"],
        ["Snapshot observed", "23 Oct 2026, 10:00 UTC"],
        ["Prize rank", "Not returned / not finalized"],
      ]),
      badge("Restricted context", "neutral"),
    )}
    <div class="grid-2">${panel("Ranking formula evidence", `<div class="support-evidence-note">${badge("Illustrative payload", "warning")}<p class="mono support-formula">score = profit_percent</p><p>Higher scores sort first. This sample shows a returned ranking configuration; it is not an assertion about a live competition’s policy.</p><dl class="support-evidence-values"><div><dt>Source field</dt><dd class="mono">rankingConfig</dd></div><div><dt>Snapshot</dt><dd>23 Oct 2026, 10:00 UTC</dd></div><div><dt>Tie-break evidence</dt><dd>Unavailable in this sample</dd></div></dl></div>`)}${panel("Disqualification evidence", `<div class="support-evidence-note">${badge("None recorded", "neutral")}<p>No latest disqualification record is present in this sample entry.</p><p class="small muted">An absent record is not independent proof that all risk and eligibility checks passed.</p></div>`)}
    ${panel("Correction history", `<ol class="support-history"><li><strong>Snapshot recalculated</strong><p>Sample correction COR-102: delayed execution evidence included. Score changed from 7.4000 to 7.4200.</p><time class="small muted">23 Oct 2026, 09:58 UTC · Recorded by competition worker</time></li></ol>`)}${panel("Reconciliation incidents", `${badge("1 open sample incident", "warning")}<h3 class="support-incident-title">INC-038 · Reward eligibility pending</h3><p>The final eligibility observation has not been returned. Communicate this as unresolved.</p><p class="small mono muted">Last observed: 23 Oct 2026, 10:00 UTC</p>`)}</div>
    ${panel(
      "Relevant trades",
      table(
        ["Execution", "Symbol", "Side", "Volume", "Closed · UTC", "Realized P&L"],
        [
          ["CT-9021", "EURUSD", "Buy", "0.30 lots", "23 Oct 2026, 09:45", "$42.00"],
          ["CT-9018", "GBPUSD", "Sell", "0.20 lots", "23 Oct 2026, 08:22", "−$18.00"],
        ],
        { caption: "Illustrative relevant trades from recentTrades context; simulated P&L" },
      ),
    )}
    ${panel("Relevant risk events", table(["Event", "Time · UTC", "Evidence", "Outcome"], [["RISK-144", "22 Oct 2026, 14:01", "Sample quote gap observation", badge("No breach decision returned", "neutral")]], { caption: "Sample recentRiskEvents context. Observations do not imply a risk decision." }))}`;
  return (
    pageHead(
      "Competition investigation",
      "Inspect the permitted record, explain the evidence and escalate unresolved questions.",
      badge("Read-only", "info"),
    ) +
    alert(
      "Support investigation scope",
      "Ranking and prize decisions belong to the authorized competition workflow. This workspace can inspect returned context only.",
      "info",
    ) +
    panel(
      "Look up competition context",
      `<form data-action="support-competition-search" class="support-lookup">${select(
        "Identifier type",
        "lookupType",
        [
          ["publicId", "Public ID"],
          ["competitionId", "Competition ID"],
          ["entryId", "Entry ID"],
        ],
        s.lookupType ?? "publicId",
      )}${field("Lookup value", "lookup", "text", s.competition, 'required placeholder="PV-COMP-016"')}${button("Find context", "support-competition-submit", "primary", 'type="submit"')}</form><p class="small muted">Sample lookup IDs: PV-COMP-016 · PV-ENTRY-0804 · PV-25018. Use the reference provided with the case.</p>`,
    ) +
    content
  );
}

function security(ctx) {
  const s = init(ctx);
  if (s.securityState === "denied")
    return (
      pageHead(
        "Security & sessions",
        "Support access must be confirmed before session records can be shown.",
      ) +
      alert(
        "Session access denied",
        "This sample session no longer has permission to read the security resource. Session metadata and mutations are unavailable until reauthentication.",
        "negative",
      ) +
      panel(
        "Restore access",
        `<p>Review the security error state or return to the separate support sign-in flow.</p><div class="row">${link("Sign in again", "#/support/login", "primary")}${btn("Restore sample permission", "support-security-state", 'data-state="ready"')}</div>`,
      )
    );
  const sessions = [
    {
      id: "SUP-SESSION-401",
      label: "Chrome · Linux",
      current: true,
      created: "23 Oct 2026, 07:50 UTC",
      active: "23 Oct 2026, 10:18 UTC",
      expires: "23 Oct 2026, 19:50 UTC",
      device: "support-workstation-01",
      ua: "Chrome 141 · Linux x86_64",
    },
    {
      id: "SUP-SESSION-398",
      label: "Safari · macOS",
      current: false,
      created: "22 Oct 2026, 15:20 UTC",
      active: "22 Oct 2026, 17:03 UTC",
      expires: "23 Oct 2026, 15:20 UTC",
      device: "support-workstation-02",
      ua: "Safari 26 · macOS",
    },
  ];
  return (
    pageHead(
      "Security & sessions",
      "Know where your support workspace is open.",
      btn("Refresh sessions", "support-refresh-security"),
    ) +
    feedback(s, ctx) +
    (s.securityState === "denied"
      ? alert(
          "Session access denied",
          "This sample session no longer has permission to read the security resource. Reauthenticate before taking any session action.",
          "negative",
        )
      : "") +
    panel(
      "Your agent identity",
      `<div class="support-security-identity"><span class="avatar support-customer-avatar">AM</span><div><h3>${AGENT}</h3><p class="small muted">alex.morgan@example.test · Customer care team</p></div>${badge("Support agent", "brand")}</div><p class="small muted">Sample identity. Session scope is limited to this support account.</p>`,
    ) +
    panel(
      "Active support sessions",
      `<div class="support-session-list">${sessions
        .map((session) => {
          const revoked = s.revoked.includes(session.id);
          return `<article class="support-session"><span class="support-session-device">${icon("monitor")}</span><div class="support-session-main"><div class="row"><h3>${session.label}</h3>${badge(revoked ? "Revoked in sample" : session.current ? "Current session" : "Active sample session", revoked ? "neutral" : session.current ? "brand" : "info")}</div><span class="mono small muted">${session.id}</span>${kv(
            [
              ["Device ID", session.device],
              ["User agent", session.ua],
              ["Created", session.created],
              ["Last active", session.active],
              ["Expires", session.expires],
              ["Revoked", revoked ? (s.revokedAt ?? "Observed in sample") : "Not recorded"],
            ],
          )}</div>${btn(revoked ? "Revoked" : "Revoke session", "support-session", `data-session="${session.id}" ${revoked || s.pending || s.uncertain || s.securityState === "denied" ? "disabled" : ""}`)}</article>`;
        })
        .join("")}</div>`,
      badge("SAMPLE DATA", "neutral"),
    ) +
    panel(
      "Sign out everywhere",
      `<p>Revoke every support session, including this one. Successful confirmation returns this demo to the separate Support sign-in screen.</p>${btn("Sign out all support sessions", "support-session", `data-session="all" ${s.pending || s.uncertain || s.securityState === "denied" ? "disabled" : ""}`, "danger")}`,
    ) +
    panel(
      "Security state preview",
      `<div class="row">${btn("Show authorization denied", "support-security-state", 'data-state="denied"')}${btn("Show session expired", "support-security-state", 'data-state="expired"')}${btn("Restore sample sessions", "support-security-state", 'data-state="ready"')}</div><p class="small muted">State previews operate only on this standalone artifact.</p>`,
    )
  );
}

function login(ctx) {
  const s = init(ctx);
  return `<div class="support-login-layout"><section class="support-login-editorial"><span class="support-eyebrow">PROP VENTURAS / SUPPORT OPERATIONS</span><h1>A focused space<br>for people<br>who help people.</h1><p>Every customer conversation deserves clarity, careful context and a clear next step.</p><div class="support-login-rule"></div><div class="row">${icon("shield")}<span class="small">Separate agent identity. Limited, explicit permissions.</span></div></section><section class="panel support-login-form"><span class="support-readonly-label">${icon("support")} SUPPORT AGENT ACCESS</span><h2>Welcome back.</h2><p class="muted">Enter the sample support workspace.</p>${s.loginState ? alert(s.loginState === "expired" ? "Session expired" : s.loginState === "locked" ? "Too many attempts" : "Sign-in not confirmed", s.loginState === "expired" ? "Sign in again to continue the demo. Unsaved drafts stay only in memory." : s.loginState === "locked" ? "This is a sample rate-limit state. Choose the confirmed scenario when ready to continue." : "The sample request was rejected. No authenticated access was confirmed.", "negative") : ""}<form data-action="support-login" class="stack">${field("Agent email", "email", "email", "alex.morgan@example.test", 'required autocomplete="off"')}${field("Demo passphrase", "passphrase", "password", "", 'autocomplete="off" placeholder="Optional — do not enter a real password"')}${select(
    "Demo authentication outcome",
    "result",
    [
      ["success", "Confirmed sample agent session"],
      ["failure", "Invalid credentials"],
      ["locked", "Rate limited"],
    ],
    "success",
  )}${button("Enter support workspace", "support-login-submit", "primary", 'type="submit"')}<p class="small muted">Standalone prototype. No credentials are sent, saved or validated. Production authentication requires the support login endpoint and session confirmation.</p></form><a class="small" href="#/trader/login">Looking for the Trader Portal? →</a></section></div>`;
}

export function render(ctx) {
  init(ctx);
  return (
    { overview, tickets: directory, queues, ticket: detail, competitions, security, login }[
      ctx.page
    ] ?? overview
  )(ctx);
}

function findTicket(ctx, id) {
  return ctx.state.tickets.find((t) => t.id === id);
}
function modalFields(kind, t, s) {
  const descriptions = {
    claim: "Assign this ticket to Alex Morgan. A confirmed claim enables public replies.",
    release: "Return this ticket to the unassigned queue. This changes ownership only.",
    transfer:
      "Transfer this ticket to an existing active agent. The source has no agent directory; use a known agent UUID.",
    escalate:
      "Route this ticket and its evidence to Super Admin. No financial or trading decision is made here.",
    resolve:
      "Record this conversation as resolved. Resolution is separate from permanently closing a ticket.",
    reopen: "Reopen the resolved or closed conversation as Open. Assignment is preserved.",
  };
  return `<form data-action="support-confirm-lifecycle" data-kind="${esc(kind)}" data-ticket="${esc(t.id)}" class="stack"><p>${descriptions[kind]}</p><div class="support-confirm-record"><span class="mono">${esc(t.id)}</span><strong>${esc(t.subject)}</strong><span>${esc(t.status)} · ${esc(t.assigned || "Unassigned")}</span></div>${kind === "transfer" ? field("Known active agent UUID", "target", "text", TRANSFER_ID, 'required pattern="[0-9a-fA-F-]{36}"') + '<p class="small muted">Sample target ID only. Production must validate the target agent and transfer permission.</p>' : ""}${kind !== "claim" ? textarea(kind === "escalate" ? "Reason for escalation" : "Reason / resolution note", "reason", "", kind === "escalate" ? 'required maxlength="2000"' : 'maxlength="2000"') : ""}${kind === "escalate" ? textarea("Evidence summary for Super Admin", "summary", "", 'required maxlength="10000"') : ""}${select("Demo response outcome", "outcome", outcomes, s.outcome)}<div class="row">${btn("Cancel", "support-close-modal")}${button(`Confirm ${kind}`, "support-confirm-lifecycle-submit", kind === "escalate" ? "danger" : "primary", 'type="submit"')}</div></form>`;
}

function allowed(kind, t) {
  return kind === "claim"
    ? unassigned(t)
    : ["release", "transfer", "resolve"].includes(kind)
      ? mine(t) && (kind !== "resolve" || !closed(t))
      : kind === "reopen"
        ? closed(t)
        : kind === "escalate"
          ? !/escalated/i.test(t.status)
          : false;
}

function applyOperation(operation, ctx) {
  const s = init(ctx);
  const time = now();
  if (operation.domain === "session") {
    if (operation.id === "all") {
      s.revoked = ["SUP-SESSION-401", "SUP-SESSION-398"];
      s.loginState = "expired";
      ctx.navigate("#/support/login");
    } else {
      if (!s.revoked.includes(operation.id)) s.revoked.push(operation.id);
      if (operation.id === "SUP-SESSION-401") {
        s.loginState = "expired";
        ctx.navigate("#/support/login");
      }
    }
    s.revokedAt = time;
    return;
  }
  const t = findTicket(ctx, operation.id);
  if (!t) return;
  if (operation.domain === "message") {
    if (!t.messages.some((m) => m.sampleMessageId === operation.key))
      t.messages.push({
        author: "support",
        text: operation.text,
        time,
        internal: operation.internal,
        sampleMessageId: operation.key,
      });
    s.drafts[`${t.id}:${operation.internal ? "note" : "reply"}`] = "";
    t.history.push({
      title: operation.internal ? "Internal note recorded" : "Public reply recorded",
      detail: operation.internal
        ? "Visible only to support agents."
        : "Visible in the customer conversation.",
      time,
    });
  } else {
    const previous = t.assigned;
    if (operation.kind === "claim") {
      t.assigned = AGENT;
      if (/new/i.test(t.status)) t.status = "Open";
    }
    if (operation.kind === "release") t.assigned = "Unassigned";
    if (operation.kind === "transfer") t.assigned = operation.target;
    if (operation.kind === "escalate") t.status = "Escalated";
    if (operation.kind === "resolve") t.status = "Resolved";
    if (operation.kind === "reopen") t.status = "Open";
    t.history.push({
      title: `${operation.kind[0].toUpperCase() + operation.kind.slice(1)} confirmed in sample`,
      detail:
        operation.kind === "transfer"
          ? `From ${previous} to ${operation.target}. ${operation.reason}`
          : operation.kind === "escalate"
            ? `Super Admin escalation. ${operation.reason} · ${operation.summary}`
            : operation.reason || "Agent lifecycle action recorded.",
      time,
    });
  }
  t.updated = time;
  t.date = time.slice(0, 10);
}

function startOperation(operation, result, ctx) {
  const s = init(ctx);
  if (s.pending || s.uncertain) return;
  s.outcome = result;
  s.feedback = null;
  s.pending = operation;
  ctx.closeModal();
  ctx.rerender();
  setTimeout(() => {
    s.pending = null;
    if (result === "failure")
      s.feedback = {
        title: "Request rejected",
        text: "The sample action failed. No change was applied. Review permissions, ownership and current evidence before retrying.",
        tone: "negative",
      };
    else if (result === "uncertain") s.uncertain = operation;
    else {
      applyOperation(operation, ctx);
      s.feedback = {
        title: "Confirmed in sample record",
        text: `${operation.label}. The local prototype record has been updated.`,
        tone: "positive",
      };
    }
    ctx.rerender();
  }, 750);
}

function formFor(el) {
  return el.tagName === "FORM" ? el : el.closest("form");
}
function dataFor(el) {
  const form = formFor(el);
  return form ? new FormData(form) : new FormData();
}

export function action(name, el, event, ctx) {
  if (!name.startsWith("support-")) return false;
  const s = init(ctx);
  if (name === "support-close-modal") {
    ctx.closeModal();
    return true;
  }
  if (name === "support-queue") {
    s.queue = el.dataset.queue;
    s.page = 1;
    s.query = "";
    s.status = "";
    s.priority = "";
    s.category = "";
    s.assignment = "";
    s.from = "";
    s.to = "";
    ctx.navigate("#/support/tickets");
    ctx.rerender();
    return true;
  }
  if (name === "support-reset") {
    Object.assign(s, {
      query: "",
      status: "",
      priority: "",
      category: "",
      assignment: "",
      from: "",
      to: "",
      page: 1,
      queue: "all",
    });
    ctx.rerender();
    return true;
  }
  if (name === "support-page") {
    s.page = Math.max(1, Number(el.dataset.page) || 1);
    ctx.rerender();
    return true;
  }
  if (["support-filter", "support-filter-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const data = dataFor(el);
    for (const key of [
      "query",
      "status",
      "priority",
      "category",
      "assignment",
      "from",
      "to",
      "queue",
    ])
      s[key] = String(data.get(key) ?? "");
    if (s.from && s.to && s.from > s.to) {
      s.feedback = {
        title: "Check the date range",
        text: "The from date must be on or before the to date.",
        tone: "negative",
      };
    } else s.feedback = null;
    s.page = 1;
    ctx.rerender();
    return true;
  }
  if (name === "support-mode") {
    const form = el.closest(".support-composer")?.querySelector("form");
    if (form)
      s.drafts[`${form.dataset.ticket}:${s.mode}`] = String(
        new FormData(form).get("message") ?? "",
      );
    s.mode = el.dataset.mode;
    ctx.rerender();
    return true;
  }
  if (name === "support-context") {
    s.contextAllowed = !s.contextAllowed;
    ctx.rerender();
    return true;
  }
  if (name === "support-lifecycle") {
    const t = findTicket(ctx, el.dataset.ticket);
    const kind = el.dataset.kind;
    if (!t || s.pending || s.uncertain) return true;
    if (!allowed(kind, t)) {
      ctx.toast("This action is unavailable for the current ownership or status.");
      return true;
    }
    ctx.modal(`${kind[0].toUpperCase() + kind.slice(1)} ticket`, modalFields(kind, t, s));
    return true;
  }
  if (["support-confirm-lifecycle", "support-confirm-lifecycle-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const form = formFor(el);
    const data = dataFor(el);
    const t = findTicket(ctx, form.dataset.ticket);
    const kind = form.dataset.kind;
    if (!t || s.pending || s.uncertain || !allowed(kind, t)) {
      ctx.toast("The record changed. Review current ownership and status.");
      return true;
    }
    const reason = String(data.get("reason") ?? "").trim();
    const summary = String(data.get("summary") ?? "").trim();
    const target = String(data.get("target") ?? "").trim();
    if (
      (kind === "transfer" &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target)) ||
      (kind === "escalate" && (!reason || !summary)) ||
      reason.length > 2000 ||
      summary.length > 10000
    ) {
      ctx.toast("Check the required reason, summary or agent UUID.");
      return true;
    }
    startOperation(
      {
        domain: "lifecycle",
        kind,
        id: t.id,
        reason,
        summary,
        target,
        label: `${kind[0].toUpperCase() + kind.slice(1)} ${t.id}`,
      },
      String(data.get("outcome") ?? "success"),
      ctx,
    );
    return true;
  }
  if (["support-compose", "support-compose-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const form = formFor(el);
    const data = dataFor(el);
    const t = findTicket(ctx, form.dataset.ticket);
    const internal = s.mode === "note";
    const text = String(data.get("message") ?? "").trim();
    if (!t || s.pending || s.uncertain || (!internal && !mine(t))) return true;
    if (!text || text.length > 10000) {
      ctx.toast("Enter a message of 1–10,000 characters.");
      return true;
    }
    s.drafts[`${t.id}:${s.mode}`] = text;
    startOperation(
      {
        domain: "message",
        id: t.id,
        text,
        internal,
        key: `sample-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        label: internal ? `Internal note for ${t.id}` : `Public reply to ${t.id}`,
      },
      String(data.get("outcome") ?? "success"),
      ctx,
    );
    return true;
  }
  if (name === "support-reconcile") {
    ctx.modal(
      "Review refreshed sample evidence",
      `<form data-action="support-confirm-reconcile" class="stack"><p>The previous response was lost. Choose what a fresh authoritative observation returns in this prototype.</p>${select(
        "Sample refresh observation",
        "observation",
        [
          ["present", "Requested change is present"],
          ["absent", "Confirmed no change was applied"],
          ["unknown", "Evidence still unavailable"],
        ],
        "unknown",
      )}<p class="small muted">No new request is sent. A confirmed present message uses its original sample identifier to avoid duplicates.</p><div class="row">${btn("Cancel", "support-close-modal")}${button("Review observation", "support-confirm-reconcile-submit", "primary", 'type="submit"')}</div></form>`,
    );
    return true;
  }
  if (["support-confirm-reconcile", "support-confirm-reconcile-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const observation = String(dataFor(el).get("observation"));
    const op = s.uncertain;
    ctx.closeModal();
    if (op && observation !== "unknown") {
      if (observation === "present") applyOperation(op, ctx);
      s.uncertain = null;
      s.feedback = {
        title:
          observation === "present" ? "Change observed in refreshed sample" : "No change observed",
        text:
          observation === "present"
            ? "The refreshed sample record contains the requested change. This does not independently identify which actor completed it."
            : "The sample evidence confirms that no change was applied. Review the record before a new attempt.",
        tone: observation === "present" ? "positive" : "info",
      };
    }
    ctx.rerender();
    return true;
  }
  if (["support-competition-search", "support-competition-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const data = dataFor(el);
    s.competition = String(data.get("lookup") ?? "").trim();
    s.lookupType = String(data.get("lookupType"));
    s.competitionLoaded = true;
    ctx.rerender();
    return true;
  }
  if (name === "support-session") {
    if (s.pending || s.uncertain || s.securityState === "denied") return true;
    ctx.modal(
      el.dataset.session === "all"
        ? "Sign out all support sessions?"
        : "Revoke this support session?",
      `<form class="stack" data-action="support-confirm-session" data-session="${esc(el.dataset.session)}"><p>${el.dataset.session === "all" ? "Every support session, including the current one, will lose access after confirmed revocation." : "The selected support session will lose access after confirmation. Revoking the current session returns to sign in."}</p>${select("Demo response outcome", "outcome", outcomes, s.outcome)}<div class="row">${btn("Cancel", "support-close-modal")}${button("Confirm session revocation", "support-confirm-session-submit", "danger", 'type="submit"')}</div></form>`,
    );
    return true;
  }
  if (["support-confirm-session", "support-confirm-session-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const form = formFor(el);
    if (s.pending || s.uncertain || s.securityState === "denied") return true;
    startOperation(
      {
        domain: "session",
        id: form.dataset.session,
        label:
          form.dataset.session === "all"
            ? "All support sessions revoked"
            : "Support session revoked",
      },
      String(dataFor(el).get("outcome") ?? "success"),
      ctx,
    );
    return true;
  }
  if (name === "support-refresh-security") {
    s.feedback = {
      title: "Sample session evidence refreshed",
      text: "The displayed local sample records have been re-read. Revoked sessions remain revoked.",
      tone: "info",
    };
    ctx.rerender();
    return true;
  }
  if (name === "support-security-state") {
    s.securityState = el.dataset.state;
    if (s.securityState === "expired") {
      s.loginState = "expired";
      ctx.navigate("#/support/login");
    } else ctx.rerender();
    return true;
  }
  if (["support-login", "support-login-submit"].includes(name)) {
    if (event.type !== "submit") return true;
    event.preventDefault();
    const result = String(dataFor(el).get("result"));
    if (result === "success") {
      s.loginState = "";
      s.securityState = "ready";
      s.revoked = s.revoked.filter((id) => id !== "SUP-SESSION-401");
      ctx.navigate("#/support/overview");
      ctx.toast("Sample support session entered. No credentials were transmitted.");
    } else {
      s.loginState = result;
      ctx.rerender();
    }
    return true;
  }
  return false;
}
