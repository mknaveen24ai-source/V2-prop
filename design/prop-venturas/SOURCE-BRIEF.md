# PROP VENTURAS — COMPLETE PLATFORM UI/UX MASTER DESIGN BRIEF

> **2026-11-08: historical prototype brief; current policy: [rolling model policy](../../docs/01-product/rolling-model-policy.md), [evaluation rules](../../docs/01-product/evaluation-rules.md), [funded rules](../../docs/01-product/funded-rules.md) and [business model](../../docs/01-product/business-model.md).** This brief records design intent for a prototype. Where it names the earlier calendar-billing window, the $9 to $99 prices, flat unlock charges, the 30-day inactivity rule or the unlimited-duration label, that text is retired and the current documents govern. No prototype value is a product, price or policy claim.

## 1. Your role and mission

Act as a world-class fintech product designer, trading-platform UX architect, design-system engineer, and Figma prototyping expert.

Design a complete, premium, highly usable, responsive web application for **PROP VENTURAS**, a simulated proprietary trading evaluation platform.

I need THREE complete, independently navigable application experiences:

1. **TRADER PORTAL** — Customer-facing dashboard, challenge purchasing, trading and account management.
2. **ADMIN PORTAL** — Internal business operations, compliance, financial review, platform control and governance.
3. **CUSTOMER SUPPORT PORTAL** — Agent workspace for managing trader tickets, communications and escalations.

This is not a landing-page project. Design the entire application experience, including all existing routes, relevant screens, tables, forms, settings, dialogs, navigation and interactive states.

Every page must have real informational purpose.

**Most important requirement:**

Do not simply draw attractive cards. Design complete user journeys.

For example, when a trader chooses a challenge account:

- Display the available account sizes.
- Make each account option visibly selectable.
- Update the selected account details.
- Display the selected weekly price.
- Explain the trading rules.
- Present the next action.
- Connect that action to the checkout prototype.
- Show payment, pending, successful and failed outcomes.

Apply this same interaction depth across the platform.

## 2. Brand and visual direction

Brand: **PROP VENTURAS**

Brand personality: Trustworthy, sophisticated, professional, international, transparent, precise, and trader-first.

Design style:

- Premium Swiss-inspired minimalism.
- Fintech-grade visual hierarchy.
- Modern trading terminal aesthetics.
- Beautiful but practical data visualization.
- Distinctive custom components, not generic AI dashboard designs.
- Restraint, generous spacing, careful typography and consistently aligned grids.
- Subtle animations and transitions.
- Strong readability for dense operational screens.

### Themes

**Dark theme**

- Deep black and graphite surfaces.
- Electric green brand accents.
- Soft grey borders.
- Carefully differentiated surface layers.
- White and muted grey typography.

**Light theme**

- Clean off-white surfaces.
- Subtle neutral backgrounds.
- Dark typography.
- Controlled green highlights.

Use separate semantic colors for positive, negative, warning, pending and neutral statuses. Brand green must not automatically mean financial profit or success.

Create both dark and light variants.

### Typography and layout

- Clear headings and compact dashboard typography.
- Monospaced or tabular numerals for financial data.
- Consistent 8-point spacing system.
- Accessible touch targets.
- Beautiful responsive tables.
- Consistent cards, chart panels, drawers, dialogs and form elements.
- Polished empty, error, loading and disabled states.

Avoid excessive glassmorphism, giant gradients, irrelevant decorations or decorative charts.

## 3. Figma deliverables

Organize the design into these sections:

1. Design system and components
2. Trader Portal
3. Admin Portal
4. Customer Support Portal
5. Mobile and tablet layouts
6. Interactive prototypes
7. Error, loading, empty and security states
8. Developer handoff specifications

Create named frames, reusable components, component variants and Auto Layout structures.

Target frames:

- Desktop: 1440px
- Laptop: 1280px
- Tablet: 768px–1024px
- Mobile: 390px, with support for narrower widths

For each major page, provide a desktop design and mobile adaptation.

Use real UI copy rather than lorem ipsum. Mark illustrative customer records and metrics as SAMPLE DATA.

---

# PART A — TRADER PORTAL

## A1. Global trader navigation

Create a premium trading dashboard shell with:

- Prop Venturas logo.
- Responsive collapsible sidebar.
- Overview.
- Challenges.
- Trading Terminal.
- Trade History.
- Analytics.
- Weekly Subscriptions.
- Funded Accounts.
- Payouts.
- Competitions.
- Affiliates.
- KYC.
- Support.
- Profile.
- Security.

Header should include:

- Current page title.
- Account/challenge switcher.
- Notifications or operational alerts when relevant.
- Theme toggle.
- Trader profile menu.
- Sign-out.

The account switcher must support multiple challenge accounts and visibly update the selected account throughout account-specific screens.

Do not show the same balance for every account.

## A2. Trader dashboard / Overview

