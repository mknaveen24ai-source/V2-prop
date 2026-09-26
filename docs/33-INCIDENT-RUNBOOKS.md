33 — Incident Runbooks

Project: PropFirm V2
Purpose: Provide deterministic operational procedures for production incidents without bypassing financial, trading, security, or audit controls.

1. Incident Management Principles

During an incident:

Protect trader funds/state
Protect data integrity
Protect trading correctness
Stop further damage
Preserve evidence
Restore safely
Reconcile
Communicate
Document
Prevent recurrence

Never trade speed for silent corruption.

2. Incident Roles

At launch, the main operational authority is:

SUPER_ADMIN

Technical responders may include:

application developer;

infrastructure operator;

trading-engine operator;

provider operator/support;

security responder.

Role names can evolve later, but critical actions must always have an identifiable actor.

3. Severity Model

SEV1 — Critical

Examples:

incorrect live trade execution across many accounts;

duplicate payout sending;

major data corruption;

unauthorized SUPER_ADMIN access;

production database unavailable;

Engine dual ownership;

emergency close-all failure;

breach logic malfunction;

active security compromise.

Expected behavior:

Immediate incident response
Potential platform mode change
Preserve evidence
Stop affected operations

SEV2 — Major

Examples:

market feed outage;

payment provider unavailable;

payout provider unavailable;

Redis outage affecting realtime/queues;

widespread login failure;

major queue backlog;

KYC/storage outage.

SEV3 — Moderate

Examples:

email outage;

partial analytics failure;

certificate generation backlog;

individual provider integration failures;

non-critical admin page outage.

SEV4 — Minor

Examples:

cosmetic UI problem;

isolated non-critical notification failure;

low-impact reporting delay.

4. Incident State

Recommended incident lifecycle:

OPEN
→ INVESTIGATING
→ MITIGATING
→ MONITORING
→ RESOLVED
→ POSTMORTEM
→ CLOSED

5. Incident Record

Every SEV1/SEV2 incident should record:

incident ID
severity
title
start time
detected time
affected services
affected users/accounts
symptoms
known cause
actions taken
admin/operator actors
platform-mode changes
provider references
recovery time
reconciliation result
final root cause
preventive actions

6. First Response Checklist

When an alert fires:

Verify the alert.

Identify affected component.

Check whether trading/financial correctness is at risk.

Determine blast radius.

Preserve logs/correlation IDs.

Choose safe platform mode if required.

Stop unsafe automated actions.

Reconcile state after stabilization.

Communicate internally.

Record all critical manual actions.

7. Platform Modes

Available modes:

NORMAL
READ_ONLY
TRADING_DISABLED
MAINTENANCE

8. Mode Selection

NORMAL

Use when platform is healthy.

READ_ONLY

Use when reads are safe but writes may threaten consistency.

TRADING_DISABLED

Use when trading actions must stop but other platform functions may continue.

MAINTENANCE

Use when broad platform access must be restricted for recovery.

Mode changes require:

reason;

actor;

timestamp;

audit.

9. Emergency Trading Controls

Separate from platform mode:

Disable new trading / pending execution
Emergency close all open positions

These are highly protected controls.

10. Emergency Disable New Trading

Use when:

feed integrity uncertain;

Engine behavior suspicious;

provider execution unavailable;

risk calculation instability;

major trading incident under investigation.

Effect:

reject new market orders;

reject new pending orders;

prevent pending-order execution;

preserve existing positions;

continue necessary safety/risk processing where valid.

11. Emergency Close All Positions

Use only when leaving positions open is judged more dangerous than forced liquidation.

Requires:

recent admin authentication;

2FA;

explicit confirmation;

reason;

idempotency key;

durable emergency operation;

audit.

12. Incident — Market Feed Outage

Trigger

Examples:

No valid ticks
Provider disconnect
Stale timestamp
Sequence failure
Invalid bid/ask

Immediate Response

Engine must:

mark feed unhealthy
reject new market-dependent orders
reject pending-order execution
preserve existing positions
stop using stale prices for execution

Do not fabricate prices.

Admin Response

Confirm provider status.

Check affected symbols.

Verify Engine feed state.

Confirm no stale execution occurred.

