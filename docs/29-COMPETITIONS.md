29 — Competitions

Application scope: Trader portal + SUPER_ADMIN
Entry model: Free only
Trading model: Isolated competition trading account
Principle: Competition rules must never silently inherit challenge or funded rules unless explicitly configured.

1. Purpose

Competitions are an acquisition, engagement, and retention feature.

They are designed to:

attract new traders;

increase trader activity;

promote the platform;

reward performance;

create social/leaderboard engagement;

generate challenge-conversion opportunities.

Competitions are not a direct paid-entry revenue stream at launch.

2. Entry Cost

All competitions are:

FREE

No paid entry fee.

No hidden competition charge.

3. Competition Account Isolation

Every competition entry uses a separate TradingAccount with:

purpose = COMPETITION

Competition account state must not affect:

challenge balance;

challenge profit target;

challenge drawdown;

challenge consistency;

challenge violations;

funded balance;

funded drawdown;

funded payout eligibility;

funded scaling;

affiliate commissions;

challenge purchase state.

4. Competition Account Lifecycle

Recommended state flow:

REGISTERED
→ READY
→ ACTIVE
→ ENDED
→ FINALIZING
→ COMPLETED

Alternative participant terminal states:

DISQUALIFIED
WITHDRAWN
CANCELLED

5. Competition Lifecycle

Recommended competition states:

DRAFT
REGISTRATION_OPEN
WAITING_FOR_START
ACTIVE
ENDED
FINALIZING
COMPLETED
CANCELLED

6. Admin Configuration

SUPER_ADMIN configures each competition.

Configuration may include:

name;

description;

registration open/close;

start condition;

end time;

maximum participants;

minimum/threshold participants;

starting balance;

leverage;

tradable symbols;

ranking method;

risk profile;

violation rules;

disqualification rules;

leaderboard visibility;

prize configuration;

winner count;

certificate/badge rewards.

7. Start Modes

Supported launch start models:

FIXED_SCHEDULE
PARTICIPANT_THRESHOLD

Fixed Schedule

Competition starts at configured timestamp.

Participant Threshold

Competition becomes eligible to start when:

Valid Participant Count >= Configured Threshold

Additional admin-configured start conditions may apply.

8. Registration

Trader may register only when:

Competition = REGISTRATION_OPEN
AND
Trader meets eligibility
AND
Maximum participants not reached
AND
Trader is not already registered

Registration should be idempotent.

9. One Entry Per Trader

Recommended launch default:

One real competition entry per user per competition

If multi-entry is desired later, it must be an explicit competition setting.

10. Eligibility

Eligibility is admin-configurable.

Possible filters:

verified email;

country allowed;

account not suspended;

KYC state if competition requires;

challenge ownership;

funded status;

affiliate/community qualification;

custom invite/promotion.

Do not hardcode these globally unless the product requirements explicitly require them.

11. Country Restrictions

Platform country denylist continues to apply.

A competition may additionally exclude more countries if required.

Competition-specific country restriction must not weaken a global legal/compliance restriction.

12. Starting Balance

Each competition defines:

startingBalance

Example:

$100,000

Competition balance is simulated/competition capital.

It is not the trader's challenge/funded balance.

13. Leverage

Competition leverage is configurable.

If the admin chooses standard platform leverage, current platform defaults are:

Forex   1:30
Metals  1:10
Indices 1:10

A competition may use a different explicitly configured leverage profile.

14. Tradable Markets

Competition may configure:

Forex;

Metals;

Indices;

selected symbols only.

No crypto trading instrument should appear unless the platform business rules are explicitly expanded later.

15. Risk Profile

Competition risk is configurable per competition.

Possible settings:

Daily Drawdown
Maximum Drawdown
Drawdown Type
Maximum Open Positions
Maximum Lot Size
Symbol Restrictions
Trading Session Restrictions
News Rules
Scalping Rules
Hedging Rules
EA/Bot Rules
Copy-Trading Rules