**Purpose:** Give the trader an immediate understanding of their current account and what they should do next.

### Header

- Welcome message.
- Selected challenge/account.
- Account ID.
- Account type.
- Current status.
- Shortcut to trading.

### Financial summary

Display:

- Starting account balance.
- Current balance.
- Current equity.
- Floating P&L.
- Realized P&L.
- Current profit percentage.
- Profit target.
- Remaining profit to target.
- Daily loss limit and current reference.
- Maximum drawdown floor.
- Remaining risk buffer.

### Progress

- Profit target progress bar.
- Consistency percentage.
- Trading eligibility status.
- Account qualification status.
- Review state.

### Additional widgets

- Equity history graph.
- Daily P&L bars.
- Recent trading activity.
- Recent closed trades.
- Best and worst recent trade.
- Weekly subscription status.
- Important account notifications.
- Quick actions: Start Trading, View Analytics, Renew Subscription, Contact Support.

If a trader has multiple accounts, show a compact account overview and selectable account tiles.

### Important screen states

- No account purchased.
- Active evaluation.
- Target reached but still trading.
- Consistency requirement not satisfied.
- Qualification under review.
- Challenge failed.
- Subscription locked or expired.
- Funded account active.
- Temporarily restricted trading.

Each state should change the dashboard's primary message and available CTA appropriately.

## A3. Challenges — Account selection page

**This page must be highly polished and fully interactive.**

### Main heading

"Choose Your Challenge"

Subtitle:
"Select your account size and begin your One-Step evaluation."

### Current evaluation product

Model: weekly rolling evaluation, One-Step or Two-Step (see the current policy documents above).

Create five large, beautiful, selectable challenge cards per plan (account sizes $10,000, $25,000, $50,000, $100,000 and $200,000). Weekly prices come from the exact ten-price table in the [business model](../../docs/01-product/business-model.md); the prototype must not invent prices.

Each card contains:

- Account size.
- Weekly fee.
- One-Step evaluation label.
- Profit target.
- Daily maximum loss.
- Maximum trailing drawdown.
- Consistency requirement.
- Subscription coverage and deadlines.
- Availability status.
- Select button.

### Rules panel

For the current evaluation model, display:

- Profit target: 12% (One-Step); 6% then 6% (Two-Step).
- Daily loss allowance: 2%.
- Maximum drawdown: 4% trailing.
- Consistency: maximum 35%, inclusive.
- Minimum trading days: 0.
- Duration: continuous while the subscription is active (no maximum duration).
- News trading during evaluation: Allowed.
- One phase for One-Step; two phases for Two-Step.

Clearly explain that there is no maximum duration but weekly billing, risk rules, the 240-hour inactivity and unpaid windows and account restrictions still apply.

### Interactive behavior

When the user selects the $25,000 account:

- Highlight the $25K card.
- Remove selected styling from the others.
- Update the selection summary.
- Update the displayed weekly fee to $19.
- Update all account-specific example amounts.
- Activate the correct checkout button.
- Show a concise rules disclosure.

Repeat for all five tiers.

Include:

- Account size segmented selector.
- Product detail panel.
- Rule comparison view.
- Purchase/renewal-window notice.
- Terms acknowledgement.
- Continue to Checkout CTA.

Do not show unavailable products as purchasable.

### Detailed account-information dialog

Clicking "View Rules" should open a side drawer or modal containing:

- Evaluation objectives.
- Daily-risk formula explanation.
- Trailing-risk formula explanation.
- Consistency definition.
- Permitted trading styles.
- Billing schedule.
- Qualification and Admin-review process.
- Key disclaimers.

The purchase button is active only when the mock scenario satisfies the applicable purchase window and eligibility.

## A4. Challenge checkout page

Create a two-column checkout layout.

**Left column**

- Selected challenge.
- Account size.
- Weekly subscription model.
- Key rules.
- Coupon entry.
- Applicable affiliate/referral code.
- Terms acknowledgement.
- Billing schedule.

**Right column**

- Order summary.
- Base weekly price.
- Discount.
- Final amount.
- Payment method.
- Purchase eligibility notice.
- Pay/Continue button.

Display weekend purchase and renewal rules clearly.

Do not invent refundable terms or payment methods.

Add coupon validation states:

- Valid coupon.
- Invalid coupon.
- Expired coupon.
- Not applicable.
- Verification pending.

## A5. Cryptocurrency payment and invoice status

Create a professional crypto invoice interface.

Show:

- Order ID.
- Invoice ID.
- Payment provider.
- Payment amount.
- Selected cryptocurrency and network, when returned by the provider.
- Wallet payment address.
- QR code placeholder.
- Copy address action.
- Invoice expiry.
- Status badge.
- Refresh status.
- Back to subscriptions.
- Contact support.

### Payment status variants

Design separate states for:

- Invoice being created.
- Awaiting payment.
- Payment detected.
- Confirmation pending.
- Payment confirmed.
- Account provisioning.
- Challenge activated.
- Invoice expired.
- Payment failed.
- Manual review.
- Network unavailable.
- Settlement outcome uncertain.

Important: Never treat payment detection as successful settlement. Account activation must remain distinct from payment confirmation.

## A6. Weekly subscriptions and renewals

Create a subscription management page.

Information per account:

- Account ID.
- Account size.
- Weekly fee.
- Evaluation or funded stage.
- Current entitlement.
- Paid-through date.
- Renewal deadline.
- Next available payment window.
- Billing lock status.
- Separate trading/risk status.
- Renewal eligibility.
- Relevant payment history.

Actions:

- Renew subscription.
- Unlock funded account when eligible.
- Apply coupon.
- View invoice.
- View payment status.
- View previous transactions.

Explain that purchases and renewals are available every day in one- to four-week selections and are subject to server eligibility.

Show the separately purchased Funded subscription separately from ordinary evaluation renewal charges.

Design locked, active, expired, ineligible and payment-pending states.

## A7. Trading Terminal

Create a sophisticated, realistic multi-panel trading workspace inspired by professional desktop trading platforms, without copying another company's visual identity.

### Desktop structure

**Left: Market Watch**

- Symbol search.
- Symbol list.
- Bid.
- Ask.
- Spread.
- Price movement.
- Session availability indicator.

**Center: Trading Chart**

- Candlestick chart.
- Symbol and timeframe selectors.
- Price scale.
- Time scale.
- Crosshair.
- Volume display where supported.
- Indicators/tools area.
- Buy/sell position markers.
- Entry, stop-loss and take-profit markers.
- Existing order levels.
- Fullscreen chart control.

**Right: Order Entry**

- Current symbol.
- Buy/Sell selection.
- Order type.
- Lot/volume field.
- Price field when applicable.
- Stop loss.
- Take profit.
- Estimated exposure/margin where supported.
- Place order button.

**Bottom: Trading workspace tabs**

- Open Positions.
- Pending Orders.
- Trade History.
- Account context.

### Open positions table

Columns:

- Symbol.
- Direction.
- Volume.
- Entry price.
- Current executable-side price.
- Stop loss.
- Take profit.
- Floating P&L.
- Status.
- Actions.

Actions:

- Full close.
- Partial close.
- Modify protection.

### Pending orders

- Order ID.
- Symbol.
- Order type.
- Trigger/requested price.
- Volume.
- Status.
- Cancel action.

### Critical terminal states

- Live connection.
- Connecting.
- Reconnecting.
- Stale quotes.
- Market closed.
- Insufficient margin.
- Risk unavailable.
- Billing lock.
- Trading restricted.
- Account breached.
- Pending order submission.
- Order rejected.
- Request acknowledged but fill unconfirmed.
- Position closing.
- Uncertain execution response.

Execution and risk outcomes must not be presented as guaranteed just because a button was clicked.

### Mobile terminal

Do not squeeze the desktop layout onto a phone.

Create:

- Compact market header.
- Large trading chart.
- Buy/Sell action bar.
- Order-entry bottom sheet.
- Separate Positions and Orders tabs.
- Full-screen chart option.
- Risk summary drawer.

## A8. Trade History

Create a complete trade-history screen with:

- Account selector.
- Date-range filter.
- Symbol filter.
- Buy/Sell filter.
- Closed-trade history table.
- Executed volume.
- Entry and exit prices.
- Open/close timestamps.
- Commission/swap.
- Gross and net realized P&L.
- Total trades.
- Winning trades.
- Losing trades.
- Export action only when supported.

Clicking a trade opens a detailed trade drawer with execution and position information.

Include filtering, pagination and empty states.

## A9. Advanced Trader Analytics

Create an analytics workspace with beautiful but accurate charts.

### Summary metrics

- Total closed trades.
- Win rate.
- Average winning trade.
- Average losing trade.
- Profit factor.
- Expectancy.
- Net realized P&L.
- Best trade.
- Worst trade.
- Long/short performance.

### Charts

- Equity curve.
- Cumulative realized P&L.
- Daily performance bars.
- Profit/loss distribution.
- Symbol-wise performance.
- Long-versus-short comparison.
- Trading activity over time.
- Win/loss breakdown.

### Interactions

- Account selector.
- Time-period selector.
- Symbol filter.
- Chart/table toggle.
- Accessible values table.
- Hover tooltips.
- Drilldown when supported.

All amounts must be clearly identified as illustrative in the Figma prototype.

Never invent financial values where source data is unavailable.

## A10. Funded Accounts

Create a funded-account workspace.

Show:

- Funded account ID.
- Starting funded size.
- Current balance.
- Equity.
- Current status.
- Permanent static risk floor.
- Available risk buffer.
- Inactivity deadline.
- Next payout eligibility.
- KYC readiness.
- Billing status.
- Trading restrictions.