Keep trading disabled for affected feed.

Contact provider if needed.

Recovery

provider reconnects
→ receive fresh quote
→ validate sequence/timestamps
→ refresh marks
→ reconcile open positions/orders
→ run risk evaluation
→ feed RECOVERING
→ feed LIVE

Recovery Validation

Confirm:

fresh provider timestamp;

bid < ask where applicable;

correct symbol mapping;

no duplicate execution;

no missing position;

risk state recomputed.

Important Rule

A fresh recovery price may reveal a legitimate drawdown breach.

Process it normally.

Do not pretend the outage froze market risk.

13. Incident — Wrong / Corrupted Market Price

Trigger

Examples:

absurd price spike;

bid/ask reversed;

wrong symbol mapping;

bad decimal digits;

provider malformed tick.

Immediate Response

mark symbol/feed unhealthy
disable affected trading
preserve raw evidence
stop trigger execution from suspect price

Investigation

Check:

provider raw tick;

normalized tick;

symbol digits;

point/tick size;

mapping;

timestamp;

other provider evidence if available;

affected trades/risk events.

Correction

If verified technical price error caused incorrect execution:

do not edit execution silently
→ create correction/compensating records
→ restore correct financial effect
→ audit

14. Incident — Trading Engine Crash

Detection

Engine /ready unavailable
process exit
event-loop failure
health alert

Immediate Effect

API must not route new trading commands to an unavailable Engine.

Trader sees:

Trading temporarily unavailable

Restart Flow

start Engine
→ load active accounts
→ load open positions
→ load pending orders
→ load rule/risk state
→ rebuild indexes
→ connect market provider
→ wait for fresh quotes
→ reconcile
→ resolve incomplete breach/execution states
→ READY

Validation

Before accepting new orders:

active accounts loaded;

open positions match DB;

pending orders match;

no duplicate owner;

feed fresh;

risk state loaded;

no stuck BREACH_PROCESSING;

persistence healthy.

15. Incident — Engine Dual Ownership

Severity

SEV1

Trigger

Two Engine instances appear able to process the same TradingAccount.

Immediate Response

TRADING_DISABLED

for affected scope/platform.

Stop both owners if necessary.

Investigation

Check:

account ownership mapping;

shard/lease;

fencing token;

process deployment;

duplicate environment config;

stale standby promotion.

Recovery

Only one Engine may regain ownership.

Then:

reconcile executions
reconcile positions
reconcile balances
reconcile risk
resume

Rule

Never manually choose "latest DB row" without analyzing potentially duplicated executions.

16. Incident — Engine Processing Lag

Trigger

Metrics show:

tick lag rising;

event-loop delay;

command latency high;

CPU saturation.

Response

Check hot symbol concentration.

Check excessive logging.

Check trigger-index performance.

Check DB/network blocking in hot loop.

Check memory/GC.

Consider temporary trading restriction if execution correctness threatened.

Recovery

Resume normal only after:

tick lag stable;

no backlog;

no missed trigger state;

reconciliation clean.

17. Incident — PostgreSQL Unavailable

Severity

Usually:

SEV1

because durable writes cannot be trusted.

Immediate Response

Recommended:

TRADING_DISABLED
or
MAINTENANCE

depending read availability.

Do not execute new trades if durable execution cannot be safely committed.

Checks

database service status;

network;

credentials;

connection limits;

storage;

CPU;

locks;

cloud incident;

certificate/TLS.

Recovery

Restore DB connectivity.

Check migrations/schema.

Verify latest committed transactions.

Reconcile Engine.

Reconcile payments.

Reconcile payouts.

Check outbox backlog.

Resume dependent workers.

Return platform mode gradually.

18. Incident — PostgreSQL Data Corruption

Severity

SEV1

Immediate Response

MAINTENANCE

Stop state-changing financial/trading operations.

Preserve current database and logs.

Do not immediately restore over the only copy.

Investigation

Determine:

logical corruption;

accidental admin/manual SQL;

failed migration;

storage corruption;

application bug.

Recovery Options

correct using compensating records
restore to alternate database
PITR
targeted repair

Choice depends on scope.

Validation

Before reopening:

ledger integrity;

account balances;