Do not automatically apply challenge rules.

16. Drawdown Types

Competition may support:

STATIC
TRAILING_BALANCE
DAILY_REFERENCE
CUSTOM

Exact formula must be stored in the competition rule snapshot.

17. Rule Snapshot

At competition entry/account creation, snapshot the active competition rules.

Historical entries must retain the rules under which they traded.

Changing admin configuration later must not silently rewrite an active/historical participant's rules unless the competition explicitly supports live rule changes.

18. Ranking Methods

Supported ranking methods may include:

PROFIT_PERCENT
NET_PNL
RISK_ADJUSTED
CUSTOM

The active ranking method must be explicit and versioned.

19. Profit Percentage Ranking

Example:

Profit %
=
(Current Competition Equity or Final Realized Result - Starting Balance)
÷ Starting Balance
× 100

The exact use of balance vs equity must be configured.

Recommended final ranking basis:

final settled balance / realized result

after the competition ends and positions are handled.

20. Net P&L Ranking

Example:

Net P&L
=
Final Settled Balance
- Starting Balance

Include applicable competition commissions/swaps if those are enabled.

21. Risk-Adjusted Ranking

Risk-adjusted ranking is only valid when the formula is explicitly configured.

Possible factors:

return;

drawdown;

consistency;

volatility;

risk usage.

Do not invent a hidden score.

The formula must be visible in admin configuration and ideally explained to traders.

22. Custom Ranking

A custom ranking algorithm must be:

deterministic;

documented;

server-side;

testable;

versioned;

snapshotted per competition.

No frontend-only leaderboard logic.

23. Tie-Breakers

Recommended tie-break hierarchy:

1. Primary ranking score
2. Lower maximum drawdown
3. Earlier time reaching final qualifying score
4. Earlier valid registration

If a competition uses different tie-breakers, store them in configuration.

24. Live Leaderboard

During ACTIVE competition, leaderboard may display:

rank;

trader display name/alias;

account display ID if allowed;

profit %;

net P&L;

drawdown;

status;

last update.

Privacy settings may control public identity exposure.

25. Leaderboard Update Frequency

Engine processes every valid tick.

Leaderboard UI does not need every tick.

Recommended:

1–5 second leaderboard refresh

or event-driven update with throttling.

26. Final Leaderboard

After competition end:

ENDED
→ freeze trading
→ settle / handle positions
→ reconcile
→ validate disqualifications
→ apply verified corrections
→ calculate final ranking
→ FINALIZING
→ admin finalize
→ COMPLETED

27. Open Positions at End

Recommended launch behavior:

Competition end
→ block new orders
→ close open positions using authoritative current execution price
→ cancel pending orders
→ settle final balance

This avoids ranking based on unresolved floating exposure.

If a competition chooses another end policy, it must be explicit.

28. Disqualification

Competition may define disqualification conditions.

Examples:

rule breach;

prohibited trading behavior;

fraud/identity abuse;

multiple-entry abuse;

invalid technical manipulation;

policy breach.

Disqualification must record:

reason
evidence
rule
timestamp
source
admin/system actor

29. Automatic vs Manual Disqualification

Risk/technical rules may produce automatic DQ if the competition configuration explicitly defines this.

Fraud correlation alone should default to:

FLAG FOR REVIEW

not automatic guilt.

30. Test / Demo / Simulation Participants

The platform may create:

TEST
DEMO
SIMULATION

participants for:

QA;

demo;

leaderboard testing;

admin preview.

They must be clearly labeled.

31. Prize Exclusion

Non-real participants are always excluded from real rewards.

TEST / DEMO / SIMULATION
→ NO REAL PRIZE

They may not displace a real trader's winning placement for prize allocation.

32. Real Ranking

Real participants use:

real competition trades
real configured competition rules
real calculated leaderboard metrics

No fabricated score.

33. Verified Score Correction

Manual leaderboard correction is allowed only for:

Verified Technical Error
Verified Calculation Error
Verified Data/Execution Error