Current funded risk policy:

- No daily funded drawdown.
- 2% static maximum loss floor from original funded principal.
- No trailing funded drawdown.
- No funded profit target.
- Inactivity rule: 240 continuous hours without a qualifying order or trade event; unpaid 240 hours after expiry also closes the account.

Actions:

- Open Terminal.
- View Payouts.
- View Subscription.
- View Restrictions.

Show activated, pending activation, billing locked, payout locked, restricted and failed statuses.

## A11. Payouts

Create a premium payout workspace.

### Payout summary

- Selected funded account.
- Account balance.
- Eligible gross profit.
- Minimum gross payout.
- Current trader share.
- Next eligible date.
- Existing pending request.
- KYC status.
- Billing lock state.

### Request form

- Requested gross amount.
- Estimated trader net.
- Captured applicable share.
- Asset selection.
- Network selection.
- Wallet address.
- Confirm wallet address.
- Password confirmation.
- Submit request.

Use server-supplied eligibility, payout percentages, and minimums.

Do not hardcode a payout-share sequence where source specifications conflict.

### Payout history

- Payout ID.
- Date.
- Gross amount.
- Trader share.
- Trader net amount.
- Destination summary.
- Status.
- Payment evidence/reference when available.

Status examples:

- Requested.
- Under review.
- Approved.
- Rejected.
- Cancelled.
- Paid.
- Temporarily unavailable.

Show password confirmation and clear warnings before final request submission.

A payout request must not look like an immediate guaranteed transfer.

## A12. KYC / Identity Verification

Design a multi-step identity-verification interface.

Steps:

1. Personal information.
2. Address/contact information.
3. Identity document submission.
4. Review and confirmation.
5. Verification status.

Use fields consistent with the existing app rather than inventing unsupported document categories.

Show:

- Not submitted.
- Draft/incomplete.
- Submitted.
- Under review.
- Approved.
- Rejected.
- Resubmission required.

Include clear upload rules, validation, privacy explanation, and visible reviewer feedback where appropriate.

## A13. Competitions

Create a competition discovery dashboard.

For each competition card:

- Competition name.
- Competition status.
- Registration period.
- Start/end time.
- Entry type.
- Participant count.
- Prize information.
- View Details.
- Join Competition when eligible.

### Competition detail

- Competition overview.
- Rules.
- Allowed markets.
- Trading constraints.
- Registration status.
- Participation state.
- Official leaderboard preview.
- Reward map.
- Start/end information.

### Leaderboard

- Rank.
- Trader alias.
- Score.
- Profit.
- Net P&L.
- Drawdown.
- Status.
- Prize eligibility.

Design live and finalized standings distinctly.

### Prize request

Where eligibility exists, create the supported reward/payout destination flow with KYC gating.

## A14. Affiliate Dashboard

Show:

- Affiliate codes.
- Copy/share code action.
- Referral attribution information when exposed.
- Recorded commission history.
- Commission amount.
- Related payment status.
- Dates and pagination.

Do not invent an affiliate withdrawal mechanism or public leaderboard that is not supported.

## A15. Trader Support Center

### Ticket list

- Open tickets.
- Resolved tickets.
- Ticket ID.
- Subject.
- Category.
- Status.
- Last update.
- Create Ticket button.

### New ticket

- Category selector.
- Subject.
- Description.
- Relevant account/payment reference when appropriate.
- Submit button.

### Ticket conversation

- Customer-visible messages.
- Agent responses.
- Timestamps.
- Status.
- Reply composer.
- Reopen option when permitted.

Do not expose internal agent notes in trader-facing screens.

## A16. Trader Profile

Show:

- Name.
- Email.
- Trader ID.
- Country/contact details where supported.
- Email verification.
- Editable profile fields.
- Save changes.
- Validation errors.

## A17. Trader Security

Design:

- Security overview.
- Active sessions/devices.
- Login/security activity.
- Revoke individual session.
- Sign out everywhere.
- Password recovery link.
- Session-expiry states.

Use confirmation dialogs for destructive session actions.

## A18. Authentication

Create complete standalone screens for:

- Login.
- Registration.
- Email verification.
- Forgot password.
- Reset password.
- Invalid or expired reset link.
- Logged-out/session-expired state.

Use clear form validation, accessible password controls, success/error notifications and proper navigation.

---

# PART B — ADMIN PORTAL

The Admin Portal should feel like a sophisticated fintech operations control center.

Use a denser, more functional UI than the trader portal.

Admin navigation groups:

**Overview**

- Dashboard.
- Analytics.
- System Health.

**Customers & Accounts**

- Traders.
- Trading Accounts.
- Challenge Reviews.
- KYC.
- Funded Accounts.

**Financial Operations**

- Payments.
- Weekly Billing.
- Payouts.
- Coupons.
- Inventory.
- Bundle Orders.
- Weekly Tier Analytics.