trade executions;

payout/payment states;

user/account relationships;

audit/outbox;

Engine reconciliation.

19. Incident — Database Connection Pool Exhaustion

Symptoms

API timeouts;

DB connection errors;

high wait;

idle connections.

Response

Identify service consuming connections.

Check pool configuration.

Check long transactions.

Check leaked clients.

Check slow queries.

Reduce non-critical traffic.

Restart affected service only if needed.

Do not simply raise connection limit without understanding root cause.

20. Incident — Redis Unavailable

Impact

May affect:

sessions depending on implementation;

rate limiting;

BullMQ;

Socket.IO fanout;

presence;

caches.

PostgreSQL financial truth must remain intact.

Immediate Response

Determine whether authentication/session design requires Redis availability.

If trading command safety is uncertain:

TRADING_DISABLED

Otherwise degrade affected features.

Recovery

restore Redis;

verify queues;

verify Socket adapter;

rebuild safe caches;

resume workers;

reconcile outbox/financial jobs.

21. Incident — Redis Data Loss

Do not reconstruct financial truth from Redis.

Rebuild:

caches
presence
ephemeral coordination

from durable systems.

BullMQ jobs may require outbox/reconciliation recovery.

22. Incident — Queue Backlog

Detection

job age rising;

queue depth growing;

retries increasing.

Investigation

Check:

worker availability;

provider outage;

job error loop;

rate limit;

DB slowness;

one long-running job type.

Response

Prioritize:

financial reconciliation
security
payment/payout
notifications
certificates
analytics

Scale workers only if provider/DB limits permit.

23. Incident — Outbox Backlog

Importance

Outbox may delay:

notifications;

certificates;

analytics;

provider follow-ups;

realtime events.

Core transaction may already be committed.

Response

Verify outbox publisher.

Check failed records.

Fix transport/consumer.

Replay idempotently.

Verify downstream effects.

Never delete pending outbox rows merely to clear dashboard warnings.

24. Incident — Payment Provider Outage (Plisio)

Impact

New challenge payments may not progress; invoice creation fails.

Response

keep existing challenge accounts unaffected;
show payment provider unavailable (PAYMENT_PROVIDER_UNAVAILABLE);
do not fake payment confirmation;
keep payment records durable;
pause/disable new paid checkout if Plisio cannot create invoices.

Recovery

Plisio returns
→ reconcile pending/CREATE_UNKNOWN payment references through PaymentReconciliationWorker
→ process valid confirmed events idempotently
→ create missing challenge if required

24A. Incident — Plisio Callback Delivery Failure

Symptoms:
Invoices are completed on Plisio but Pipzora payments remain CONFIRMING.

Response:
1. Verify Plisio shop Status URL/delivery and provider transaction status.
2. Trigger worker/Admin reconciliation to poll details/search for pending payments.
3. Verify TLS/network route to POST /api/v1/webhooks/payments/plisio?json=true.
4. Once callbacks resume, durable fingerprint deduplication makes replay safe.

24B. Incident — Plisio Signature Failure Spike

Symptoms:
Alert on Plisio callback verification failure rate spike.

Response:
1. Check whether `PLISIO_API_KEY` was rotated or misconfigured in the secret manager/shop.
2. Verify `json=true` and that the raw JSON body/property order reaches verification unchanged.
3. Check for external replay attacks or unauthorized webhook injection attempts.
4. If the secret mismatches, rotate safely and recover missed states through authenticated reconciliation; never bypass HMAC.

24C. Incident — Stuck CONFIRMING Payments

Symptoms:
Payment in CONFIRMING state exceeds configured age threshold.

Response:
1. Query Plisio transaction details for the root transaction and any family children.
2. If a bound invoice is `completed`: trigger safe reconciliation to transition to CONFIRMED.
3. If invoice is expired/invalid: transition to EXPIRED/FAILED.
4. If under/overpaid: transition to MISMATCH_REVIEW.

24D. Incident — Provider / Local State Mismatch

Symptoms:
Reconciliation reports mismatch between local database status and Plisio status/identity.

Response:
1. Never blindly overwrite local state if local is terminal (e.g. REFUNDED).
2. For non-terminal payments: apply normalized, bound Plisio state via the idempotent settlement service.
3. Log audit entry for reconciliation-driven state corrections.