Never silently edit the final score.

34. Correction Record

Every correction stores:

competitionId
entryId
previous value
corrected value
reason
supporting evidence
admin actor
timestamp
correction type

Original calculated value remains auditable.

35. Correction Audit

Correction creates:

competition correction record;

audit record;

optional recalculation event;

leaderboard recalculation.

36. Correction Timing

Corrections may be applied:

during ACTIVE
during FINALIZING
after COMPLETED only through controlled reopening/correction procedure

Post-completion corrections should be highly protected.

37. Rewards

Admin-configurable reward types:

CASH
FREE_CHALLENGE
CERTIFICATE
BADGE
COMBINATION

38. Cash Reward

Cash prize is a real financial payout.

It must use explicit prize-award and payout records.

It should not be disguised as a funded trading payout.

39. Free Challenge Reward

Winner receives configured challenge product.

Recommended flow:

Prize Award
→ create zero-cost promotional challenge order
→ mark reward source = COMPETITION
→ create challenge

No coupon required.

40. Certificate Reward

Competition Achievement certificate can be generated for configured placements.

Examples:

Winner
Top 3
Top 10
Participant

Only configured award classes should generate certificates.

41. Badge Reward

Badge is a profile/community achievement.

It has no direct financial value unless later explicitly tied to a benefit.

42. Prize Allocation

Prize configuration should support per placement.

Example:

1st → $1,000 + Free 100K Challenge + Certificate
2nd → $500 + Free 50K Challenge
3rd → $250 + Certificate

43. Prize Finalization

Before real prizes are issued:

Competition COMPLETED
AND
Final ranking validated
AND
Entry is REAL
AND
Entry not disqualified
AND
Required identity/compliance checks complete

44. Competition Cash Payout

If crypto payout rails are used:

BTC/USDT;

network configurable;

wallet confirmation;

manual admin review;

immutable destination after submission.

Competition payout should have payout type:

COMPETITION_PRIZE

Do not merge its eligibility rules with funded payout rules.

45. Competition Prize Certificate

A cash/free-challenge winner may additionally receive:

Competition Achievement Certificate

if configured.

46. Admin Competition Builder

SUPER_ADMIN UI should allow:

create draft;

clone competition;

edit configuration before start;

configure rewards;

configure ranking;

configure risk;

preview trader rules;

preview leaderboard columns;

open registration;

start;

end;

cancel;

finalize.

47. Configuration Lock

After competition becomes ACTIVE, critical rules should become immutable.

Examples:

starting balance;

ranking algorithm;

risk formula;

prize placements;

major eligibility.

Emergency correction requires an audited admin override/ADR-level product decision if it changes fairness.

48. Registration Capacity

Maximum participants may be:

UNLIMITED
OR
configured positive integer

Registration must handle race conditions atomically when the final slot is claimed.

49. Participant Threshold Start

If threshold is:

100 participants

the 100th valid registration may transition the competition to:

WAITING_FOR_START

or directly ACTIVE depending configured start behavior.

Recommended:

Threshold reached
→ lock new start decision
→ worker/admin/system performs idempotent start

50. Competition Account Creation

Recommended:

Registration accepted
→ create CompetitionEntry
→ create isolated TradingAccount
→ allocate public competition account ID
→ snapshot rules
→ initialize starting balance

If account should only be created at start for scale reasons, create entry first and account idempotently at activation.

51. Competition Public Account IDs

A dedicated competition public ID namespace is recommended.

Example recommendation:

C0000001
C0000002

This is a recommendation, not yet a previously locked canonical ID requirement.

Internal database PK remains opaque.

52. Notifications

Competition notifications may include:

registration confirmed
competition starting soon
competition started
rank update milestone
warning
disqualification
competition ended
final result
prize awarded
certificate ready

Use in-app bell + email where appropriate.

53. Competition Page — Trader

Trader view:

title;

status;

registration;

countdown;

rules;

starting balance;

ranking method;

rewards;