**Trading Operations**

- News Calendar.
- Competitions.

**Administration & Security**

- Admin Users.
- Governance.
- Audit Logs.
- Security.
- Break-glass Controls.

Enforce clear visual distinction between read-only views and privileged actions.

## B1. Admin Dashboard

Create:

- Total traders.
- Active trading accounts.
- Active evaluations.
- Pending challenge reviews.
- Pending KYC cases.
- Funded accounts.
- Payment-review workload.
- Pending payout requests.
- Revenue metrics explicitly distinguished from profit.
- Operational workload indicators.
- Recent traders.
- Recent payments.
- Recent account activity.
- Security/operational notices.

Add date filters, search and links to detailed pages.

## B2. Trader Directory

Design a searchable trader table.

Columns:

- Trader display ID.
- Name.
- Email.
- Country.
- Email verification.
- Account status.
- Registration date.

Filters:

- Search.
- Country.
- Verification status.
- Account status.

Actions:

- View trader.
- Inspect related accounts.
- Navigate to relevant authorized account operations.

## B3. Trader Detail

Create a comprehensive trader profile screen.

Sections:

- Identity summary.
- Contact/verification status.
- Account status.
- Linked evaluations.
- Trading accounts.
- Purchased challenge orders.
- Payments.
- KYC cases.
- Funded accounts.
- Payout requests.
- Recorded risk breaches.
- Security sessions.
- Audit history.

Link each record to its appropriate detail page.

Do not collapse all trader history into one giant unstructured table.

## B4. Trading Account Register

Display:

- Account ID.
- Trader.
- Purpose.
- Lifecycle state.
- Balance.
- Equity.
- Open position count.
- Working order count.
- Execution count.
- Last update.

Filters and pagination.

## B5. Trading Account Detail

Create detailed tabs:

1. Overview.
2. Positions.
3. Orders.
4. Executions.
5. Purchased Rules.
6. Risk State.
7. Lifecycle Events.
8. Admin Audit.
9. Deletion Safety Preview.

Include authorized Lock and Unlock controls with:

- Reason.
- Confirmation.
- Permission checks.
- Revalidation warning.
- Outcome feedback.

Deletion safety is a preview only, not an unrestricted deletion action.

## B6. Payment Ledger

Show:

- Payment ID.
- Trader ID.
- Provider.
- Amount.
- Currency.
- Payment status.
- Manual review reason.
- Created/updated time.

Filters, search and pagination.

## B7. Payment Detail / Reconciliation

Create an investigation workspace.

Sections:

- Authoritative payment record.
- Invoice details.
- Transaction identifiers.
- Provider observations.
- Invoice family.
- Callback timeline.
- Reconciliation attempts.
- Inventory allocation.
- Fulfillment status.
- Audit trail.

Authorized actions:

- Reconcile.
- Request/manual review.
- Retry fulfillment if eligible.
- Allocate inventory when authorized.

Use confirmation dialogs, permission gates and evidence panels.

## B8. Challenge Review Queue

Display:

- Challenge attempt ID.
- Trader.
- Account size.
- Current status.
- Profit-target evidence.
- Consistency evidence.
- Account settlement state.
- Review timestamp.

Review detail must include:

- Purchased rules.
- Qualification snapshot.
- Flat-position/order evidence.
- Relevant historical risk evidence.
- Reviewer notes.
- Decision history.

Decision controls should reflect supported outcomes, including approval, hold and rejection.

A profit target alone must never be shown as automatic Admin approval.

## B9. KYC Review Queue

Display:

- Case ID.
- Trader.
- Submission number.
- Status.
- Submitted time.
- Assigned/reviewer information when available.

### KYC detail

- Applicant information.
- Submitted document previews.
- Verification checklist.
- Decision panel.
- Reason input.
- Review history.
- Audit timeline.

Use protected document-view interactions rather than exposing downloadable document URLs everywhere.

## B10. Funded Account Operations

Show:

- Pending funded activations.
- Active funded accounts.
- Restricted accounts.
- Failed accounts.
- Capacity indicators.
- KYC eligibility.
- Account size.
- Balance and equity.
- Permanent static floor.
- Inactivity deadline.

Create funded activation dialogue with reason and relevant prerequisite evidence.

## B11. Payout Management

Create a payout operations console.

Left:

- Filterable payout request list.

Right:

- Selected payout detail.

Detail includes:

- Trader.
- Funded account.
- Gross amount.
- Trader share.
- Net amount.
- Requested asset/network.
- Destination summary.
- Eligibility evidence.
- KYC state.
- History.
- Reviewer decision.

Actions should represent supported request-state transitions and PAID evidence recording.

Include:

- Approval or rejection where supported.
- Required reason.
- Reauthentication.
- Transfer reference fields.
- Explicit final confirmation.
- Audit evidence.

Do not pretend the platform automatically sends an external crypto transfer.