25. Incident — Duplicate Payment Webhook

Expected provider behavior may include retries.

System must:

deduplicate provider event
→ no duplicate challenge
→ no duplicate affiliate commission

If duplicates caused state mutation:

SEV1/SEV2 depending impact
→ stop affected payment processing
→ reconcile
→ compensate

26. Incident — Payment Confirmed but Challenge Missing

Detection

Reconciliation query finds:

CONFIRMED payment
AND
no challenge

Response

Use idempotent recovery command:

create missing challenge

Only after validating:

payment belongs to valid order;

no alternative challenge already exists;

coupon/affiliate state coherent.

Audit recovery.

27. Incident — Challenge Exists Without Valid Payment

Severity

Potential financial/data-integrity issue.

Response

Investigate whether source was:

free coupon;

admin promotional action;

duplicate/bug;

manual DB modification.

If no valid source:

lock affected challenge;

preserve history;

correct via controlled admin/data-integrity process.

28. Incident — Payout Provider Outage

Response

allow admin review if safe;

do not mark PAID;

hold approved requests in durable state;

stop provider-send attempts if outage persistent;

communicate internal status.

Recovery

Reconcile each:

APPROVED
PROCESSING

payout with provider before retry.

29. Incident — Uncertain Payout Send

Severity

SEV1

if provider call timed out after possible acceptance.

Rule

Do not retry blindly.

Response

Freeze affected payout.

Query provider using idempotency/reference.

Check blockchain/provider status.

Determine whether transfer exists.

Only send again if conclusively not accepted.

Record evidence.

30. Incident — Duplicate Payout

Severity

SEV1

Immediate Response

stop payout provider sends;

preserve provider records;

identify all duplicates;

disable affected payout workflow;

notify finance/admin;

reconcile ledger/provider.

Follow-Up

Determine:

idempotency failure;

provider retry behavior;

worker duplicate;

manual admin resend;

race.

Do not hide duplicate transaction.

31. Incident — Wrong Payout Wallet Submitted by Trader

Current rule:

wallet immutable after submission

If detected before provider send:

admin reject/cancel
→ trader creates new request

Do not edit wallet.

If already sent:

record incident/support case;

do not fabricate reversal;

follow provider/blockchain capabilities.

32. Incident — Shared Wallet Fraud Signal

If wallet appears across unrelated users:

create fraud signal
→ admin review

Do not auto-ban or auto-reject solely from wallet reuse.

33. Incident — Internal KYC System / Private Object-Storage Outage

Response

preserve existing approved KYC state;

block new KYC submissions/reviews only if necessary;

do not activate funded account without APPROVED;

show temporary unavailability.

Recovery

restore the internal KYC application path and private object storage;

reconcile PostgreSQL document references with private stored objects and pending submissions;

ensure no duplicate review decision;

notify affected users if needed.

34. Incident — Object Storage Outage

Affected:

KYC;

support attachments;

certificates;

exports.

Response

Do not accept upload as successful unless durable storage confirms it.

Financial/trading services can continue if storage outage is isolated.

35. Incident — Email Provider Outage

Severity

Usually:

SEV3

Response

business transactions continue;

email jobs queue;

retries bounded;

alert if backlog grows.

Do not roll back a PAID payout because email failed.

36. Incident — Economic Calendar Provider Outage

Response

Use already persisted valid economic events.

Do not delete restriction schedule because provider sync failed.

Raise admin alert when freshness exceeds policy.

If event coverage becomes unsafe/unknown, operations may choose conservative trading restriction after review.

37. Incident — Wrong Economic Event Data

If verified:

admin correction;

before/after;

reason;

timestamp;

audit.

Then:

recompute affected news windows;

review violations/trades caused by incorrect event;

compensate verified technical errors if needed.

38. Incident — Incorrect Challenge Breach

Severity

Potential:

SEV1/SEV2

depending scope.

Response

Lock affected account state from further automated mutation.

Preserve breach evidence.

Verify rule snapshot.

Verify quotes.

Verify equity/balance.

Verify daily/trailing floor.

Check timestamps/broker day.

