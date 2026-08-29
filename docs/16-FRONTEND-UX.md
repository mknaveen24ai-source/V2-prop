16 — Frontend UX

Applications: apps/web, apps/admin, apps/support
Primary trader goal: dense, professional trading UX without frontend-owned business truth

1. Trader Routes

/
 /register
 /verify-email
 /login
 /forgot-password
 /reset-password

/dashboard
/terminal
/accounts
/challenge-progress
/analytics
/trades
/competitions
/kyc
/payouts
/certificates
/support
/settings

No standalone Trading Journal page.

No standalone Notifications page.

2. Landing Page Order

Navbar
Hero
Live Transparency
Challenge Plans
How It Works
Platform Preview
Why Choose Us
Trading Conditions
Rules
Payouts
Security / Trust
Real Testimonials
FAQ
CTA
Footer

Never fabricate testimonials/statistics.

3. Global Trader Header

Desktop:

account selector;

Balance;

Equity;

P&L;

Daily Loss;

Max Loss;

Profit Target;

feed health;

notification bell;

profile.

4. Mobile Navigation

Primary:

Terminal
Dashboard
Analytics
Trades
More

More:

Accounts;

Challenge Progress;

Competitions;

KYC;

Payouts;

Certificates;

Support;

Settings.

5. Dashboard

Priority order:

account identity/status;

balance/equity/floating P&L;

challenge/funded progress;

risk limits;

today's metrics;

time remaining;

equity mini-chart;

analytics snapshot;

recent trades;

payout status.

Use clear status explanation, not unexplained colored dots only.

6. Terminal Layout

Desktop recommended:

Left: Watchlist
Center: Chart
Right: Order ticket
Bottom: Positions / Pending / History / Events

Must remain usable at laptop widths.

7. Order Ticket

Fields:

Market / Limit / Stop;

Buy / Sell;

symbol;

lot/volume;

entry price when applicable;

optional SL;

optional TP;

estimated margin;

estimated risk/profit.

Estimates are informational.

Final fill/risk comes from server.

8. Trading Feedback

After command:

Submitting
→ Accepted / Filled / Pending

or deterministic rejection:

Insufficient margin
Open-position limit reached
Feed unavailable
Account locked
News restricted
Symbol not tradable

Do not show generic "Something went wrong" when domain error exists.

9. Feed Status

Show:

LIVE
DELAYED/STALE
DISCONNECTED
RECOVERING

When stale:

visually mark quote stale;

disable new trading controls;

explain reason;

do not animate fake prices.

10. Position Row

Show:

symbol;

side;

volume;

entry;

current mark;

SL;

TP;

floating P&L;

open time;

actions.

Actions:

modify SL/TP;

partial close;

close.

11. Account Lock UX

Examples:

Scaling target reached — trading locked for payout
Scaling review pending
Account failed
Platform trading temporarily disabled
Feed unavailable

Disable controls server-consistently.

12. Challenge Progress

Show:

model;

phase;

public account ID;

target;

current net profit;

consistency;

daily floor;

max DD floor;

warnings;

phase start;

deadline;

review status.

13. Consistency UX

Explain:

Highest profitable day / Total net profit

Show:

current percentage;

required <=20%;

required total profit calculation.

Avoid framing it as a mysterious score.

14. Failed Challenge

Read-only page.

Show:

FAILED;

reason;

failed time;

rules at failure;

trade history;

reset price;

Reset CTA;

Buy New Challenge CTA.

15. Funded Mode Choice

Dedicated irreversible decision screen.

Two cards:

Non-Scaling

no scaling;

100% trader payout;

reset after breach.

Scaling

5 doublings;

+2% cycles;

50/50 until final;

90/10 final;

no reset.

Require:

checkbox acknowledgement
→ final confirmation

16. Scaling UX

Display:

current size;

scaling level n/5;

baseline;

+2% target;

cycle 1/2 or 2/2;

locked state;

payout state;

next proposed size;

review status.

17. Payout Request

Step flow:

Eligibility
→ Amount
→ Asset/Network
→ Wallet
→ Confirm Wallet
→ Review
→ Password
→ Submit

Scaling amount fixed.

Non-scaling amount selectable up to max.

18. Payout Confirmation

Final screen prominently shows:

amount;

asset;

network;

full wallet;

irreversible warning.

Wallet/confirm wallet mismatch blocks.

After submit, no edit CTA.

19. Payout History

Show:

payout ID;

amount;

asset/network;

status;

requested;

paid date.

Do not show TXID.

20. KYC

Step-by-step:

Personal details
→ Government ID
→ Selfie
→ Proof of address
→ Review
→ Submit

Show secure upload messaging.

Resubmission should clearly identify what needs correction.

21. Analytics

Major page.

Include:

summary;

equity/balance;

P&L heatmap;

calendar;

drawdown;

symbols;

sessions;

day/time;

long vs short;

risk;

duration;

streaks;

consistency.

Heatmap:

positive;

negative;

neutral.

Click day for detail.

22. Competitions

Show:

status;

registration;

countdown;

rules;

starting balance;

ranking;

prizes;

participant count;

leaderboard;

own rank.

Non-real test/demo entries visibly labeled.

23. Certificates

Card/list:

type;

date;

source;

download.

No verify/share-verification workflow at launch.

24. Notifications Bell

Top right.

Features:

unread badge;

latest list;

mark read;

mark all;

deep links.

No full notification route required.

25. Settings

Sections:

Profile
Security
Sessions
Preferences
Legal/consents

Security shows active sessions/device/IP.

26. Accessibility

Minimum:

keyboard navigation;

visible focus;

semantic controls;

labels;

sufficient contrast;

charts with text/table alternatives where critical;

no color-only status.

Target WCAG 2.1/2.2 AA where feasible.

27. Responsive Behavior

Design for:

mobile
tablet
laptop
desktop
wide trading display

Terminal may simplify panels, but core actions remain accessible.

28. Loading States

Use:

skeletons for pages;

explicit command progress;

reconnect state for realtime;

no indefinite spinners without context.

29. Error UX

Map domain errors to actionable language.

Example:

OPEN_POSITION_LIMIT_REACHED

"You already have 10 open positions on this challenge account. Close a position before opening another."

30. Confirmation UX

High-risk trader confirmations:

funded mode choice;

payout destination;

close all positions.

Admin critical confirmations are defined separately.

31. Public IDs

Always prefer human-facing IDs in user/support/admin UI:

#000000001
1S000001
2S1P000001
F0000001

Opaque internal IDs may remain in URLs/API where needed.

32. Performance UX

Realtime UI should:

update quotes 4–10/sec where active;

avoid rerendering entire dashboard per tick;

virtualize large lists;

paginate history;

lazy-load heavy analytics.

33. Acceptance Criteria

terminal usable without business logic in browser;

risk/account status clear;

irreversible decisions explicit;

payout wallet flow safe;

mobile navigation matches requirements;

feed outage visible;

human display IDs used consistently;

fake data presented as real.