## B12. Weekly Billing & Friday Operations

Create an operational page with:

- Financial totals.
- Active weekly products.
- Subscriptions.
- Billing locks.
- Renewal/unlock payments.
- Payment settlement evidence.
- Worker processing status.
- Referral attribution.
- Affiliate commission records.
- Published instrument schedules.
- Friday close queue.
- Unresolved positions.
- Closure attempts and outcomes.

Create an authorized market-schedule publication interface if supported.

Show dangerous or unresolved trading conditions visibly.

## B13. Inventory and Sales Windows

Include:

- Product inventory summary.
- Sale windows.
- Create/edit sale window.
- Capacity.
- Reservations.
- Reservation expiry.
- Status.
- Transactional allocation actions where authorized.

## B14. Coupon Management

Create:

- Campaign list.
- Create coupon.
- Edit coupon.
- Percentage/fixed-discount selector.
- Eligible product restrictions.
- Validity period.
- Usage limits.
- Preview discount.
- Approval requirements.
- Campaign evidence/history.

Separate free grants, discounts and actual settled revenue.

## B15. Bundle Orders

Show:

- Order ID.
- Trader.
- Purchased items.
- Fulfillment state.
- Related payments.
- Inventory allocation.
- Problems requiring manual intervention.

Create a safe detail view for authorized inventory allocation.

## B16. Admin Analytics

Provide comprehensive business analytics across:

- Users.
- Challenge sales.
- Evaluation progression.
- Funded accounts.
- Payouts.
- Affiliate performance.
- Coupon performance.

Add:

- Date filters.
- Metric summary.
- Daily series.
- Detailed tables.
- Chart views.
- CSV export where supported.
- Metric definitions.
- Calculation-source information.
- Missing-data indicators.

### Metric drilldown screen

Create a separate detail page for each selected metric with:

- Exact authoritative value.
- Date range.
- Definition.
- Formula.
- Exclusions.
- Durable source.
- Data freshness.
- Related measures.
- Daily evidence.
- Symbol-based context where relevant.

## B17. Weekly Tier Analytics

Create a dedicated comparison table for the five current weekly challenge sizes.

Display:

- Account tier.
- Current weekly price.
- Sales activity.
- Account outcomes.
- Billing status breakdowns.
- Related aggregate metrics returned by the server.

Do not mix historical retired products into the live-sale catalog.

## B18. System Health

Create an operational monitoring dashboard.

Sections:

- Overall system readiness evidence.
- API dependencies.
- Database dependency.
- Realtime/market data status.
- Payment provider diagnostics.
- Payment reconciliation.
- Queue/backlog status.
- Worker activity.
- Error and warning indicators.
- Last observation timestamps.
- Relevant incident/evidence drilldowns.

Do not label a system healthy from missing evidence.

## B19. News Calendar

Design a UTC calendar management workspace.

Include:

- Week selector.
- Monday-to-Monday schedule.
- Create weekly draft.
- High-impact events.
- Exact UTC event times.
- Currency.
- Impact.
- Event description.
- Three-minute pre/post funded restriction preview.
- Review and confirm publication.
- Published events.
- Corrections/cancellations.
- Immutable history.

Funded news restrictions must be visually distinguished from evaluation news permissions.

## B20. Competition Administration

Create:

- Competition list.
- Create competition draft.
- Competition detail.
- Registration controls.
- Start/end controls.
- Participant records.
- Ranking tables.
- Scoring/rule configuration where supported.
- Reconciliation incidents.
- Finalization evidence.
- Reward fulfillment status.

Dangerous lifecycle actions require confirmation and audited reasons.

## B21. Admin Users

Create:

- Admin list.
- Roles.
- Permissions.
- Security status.
- Invitation creation.
- Invitation acceptance.
- Access-management dialogs.
- Access review.
- Session management.

Require visible fresh authorization for privileged changes.

## B22. Governance

Create:

- Access-review request form.
- Requested permission/role change.
- Requester.
- Target account.
- Reason.
- Approval status.
- Decision authorization.
- Four-eyes separation where required.
- History.

## B23. Audit Logs

Searchable audit table:

- Timestamp.
- Actor.
- Action.
- Target/entity.
- Request ID.
- Result.
- Detail.

Filters:

- Actor.
- Action.
- Entity type.
- Entity ID.
- Date range.
- Request ID.

Create a side panel showing an individual audit record.

## B24. Break-glass Operations

Create a visually distinctive emergency-control workspace.

Features:

- Break-glass status.
- Activation/revocation workflow.
- Global new-order halt control.
- Reason.
- Password.
- Authenticator code.
- Typed confirmation.
- Audit evidence.

Use severe-warning visual styling.

Never make this look like an ordinary toggle.

## B25. Balance Adjustment

Create:

- Account selector.
- Current balance.
- Requested target balance.
- Before/after preview.
- Estimated equity impact.
- Open-position warning.
- Risk-floor context.
- Approval request.
- Reason/reference fields.
- Fresh authentication.
- Explicit execution confirmation.

The UI must prominently show that this is a privileged audited financial operation.

## B26. Admin Security, Login and Invitation

Create:

- Admin login.
- Additional authentication steps where required.
- Admin invitation acceptance.
- Active admin sessions.
- Session revocation.
- Sign out all.
- Authorization denied.
- Session expired.

---

# PART C — CUSTOMER SUPPORT PORTAL

Create a calm, professional customer-support application designed for long working sessions.

Support users must not be given Admin-only financial or trading controls.

## C1. Support Overview

Create queue-summary cards:

- Open tickets.
- Unassigned tickets.
- Tickets assigned to me.
- Pending customer replies.
- Escalated tickets.
- Recently resolved tickets.

Provide prominent navigation to available ticket queues.

Use actual supported queue information; do not invent SLA metrics as real.

## C2. Ticket Directory

Design a powerful searchable table.

Columns:

- Ticket ID.
- Subject.
- Customer.
- Category.
- Priority.
- Status.
- Assigned agent.
- Last update.

Filters:

- Search.
- Status.
- Priority.
- Category.
- Assignment.
- Date range.

Support pagination and empty states.

## C3. Ticket Detail Workspace

Create a three-column desktop layout.

### Left column — Ticket information

- Ticket ID.
- Subject.
- Status.
- Priority.
- Category.
- Created time.
- Current assignment.
- Relevant account/payment reference when available.

### Center column — Conversation

- Customer messages.
- Support replies.
- Timestamps.
- Clearly differentiated message authors.
- Reply composer.
- Internal-note composer.
- Send action.

Internal notes must have a visibly different treatment and must never appear on the customer side of the prototype.

### Right column — Customer context

- Customer name.
- Trader ID.
- Verified contact context.
- Related accounts where permitted.
- Related tickets.
- Relevant account/payment status from permitted support reads.
- Relevant history.

### Available actions

- Claim ticket.
- Release ticket.
- Transfer assignment.
- Reply to customer.
- Add internal note.
- Escalate.
- Resolve.
- Reopen when authorized.

Each action needs visible pending, successful, failed and uncertain-outcome states.

## C4. Queue Workflow

Design agent workflows for:

- Unassigned ticket → Claim.
- Assigned ticket → Reply.
- Assigned ticket → Transfer.
- Ticket → Escalate.
- Ticket → Resolve.
- Resolved ticket → Reopen when allowed.

Use confirmation dialogs where appropriate.

## C5. Competition Context

Provide a restricted, read-only competition investigation interface.

Show:

- Competition lookup.
- Participant entry.
- Rank and score.
- Prize eligibility.
- Ranking formula.
- Disqualification evidence.
- Correction history.
- Relevant trades.
- Relevant risk events.
- Reconciliation incidents.

Support agents can inspect only the context their permissions allow.

Do not add rank editing or prize-payment actions.

## C6. Support Security

Create:

- Active support sessions.
- Session metadata.
- Session revocation.
- Sign out everywhere.
- Security error states.

## C7. Support Login

Create a separate support-agent login experience with clear role identity and security-first form design.

---

# PART D — REUSABLE COMPONENT LIBRARY

Build a coherent component system shared across the three portals.

Include:

### Navigation

- Sidebar.
- Collapsed sidebar.
- Header.
- Breadcrumbs.
- Mobile navigation drawer.
- Profile menu.
- Account selector.
- Tabs.
- Pagination.

### Data components

- Metric card.
- Equity chart.
- Candlestick chart area.
- P&L bar chart.
- Data table.
- Sortable table header.
- Filter row.
- Status badge.
- Progress indicator.
- Account summary.
- Activity timeline.
- Empty state.

### Forms

- Text input.
- Numeric input.
- Password field.
- Select/dropdown.
- Date selector.
- Search.
- Checkbox.
- Radio/segmented control.
- File upload.
- Validation feedback.
- Action confirmation.

### Dialogs

- Order submission confirmation.
- Position close.
- Partial close.
- Challenge selection.
- Payment review.
- KYC decision.
- Payout request.
- Account lock/unlock.
- Privileged Admin approval.
- Ticket escalation.
- Destructive or dangerous action.

### State variants

Every important component should demonstrate:

- Default.
- Hover.
- Focus.
- Selected.
- Disabled.
- Loading.
- Success.
- Warning.
- Error.
- Empty.
- Restricted.

---

# PART E — INTERACTIVE PROTOTYPE REQUIREMENTS

This project must be more than static screenshots.

Use connected clickable flows and component states to demonstrate real behavior.

## Flow 1 — Purchase a challenge

Login → Trader Dashboard → Challenges → Select $25K → Review Rules → Checkout → Apply Coupon → Create Invoice → Payment Pending → Payment Confirmed → Account Activated → Dashboard.