Determine technical correctness.

Correction

If verified technical error:

do not delete breach evidence
→ create correction/reinstatement record
→ compensate financial/trade effects if required
→ restore correct lifecycle state
→ audit

39. Incident — Missing Breach

If account should have breached but continued trading:

SEV1

Response

disable affected account/trading scope;

identify first valid breach timestamp;

identify all subsequent trades;

preserve evidence;

calculate correct counterfactual state;

admin/technical review;

apply documented correction.

Do not silently retroactively delete trades.

40. Incident — Incorrect Daily Loss Reset

Check:

broker timezone;

DST;

reference balance/equity;

reset timestamp;

adjustment timing.

If incorrect:

correct using explicit risk-state correction

and review any resulting breach/pass decision.

41. Incident — Incorrect Trailing Drawdown

Check:

highest recorded BALANCE
floor = high × 96%

Ensure floating equity did not incorrectly move highest balance.

Correct with auditable risk-state correction.

42. Incident — Incorrect Funded Static Floor

Check:

funded mode;

original/current approved baseline;

scaling level;

payout history;

admin adjustments.

Funded static reference must not move from ordinary payout or balance adjustment.

43. Incident — 11th Challenge Position Created

Should be impossible by rule.

If it occurs:

SEV1/SEV2

depending scope.

Response

disable affected account trading;

preserve execution ordering;

determine concurrency failure;

decide verified correction;

ensure account count serialization fixed.

Do not simply delete the 11th position.

44. Incident — Duplicate Trade Execution

Severity

SEV1

Response

stop affected execution route;

identify duplicate execution source;

check provider reference/client command;

preserve both records;

calculate financial impact;

compensate via correction records.

Do not mutate one duplicate away.

45. Incident — Wrong Commission / Swap / Slippage

If configuration caused wrong costs:

Identify configuration version.

Identify affected symbol/time/accounts.

Calculate expected vs actual.

Apply compensating adjustment/execution correction.

Audit.

Reconcile challenge/risk consequences.

If wrong cost caused breach/pass, lifecycle decision also requires review.

46. Incident — Admin Balance Adjustment Error

If admin enters wrong amount:

never edit original ledger entry

Create compensating balance adjustment.

Record:

original adjustment;

correction adjustment;

reason;

actor;

before/after.

47. Incident — Wrong Challenge Review Decision

If admin approved/rejected incorrectly:

preserve original review;

require explicit reversal/correction workflow;

record reason;

restore correct lifecycle only through valid state transition.

Never delete original decision.

48. Incident — Wrong KYC Decision

Same principle:

original review remains
→ corrective review/action
→ audit

If funded account was activated from invalid KYC approval, suspend/lock according to risk/compliance policy while reviewed.

49. Incident — Coupon Oversubscription

If usage limit was exceeded due race:

disable coupon;

identify affected orders;

do not delete valid purchases;

determine compensation/business decision;

fix locking/constraint.

50. Incident — Affiliate Commission Duplicate

Stop payout of affected commission.

Reconcile:

one eligible purchase
→ one earned commission

Use reversal entry for duplicate.

51. Incident — Affiliate Commission Missing

If payment confirmed + challenge created but commission absent:

reconciliation
→ idempotently credit missing commission

52. Incident — Scaling Counter Incorrect

Verify:

only PAID qualifying payouts count

If count wrong:

preserve payout history;

correct scaling progress explicitly;

audit.

Do not scale until 2/2 is proven.

53. Incident — Scaling Applied Twice

Severity

SEV1

Response

lock funded account;

preserve both scale events;

calculate correct baseline/size;

compensate/revert through explicit scaling correction;

identify idempotency/lock failure.

54. Incident — Scaling Overshoot Not Removed

Reconciliation finds post-payout balance above baseline.

Apply explicit:

SCALING_OVERSHOOT_RESET

only after verifying correct cycle.

Do not hide correction.

55. Incident — Competition Ranking Error

Freeze finalization/prizes if possible.

Check:

rule snapshot;

score inputs;

corrections;

test/demo exclusion;

tie-break.

Correct through audited CompetitionCorrection.

56. Incident — Prize Awarded to Test/Demo Participant

Severity