participant count;

leaderboard;

own rank;

own P&L;

own drawdown;

warnings;

competition account link.

54. Competition History

Trader can see:

past competitions;

rank;

final result;

prize;

certificate;

disqualification if applicable.

55. Competition Analytics

Admin analytics:

registrations;

active participants;

completion rate;

average return;

DQ rate;

new users acquired;

challenge purchases after competition;

prize cost;

affiliate source where applicable;

support volume.

56. Fraud Signals

Competition may contribute fraud signals:

multiple user accounts on same device;

shared IP patterns;

duplicate identity;

unusual trading synchronization;

shared payout wallets;

abuse of multiple entries.

Signals go to Fraud Center.

57. Fraud Decision

Competition fraud signal:

→ flag
→ review

unless a deterministic competition rule has been explicitly violated.

Shared IP alone is never proof.

58. Support Integration

Competition ticket context should include:

competition ID;

entry ID;

account ID;

rank;

score;

trades;

warnings;

DQ reason;

correction history;

prize status.

Support cannot directly alter leaderboard.

59. Admin Search

Global admin search should find:

Competition ID
Competition Name
Competition Entry ID
Competition Account ID
Trader User ID

60. Audit

Audit:

create competition;

rule changes;

open registration;

start;

end;

cancel;

finalize;

DQ;

reinstatement;

score correction;

prize award;

test participant creation.

61. Realtime Events

Suggested events:

competition.registration_opened
competition.started
competition.ended
competition.rank_updated
competition.entry_updated
competition.disqualified
competition.finalized
competition.prize_awarded

Leaderboard update must be server-authoritative.

62. Database Entities

Recommended:

Competition
CompetitionRuleSnapshot
CompetitionEntry
CompetitionTradingAccount
CompetitionRankingSnapshot
CompetitionCorrection
CompetitionDisqualification
CompetitionPrize
CompetitionAward

63. Ranking Snapshot

For operational efficiency, leaderboard may use materialized ranking snapshots.

Source of truth remains:

competition account results
+ ranking rule snapshot
+ valid corrections

Snapshots can be rebuilt.

64. Finalization Idempotency

Competition finalization must be idempotent.

Repeated job/admin request must not:

award prize twice;

create duplicate certificate;

create duplicate free challenge;

duplicate cash payout.

65. Cancellation

Admin may cancel competition.

Cancellation behavior must define:

trading disabled;

open positions closed/cancelled safely;

pending orders cancelled;

no winners unless explicitly resolved;

prize obligations;

trader notification.

Reason required.

66. Performance

Large leaderboard:

cursor/pagination where appropriate;

top-N cached/read model;

own-rank direct query;

Redis/read-model caching allowed;

PostgreSQL remains durable truth.

Do not sort every participant on every tick in the hot Engine loop.

67. Recommended Leaderboard Architecture

Engine
→ account result events
→ worker/read-model updater
→ competition ranking read model
→ Redis/cache
→ Socket.IO / API

This avoids coupling hot tick processing to expensive full ranking calculations.

68. Testing

Mandatory scenarios:

free registration;

duplicate registration;

capacity race;

threshold start;

fixed schedule start;

account isolation;

custom rule snapshot;

ranking calculation;

tie-break;

test participant excluded;

DQ;

correction;

finalization;

duplicate finalization;

prize creation;

free challenge prize;

cash prize;

cancellation.

69. Security

Competition endpoints must enforce:

authentication;

ownership;

admin permission;

no score submission from browser;

no client-computed ranking authority;

no user-created prize;

no raw admin mutation by ordinary trader.

70. Acceptance Criteria

Competition feature is complete when:

entry is free;

trading account isolated;

admin configures ranking/risk/rewards;

start can be scheduled or threshold-based;

test/demo/simulation participants are visibly separated;

non-real participants cannot receive real prizes;

leaderboard is server-authoritative;

corrections are verified and audited;

prizes are idempotent;

competition rules never silently modify challenge/funded state.