Account selection must update visible information.

## Flow 2 — Trade

Dashboard → Trading Terminal → Select Symbol → Enter Volume → Buy/Sell → Order Confirmation → Pending/Execution State → Open Position → Modify SL/TP → Close Position → Trade History.

Include rejected and unavailable market states.

## Flow 3 — Evaluation qualification

Active Challenge → Profit Target Reached → Eligibility Validation → Pending Admin Review → Admin Decision → KYC/Activation Requirements → Funded Account.

Do not visually imply that hitting a target alone completes funding.

## Flow 4 — Weekly subscription

Subscriptions → Select Account → Review Renewal → Apply Coupon → Invoice → Payment State → Updated Entitlement.

Include closed payment-window and locked-account branches.

## Flow 5 — Payout

Funded Account → Payout Eligibility → Request Form → Confirm Destination → Password Confirmation → Request Submitted → Admin Review → Recorded Outcome.

## Flow 6 — Customer support

Trader Creates Ticket → Agent Queue → Claim Ticket → Agent Reply → Trader Reply → Resolve → Reopen when allowed.

## Flow 7 — Admin review

Admin Dashboard → Challenge Reviews → Select Trader → Inspect Evidence → Decision Confirmation → Decision Recorded.

## Flow 8 — KYC review

Trader KYC Submission → Admin KYC Queue → Document Review → Decision → Trader Status Update.

## Flow 9 — Payment investigation

Admin Payments → Select Payment → View Provider Evidence → Reconcile/Review → Result → Audit Trail.

## Flow 10 — Competition

Competition Discovery → Details → Join → Leaderboard → Final Result → Reward Eligibility.

Create prototype connections for all ten flows.

---

# PART F — GLOBAL UX REQUIREMENTS

### Responsiveness

Every important page must work on mobile and tablet.

Use:

- Collapsible navigation.
- Mobile cards instead of unreadable wide tables where appropriate.
- Horizontal table scrolling when necessary.
- Bottom sheets for mobile trading actions.
- Full-screen detail views when needed.
- Accessible input sizes.

### Feedback

Show informative feedback for:

- Loading.
- Validation.
- Success.
- Failure.
- Authorization denial.
- Uncertain server response.
- Expired session.
- Missing data.
- Empty datasets.
- Disabled actions.
- Trading restrictions.
- Provider disconnection.

### Financial accuracy

- Distinguish simulated trading balances from actual purchase payments.
- Do not display simulated principal as withdrawable cash.
- Do not invent payment confirmations.
- Do not invent profit, payout eligibility, account passing or risk decisions.
- Backend authority determines financial states.
- Treat all Figma example values as illustrative.
- Use explicit UTC labels for platform times and relevant schedules.
- Display exact financial values outside chart approximations.

### Security and trust

- Role-based navigation.
- Privileged action confirmations.
- Read-only indicators.
- Clear review/audit evidence.
- No secret tokens or passwords displayed as mock data.
- No simulated Admin authority given to Support users.
- No fake regulatory endorsements, guaranteed payouts or fabricated testimonials.

### Brand consistency

Use the Prop Venturas name in all new design screens.

Historical Prop Venturas naming in the source code is an implementation detail, not the new visual brand.

---

# PART G — REQUIRED DESIGN OUTPUT

Produce the following:

1. Complete Trader Portal sitemap.
2. Complete Admin Portal sitemap.
3. Complete Customer Support Portal sitemap.
4. Shared design-system foundations.
5. Reusable components.
6. High-fidelity desktop screens for every route listed above.
7. Mobile variants for the major screens.
8. Dark and light themes.
9. Clickable challenge account selector.
10. Interactive checkout/payment states.
11. Interactive trading interface.
12. Trader-to-Support ticket flow.
13. Admin review/approval flows.
14. Financial and risk dashboards.
15. Table filters, dropdowns and modal interactions.
16. Empty, error, restricted, loading and success variants.
17. Well-organized frames, component names and developer-handoff specifications.

### Quality standard

Do not reduce complex pages to a title and three generic cards.

For every route, show:

- Actual purpose.
- Essential content.
- Information hierarchy.
- Inputs.
- Actions.
- User feedback.
- Supported states.
- Navigation destinations.
- Mobile behavior.

Design the portal around the real workflows of traders, compliance reviewers, financial operations staff, administrators and support agents.

### Completion strategy

Start by creating the shared design system and all three portal sitemaps.

Then work through the Trader Portal, Admin Portal and Support Portal in that order.

If the generation environment cannot create all pages in one pass, retain this full specification as the source of truth and build it in organized, clearly labelled batches. Do not silently omit routes or replace complex screens with generic placeholders.

**Final objective: Deliver a complete premium Prop Venturas platform design system and connected multi-role UI prototype that can later be implemented inside the existing React/Vite/TypeScript project without replacing its backend, financial controls or trading logic.**