High operational/business error.

Stop further prize issuance.

Correct ranking and prize allocation.

Test/demo/simulation entries must never receive real prizes.

57. Incident — Security: Suspicious Login

Current product rule:

log / flag

not automatic ban solely due unusual login.

Response may include:

inspect session;

user security alert;

revoke suspicious session if admin/security has evidence;

fraud case.

58. Incident — Account Takeover

Severity

Potential SEV1/SEV2.

Response

Suspend affected user if compromise likely.

Revoke all sessions.

Block trading/payout.

Preserve security logs.

Reset credentials securely.

Review payout/trade activity.

Review device/IP history.

Re-enable only after verification.

59. Incident — SUPER_ADMIN Credential Compromise

Severity

SEV1

Immediate Response

revoke all admin sessions;

rotate password;

rotate/re-enroll 2FA if required;

rotate exposed secrets;

inspect audit log;

freeze high-risk admin operations;

review payouts/refunds/adjustments/platform controls.

60. Incident — Provider Secret Leak

Rotate immediately.

Identify affected provider.

Invalidate old key.

Review:

API activity;

payout activity;

payment webhooks;

KYC access;

storage access.

Update secret store.

Redeploy safely.

61. Incident — Database Credential Leak

Rotate DB credential.

Check access logs.

If unauthorized access possible:

SEV1 security incident

Consider:

read/write evidence;

exported data;

audit integrity;

password/session reset impact;

encryption keys.

62. Incident — Encryption Key Compromise

Treat as SEV1.

Do not simply replace key without migration plan.

Need:

identify data encrypted;

rotate key;

re-encrypt where required;

preserve old key securely until migration complete;

investigate access.

63. Incident — DDoS / Traffic Flood

Protect:

edge/CDN;

rate limits;

API;

login;

Socket connections.

Prioritize authenticated trading/risk services.

If system becomes unsafe:

TRADING_DISABLED

may be necessary.

64. Incident — Login Brute Force

rate limit;

IP/device signals;

temporary throttle;

security event;

no account enumeration.

Do not permanently ban every user sharing a NAT IP.

65. Incident — Fraud Link Spike

If many accounts share:

IP;

device;

wallet;

KYC signals.

Create/administer fraud cases.

Do not auto-ban solely from correlation.

Prioritize payout review where financial risk exists.

66. Incident — User Suspension Mistake

If user incorrectly suspended:

preserve original suspension audit;

restore account;

restore eligible session access through normal login;

review missed payout/trading impact;

compensate only through verified correction process if needed.

67. Incident — Wrong Country Restriction

If configuration accidentally blocks country:

verify legal/product decision;

correct denylist;

audit;

monitor registrations/logins.

Never override a genuine legal restriction casually.

68. Incident — Deployment Failure

Symptoms:

unhealthy service;

migration mismatch;

startup crash;

high errors.

Response

Stop rollout.

Determine app vs schema incompatibility.

Roll back app only if schema compatible.

Otherwise follow migration recovery.

Verify service health.

69. Incident — Bad Database Migration

If migration causes corruption/unavailability:

MAINTENANCE

Potential options:

forward-fix;

rollback if safe;

restore alternate DB/PITR.

Never rewrite already applied migration casually.

70. Incident — Configuration Error

Examples:

wrong leverage;

wrong slippage;

wrong payout SLA;

wrong session limit;

wrong symbol mapping.

Response

identify config version/change audit;

revert;

calculate affected scope;

reconcile business impact;

compensate if financial/trading effect occurred.

71. Incident — Wrong Platform Mode

If admin accidentally enables:

TRADING_DISABLED

or MAINTENANCE:

restore intended mode;

preserve audit;

verify no unintended trade state changes;

communicate if user impact significant.

72. Incident — Emergency Close Accidentally Triggered

Severity

SEV1

Response

do not reopen positions automatically;

preserve all executions;

identify affected accounts;

reconcile P&L;

perform formal technical/business review;

corrections/compensation through explicit records only.

73. Incident — Backup Failure

Alert if scheduled backup/PITR health fails.

Response:

identify failure;

restore backup coverage quickly;

verify latest successful restore point;

do not mark incident resolved until backup is valid.

74. Incident — Restore Drill Failure

A backup is not considered reliable only because file/object exists.

If restore drill fails:

SEV2 operational risk

Fix until clean restore verified.

75. Production Restore Procedure

Recommended:

declare incident
→ stop unsafe writes
→ preserve current DB
→ restore into separate environment/database
→ validate
→ determine target recovery point
→ switch only after approval
→ reconcile Engine/providers
→ reopen gradually

76. Point-in-Time Recovery

When PITR supported:

choose target timestamp based on evidence;

understand which valid transactions after target will be lost;

reconcile external provider operations after restore.

Payments/payouts sent externally after restore point require special reconciliation.

77. Incident — Payment/Payout After PITR Point

External blockchain/provider action may exist even if restored DB does not.

Therefore:

restore
→ reconcile external providers
→ recreate missing internal records safely

Never resend payout based solely on missing restored row.

78. Incident — Certificate Generation Failure

Financial/lifecycle state remains valid.

Retry certificate job.

Do not alter PAID payout because certificate failed.

79. Incident — Notification Failure

Business state remains source of truth.

User can still see state via dashboard/history.

Retry notification/email separately.

80. Incident — Support Realtime Failure

Fallback:

API refresh/poll;

durable ticket messages remain available.

Do not lose ticket reply because typing/presence failed.

81. Incident — Support Agent Unauthorized Access

Treat as security incident.

disable agent;

revoke sessions;

inspect accessed resources;

preserve logs/audit;

review permissions;

notify stakeholders according to legal/security policy.

82. Incident — KYC Document Exposure

Severity

SEV1

Potential sensitive-data breach.

Response

revoke public/signed URLs;

restrict storage;

rotate credentials;

identify exposed objects/users;

preserve access logs;

legal/privacy assessment;

notify according to applicable obligations.

83. Incident — Log Contains Secret

Stop further logging source.

Rotate secret if exposure possible.

Redact/remove from log storage only through controlled security process while preserving incident evidence.

Fix logger redaction.

84. Incident — Public Transparency Incorrect

If public metric is wrong:

verify source;

correct automatic calculation or audited override;

preserve prior value/history;

do not fabricate replacement.

If material trust impact, document correction.

85. Incident — Public Test Data Leak

If TEST/DEMO data appears as real:

remove from public read model;

identify contamination source;

recalculate metrics;

audit correction;

verify competition prizes not affected.

86. Incident — High Error Rate

Use:

request IDs;

service logs;

deploy version;

DB/Redis metrics;

provider metrics.

Determine whether one endpoint or whole platform.

Throttle non-critical load if needed.

87. Incident — Memory Leak

Symptoms:

steady heap growth;

GC pressure;

OOM.

Check:

Socket rooms;

Engine position indexes;

stale subscriptions;

unbounded caches;

queue listeners;

large retained payloads.

Restart only as mitigation; fix leak.

88. Incident — CPU Saturation

Check:

Engine tick loop;

JSON serialization;

analytics query;

logging;

compression;

infinite/retry loop.

Protect trading workload by reducing non-critical processing.

89. Incident — Disk / Storage Exhaustion

Potential effects:

Postgres WAL/data;

logs;

container host;

object storage quota.

Response:

stop non-critical write growth;

increase capacity;

rotate/archive logs safely;

verify DB health.

Never delete DB/WAL files manually.

90. Incident Communication

Internal updates should contain:

What happened
What is affected
Current safety state
What actions are blocked
Current mitigation
Next validation step

Do not speculate publicly about cause before verification.

91. Trader Communication

When user-facing incident is significant:

concise status;

affected functionality;

whether trading/payouts are paused;

when resolved, state resolution;

avoid misleading certainty.

No need to expose security-sensitive internals.

92. Provider Communication

Keep:

provider ticket/reference;

timestamps;

affected operations;

request IDs;

sanitized evidence.

Do not send unnecessary customer PII.

93. Evidence Preservation

For SEV1:

Preserve:

logs;

audit;

provider responses;

DB snapshots where needed;

execution records;

market ticks/evidence;

deploy version;

config versions;

security events.

94. Manual SQL During Incident

Avoid direct production SQL mutation.

If unavoidable:

approved by responsible operator;

transaction;

query saved;

before/after captured;

audit/incident record;

follow-up migration/application fix.

Prefer domain/admin correction tools.

95. Recovery Criteria

Do not mark resolved until:

root unsafe condition stopped
service healthy
data reconciled
critical queues recovered
financial/trading integrity checked
alerts stable
platform mode restored appropriately

96. Reopening Trading

Recommended staged validation:

Engine READY
feed LIVE
DB healthy
Redis/control plane healthy
reconciliation clean
no dual ownership
risk state loaded
test/synthetic command where safe
→ enable trading

97. Post-Incident Reconciliation

Always reconcile affected areas.

Possible:

trades
positions
balances
risk
payments
payouts
ledger
affiliate commissions
scaling counters
competitions
notifications

98. Postmortem

Required for:

all SEV1
important SEV2

Include:

summary;

impact;

timeline;

root cause;

contributing factors;

detection;

response;

what worked;

what failed;

corrective actions;

owners;

due dates.

99. Blameless Technical Analysis

Focus on:

system condition
missing guardrail
missing test
missing alert
unsafe workflow

not personal blame.

Accountability for privileged actions still remains auditable.

100. Preventive Action Types

Examples:

new test;

new DB constraint;

idempotency fix;

monitoring;

provider timeout;

retry correction;

permission change;

UI confirmation;

runbook update;

ADR;

architecture change.

101. Incident Drill Schedule

Recommended before/after launch:

Engine restart drill
Market-feed outage drill
Redis restart drill
Postgres restore drill
Payout uncertainty drill
Admin compromise drill
Emergency trading-disable drill

Emergency close-all should be tested in a non-production environment.

102. Runbook — Engine Restart Drill

Seed test accounts.

Open positions/pending orders.

Stop Engine.

Confirm API rejects new trades.

Restart.

Reconcile.

Validate positions/balances/risk.

Confirm READY.

Resume.

103. Runbook — Feed Outage Drill

Mock provider disconnect.

Confirm feed STALE/DISCONNECTED.

Confirm new orders rejected.

Confirm pending orders not triggered.

Confirm positions preserved.

Restore feed with price gap.

Confirm fresh-price risk evaluation.

Confirm LIVE.

104. Runbook — Payout Uncertain Send Drill

Mock timeout after provider accepted request.

Confirm no blind retry.

Query provider idempotency/reference.

Reconcile transfer.

Transition exactly once.

Verify ledger/certificate.

105. Runbook — PostgreSQL Restore Drill

Create backup.

Restore to isolated DB.

Run migrations/version checks.

Validate key tables.

Start Engine in isolated test environment.

Reconcile.

Document restore time and issues.

106. Runbook — SUPER_ADMIN Compromise Drill

Revoke sessions.

Rotate credentials.

Re-enroll 2FA.

Inspect audit.

Review payouts/adjustments/system controls.

Rotate exposed provider secrets if required.

Restore admin access.

107. Runbook — Emergency Disable Trading Drill

Trigger protected admin action.

Confirm audit/re-auth.

Confirm new market orders rejected.

Confirm pending execution blocked.

Confirm existing positions retained.

Restore NORMAL.

Confirm trading resumes safely.

108. Incident Automation

Allowed automation:

detect;

alert;

switch feed-health state;

reject unsafe trading;

retry safe jobs;

reconcile;

auto-restart stateless services.

High-risk actions should not automatically execute without explicit design:

close every position platform-wide
send payout
delete financial data
restore production database

109. Audit Requirements

Every incident-related privileged action must be auditable when applicable:

platform mode;

trading disable;

emergency close;

payout manipulation;

balance correction;

challenge reinstatement;

KYC correction;

provider switch;

retention/config change.

110. Acceptance Criteria

Incident readiness is acceptable when:

feed outage fails safe;

Engine crash recovery is documented;

DB/Redis recovery is documented;

payout uncertainty cannot cause blind resend;

duplicate execution/payout handling is explicit;

corrections are compensating/audited;

emergency controls are protected;

backup/PITR restore is tested;

security compromise procedures exist;

recovery includes reconciliation;

SEV1 incidents produce postmortems.
