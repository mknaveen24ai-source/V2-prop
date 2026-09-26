


32 — Performance & Scaling
Project: PropFirm V2
Initial capacity target: ~1,000 concurrent/logged-in users and ~10,000–25,000 open trades
Architecture: Modular monolith API + isolated Trading Engine + Worker + PostgreSQL + Redis
Primary principle: Scale based on measured bottlenecks, not speculative complexity.

1. Performance Goals
The platform should remain responsive and correct under the expected initial operating load.

Initial target:

~1,000 concurrent/logged-in users
~10,000–25,000 open trades
This is a capacity target for testing and architecture validation, not a guaranteed production SLA until load-tested.

2. Performance Priorities
Order of priority:

1. Trading/risk correctness
2. Financial integrity
3. Low-latency trading commands
4. Reliable realtime updates
5. Fast operational/admin workflows
6. Analytics/reporting speed
7. Cost efficiency
Never trade correctness for a cosmetic latency improvement.

3. Service Scaling Model
Applications:

apps/web
apps/admin
apps/support
apps/api
apps/engine
apps/worker
Scaling strategy differs by service.

4. Web/Admin/Support
These frontend services should remain mostly stateless.

Scale horizontally when required.

Use:

CDN/static asset caching;

server-side caching where safe;

optimized bundles;

lazy loading;

route-level code splitting;

compressed assets;

image optimization.

No trading account truth stored only in frontend memory.

5. API Scaling
API should be stateless enough to run multiple replicas.

Shared durable/shared state:

PostgreSQL
Redis
API replica must not rely on:

local in-memory session truth;

local-only idempotency records;

local-only platform mode;

local-only financial state.

6. API Latency Targets
Recommended engineering targets before production:

Simple authenticated read:
p95 < 300 ms

Normal business mutation:
p95 < 500 ms

Trading command acceptance path:
as low as practical; measure separately

Heavy analytics:
may exceed normal API latency and should use read models/background processing
These are engineering targets, not public contractual SLAs.

7. API Bottleneck Protection
Use:

pagination;

cursor pagination;

bounded page size;

indexed filters;

request validation;

rate limiting;

DB connection pooling;

cached read models where appropriate.

Never expose an endpoint that returns all trades/accounts without pagination.

8. Database Connection Pooling
Each service gets a bounded pool.

Total configured connections across all replicas must remain below PostgreSQL safe capacity.

Example principle:

DB max connections
>
sum(service pool maximums)
+
admin/maintenance reserve
Do not set every service to 100 connections by default.

9. PostgreSQL Read Patterns
Optimize for known hot queries:

active accounts by user;

open positions by account;

pending orders by account;

payout queues;

challenge review queues;

KYC queues;

notifications;

fraud link analysis;

audit timelines;

support ticket queues.

Use proper composite/partial indexes.

10. PostgreSQL Write Patterns
Critical writes:

trade execution
balance settlement
risk breach
payment confirmation
payout state
ledger
audit
outbox
Keep transactions focused and short.

Avoid holding row locks during:

external provider calls;

long calculations;

network waits.

11. No Database Read Per Tick
The Trading Engine must not query PostgreSQL for every market tick.

Hot trading state stays in memory.

Database is used for:

durable state changes;

startup hydration;

reconciliation;

periodic persistence;

account lifecycle changes.

12. Engine Hot State
Engine memory should contain:

latest quotes
active trading accounts
open positions
pending orders
balance/equity snapshots
risk thresholds
rule snapshots
open-position counts
SL indexes
TP indexes
pending-order trigger indexes
This lets tick processing remain CPU/memory bound instead of database bound.

13. Tick Processing
Every valid provider tick should be processed by Engine.

Browser update frequency is separate.

Pipeline:

tick
→ quote update
→ affected trigger lookup
→ affected positions
→ P&L/equity update
→ risk evaluation
→ execution/state events
Avoid scanning every account on every tick.

14. Symbol Indexing
Maintain indexes such as:

positionsBySymbol
pendingOrdersBySymbol
slBySymbol
tpBySymbol
A EURUSD tick should primarily touch:

EURUSD-related state
not all 25,000 positions.

15. Trigger Indexing
For larger loads, trigger structures should support efficient price-crossing lookup.

Possible choices:

sorted arrays;

balanced trees;

binary searchable price buckets;

specialized ordered maps.

Do not prematurely introduce a complex structure before profiling.

16. Incremental P&L
Avoid recomputing the entire account from all trades on every tick.

Maintain incremental state:

position mark
floating P&L
account floating P&L
equity
Recalculate only affected positions/account.

17. Account Serialization
Commands affecting one trading account should be processed sequentially or with equivalent safe locking.

This protects:

position limit;

margin;

balance;

risk;

duplicate execution.

Parallelism should occur across different accounts.

18. Engine Event Loop
Keep tick hot path free from:

large synchronous JSON processing;

expensive logging;

blocking file IO;

database queries;

external HTTP calls.

Provider/DB work should use asynchronous controlled paths.

19. Engine Persistence Batching
Durable financial/trade events still require timely persistence.

Safe batching may be used for:

non-critical snapshots;

analytics events;

metrics.

Do not batch away durability of:

fills;

balance-changing executions;

breach claims;

critical lifecycle transitions.

20. Engine Startup Performance
Startup:

load active accounts
load open positions
load pending orders
load risk states
load rule snapshots
rebuild indexes
connect market feed
obtain fresh quotes
reconcile
READY
Measure:

startup hydration duration
reconciliation duration
time-to-ready
21. Initial Engine Topology
At initial scale:

1 active Engine
is recommended.

This avoids distributed ownership complexity.

22. Engine Capacity Threshold
Do not shard solely because total user count grows.

Shard when measured evidence shows:

sustained CPU saturation;

event-loop lag;

unacceptable tick latency;

memory pressure;

reconciliation time too high;

command latency beyond target.

23. Future Engine Sharding
Future architecture:

accountId → Engine shard
Each TradingAccount has exactly one active owner.

24. Shard Ownership
Need durable/consistent ownership metadata:

accountId
shardId
ownershipEpoch
lease/fencing token
An old Engine owner must be unable to continue writing after ownership transfer.

25. Fencing
Future Engine HA/sharding must use fencing.

Without fencing:

Engine A thinks it owns account
Engine B also thinks it owns account
→ duplicate execution / corruption
This is unacceptable.

26. Warm Standby
Before full sharding, a simpler resilience option is:

1 active Engine
1 warm standby
Standby does not actively trade the same accounts.

On failover:

acquire ownership
→ reconcile
→ fresh feed
→ READY
27. Redis Role
Redis can support:

Socket.IO adapter;

BullMQ;

caches;

rate limits;

presence;

ephemeral coordination;

provider/event fanout.

Redis is not authoritative financial truth.

28. Redis Failure
If Redis fails:

financial rows remain in PostgreSQL;

Engine state remains recoverable from DB;

API may degrade;

Socket fanout may degrade;

worker queues may pause.

Do not lose trade/payment/payout truth because Redis restarted.

29. Redis Memory
Monitor:

used memory
max memory
evictions
key count
queue depth
latency
Avoid unbounded:

session keys;

realtime history;

quote history;

notification cache.

30. Queue Scaling
BullMQ workers can scale horizontally by queue.

Recommended separate logical queues:

email
notifications
certificates
payment-reconciliation
payout-reconciliation
analytics
transparency
news-calendar
retention
maintenance
31. Queue Isolation
Do not put every job into one queue.

Example:

10-minute analytics job
must not block:

payout reconciliation
Separate concurrency/priority.

32. Worker Idempotency
Multiple worker replicas may receive retries.

Jobs must remain idempotent.

Examples:

certificate generation
email event
payout reconciliation
affiliate reversal
33. Realtime Scaling
Socket.IO initially on one or several API/realtime instances.

Multiple instances use Redis adapter.

Private room authorization remains server-side.

34. Quote Broadcast Rate
Engine processes every valid tick.

Browser receives throttled/coalesced updates.

Recommended:

4–10 updates/sec
per actively subscribed symbol.

35. Quote Coalescing
If provider sends:

50 ticks/sec
the browser does not need all 50 visual updates.

Maintain latest quote and broadcast on UI cadence.

Trading/risk processing still sees all valid ticks.

36. Realtime Subscription Scope
Do not broadcast every symbol to every user.

Users subscribe to:

current terminal symbol;

watchlist;

relevant account;

notification/user room.

This reduces bandwidth dramatically.

37. Realtime Backpressure
Slow clients:

bounded message buffers;

quote coalescing;

latest-value semantics;

disconnect/reconnect if necessary.

Critical state transitions must remain retrievable by API snapshot.

38. Account Realtime Rooms
Use:

user:<id>
account:<id>
symbol:<symbol>
Only clients authorized for account receive its account state.

39. Admin Realtime
Admin operational room should receive:

queue counts;

alerts;

system health;

review events.

Do not stream every raw market tick into admin Command Center.

40. Support Realtime
Support rooms:

support:ticket:<id>
Realtime:

message;

typing;

ownership;

presence.

Ticket messages are durable.

Typing/presence are ephemeral.

41. Frontend Rendering
React UI must not rerender entire terminal on every quote.

Use:

localized state;

memoized selectors where useful;

lightweight chart updates;

virtualized tables;

separate quote store.

42. Trading Tables
Positions/history lists:

virtualize large active tables;

paginate trade history;

cursor pagination for long history.

Do not render tens of thousands of historical rows at once.

43. Analytics
Analytics should not run expensive full-history aggregation on every dashboard load.

Use:

indexed queries
+
worker aggregates
+
read models
as scale grows.

44. Analytics Read Models
Possible daily aggregates:

daily P&L
trade count
win/loss
symbol P&L
session P&L
drawdown
holding-duration buckets
scalping contribution
Rebuildable from source trades.

45. Dashboard Caching
Safe candidates:

public transparency metrics;

challenge catalog;

static symbol metadata;

aggregated analytics.

Do not cache stale payout eligibility as authoritative truth.

46. Cache-Aside Pattern
Recommended:

read cache
→ miss
→ read DB
→ populate cache
For mutable critical state, use short TTL or explicit invalidation.

47. Cache Stampede
For high-traffic public metrics/catalog:

jitter TTL;

single-flight;

stale-while-revalidate.

Avoid hundreds of requests recalculating same expensive result.

48. Public Landing Traffic
Landing page should be scalable separately from trading API.

Use CDN for:

images;

fonts;

JavaScript;

CSS;

public static content.

Transparency metrics can be cached for short intervals.

49. Database Pagination
Prefer cursor pagination for large chronological tables.

Examples:

trade executions
audit
security events
support messages
notifications
payouts
Avoid deep:

OFFSET 500000
50. Database Index Review
Every new major list/filter should be checked using:

EXPLAIN (ANALYZE, BUFFERS)
Do not assume ORM-generated query is efficient.

51. N+1 Prevention
API list pages should avoid fetching related resources one-by-one.

Use:

joins;

batch queries;

explicit data loaders/read models.

52. Large JSON Columns
jsonb is useful for:

immutable snapshots;

metadata;

audit evidence.

Do not store frequently filtered core fields only inside JSON.

Extract searchable fields into columns.

53. Audit Volume
Audit logs can grow quickly.

At launch:

proper indexes;

cursor pagination;

retention according to policy.

At higher volume:

time partitioning may be introduced.

54. Security Log Volume
IP/device/security events may be high-volume.

Admin-configurable retention.

Potential future partitioning:

monthly
only when data volume requires.

55. Tick Archival
Do not write every raw market tick into main PostgreSQL by default.

If tick replay/audit becomes necessary:

bounded retention;

object storage;

time-series store;

dedicated optimized persistence.

Keep core transactional DB protected.

56. Payment Provider Scaling

Challenge payments are low compared with tick volume.

Priority:

correctness;
webhook idempotency;
provider rate limits;
reconciliation.

Operational scaling considerations for Plisio:
- Callback bursts: verify the bounded raw body first, then use durable fingerprint deduplication and idempotent fulfillment.
- Polling/reconciliation: claim bounded batches with `FOR UPDATE SKIP LOCKED`, a claim TTL, maximum attempts, and exponential backoff so workers neither duplicate authority nor overwhelm Plisio operations APIs.
- Provider rate limits: treat HTTP 429 and transient 5xx/transport errors as retryable without blindly repeating ambiguous invoice creation.

No special distributed payment microservice needed initially.

57. Payout Scaling
Payouts are admin-reviewed.

Do not optimize for huge automated payout throughput before it exists.

Prioritize:

one-send-only safety;

reconciliation;

audit;

queue visibility.

58. Fraud Query Scaling
Link analysis can be expensive.

Use indexed normalized hashes/keys:

IP
device ID
wallet hash
identity match keys
Do not repeatedly scan raw JSON security logs.

59. Fraud Graph
At initial scale, PostgreSQL queries/read models are enough.

Do not introduce graph database prematurely.

If link-analysis complexity later becomes a proven bottleneck, evaluate separately.

60. Competition Leaderboard
Do not sort all competition participants on every market tick.

Recommended:

Engine account result events
→ ranking updater
→ ranking read model/cache
→ API/Socket leaderboard
61. Leaderboard Refresh
Recommended:

1–5 seconds
for live competition leaderboard.

Ranking exactness at finalization is more important than sub-second live rank.

62. Notification Scaling
Notification creation is durable.

Email delivery is asynchronous.

Use worker queue.

A temporary email outage must not block API financial transactions.

63. Certificate Scaling
Certificate generation runs asynchronously.

Use object storage.

Regenerate/retry idempotently.

Do not generate large PDFs/images synchronously inside payout request.

64. File Upload Scaling
KYC/support uploads:

direct-to-object-storage signed upload where appropriate;

server authorizes object;

limits file size/type.

Avoid proxying very large files through API if unnecessary.

65. Rate Limiting
Protect:

login;

registration;

trading commands;

support spam;

payout requests;

search;

public APIs.

Distributed limits use Redis.

Critical account-state checks still occur server-side.

66. Load Test Profiles
At minimum create:

Profile A — Trader Login/Dashboard
1,000 concurrent users
dashboard refresh
notifications
account snapshots
Profile B — Realtime
1,000 Socket connections
watchlist subscriptions
4–10 Hz quote broadcast
Profile C — Trading
order bursts
position closes
SL/TP triggers
Profile D — Engine State
10k positions
25k positions
multi-symbol ticks
67. Engine Load Test Data
Test realistic distribution.

Example:

25,000 positions
across 50 symbols
rather than all positions on one symbol only.

Also test worst-case concentration:

high percentage on EURUSD
to discover hot-symbol bottleneck.

68. Tick Rate Testing
Test:

normal provider rate;

burst;

rapid volatility;

spread widening;

multi-symbol simultaneous updates.

Measure:

tick lag
processing time
event-loop lag
trigger count
CPU
memory
GC
69. Order Burst Testing
Simulate:

100
500
1000
near-simultaneous account commands across different users.

Also test many commands against one account to validate serialization.

70. Risk Burst
Scenario:

market gaps
→ thousands of accounts approach/breach floor
Measure:

breach detection time;

liquidation throughput;

DB write pressure;

queue/event pressure.

71. WebSocket Load
Measure:

connection establishment rate;

reconnect storm;

messages/sec;

outbound bandwidth;

Redis adapter load;

memory/client;

stale client cleanup.

72. Reconnect Storm
Simulate network/provider/server restart causing hundreds or thousands of browsers to reconnect.

Use:

client jitter/backoff;

server rate limits;

snapshot endpoints.

Avoid synchronized reconnect thundering herd.

73. Database Load Test
Measure:

connection utilization;

CPU;

disk IOPS;

lock waits;

slow queries;

deadlocks;

checkpoint behavior;

WAL growth;

backup interaction.

74. Queue Load Test
Test:

email backlog;

notification spike;

certificate burst after payouts/competition;

economic calendar sync;

reconciliation.

Verify critical queues are not starved.

75. Soak Testing
Run extended test to detect:

memory leaks;

Redis key leaks;

Socket room leaks;

DB connection leaks;

queue growth;

Engine state leak;

event-loop degradation.

76. Performance Regression Testing
Store baseline results for critical scenarios.

A major release should compare:

order latency
tick processing
API p95
Engine memory
DB query latency
WebSocket throughput
Flag significant regressions.

77. Profiling
Use runtime profiling only when needed.

Node/TypeScript targets:

CPU flamegraphs;

heap snapshots;

event-loop delay;

GC pause;

async resource leaks.

Profile production-like builds.

78. Logging Cost
Do not log every tick at INFO.

Suggested:

tick-level details → debug/trace selectively
execution/breach → info
unexpected failure → error
Excessive logging can become the bottleneck.

79. Metrics Cardinality
Avoid labels such as:

userId
accountId
orderId
on every metrics series.

High-cardinality identifiers belong in logs/traces, not Prometheus-style metric labels.

80. Horizontal API Scaling
When API CPU/latency requires:

add replica
provided:

sessions distributed;

Redis/shared cache;

DB pool adjusted;

Socket adapter configured.

81. Worker Autoscaling
Scale worker concurrency based on:

queue depth;

job age;

provider limits.

Do not exceed provider rate limits by blindly increasing workers.

82. Database Vertical Scaling
Before sharding PostgreSQL:

optimize queries;

indexes;

connection pool;

vacuum;

storage/IO;

read models;

compute tier.

Single PostgreSQL instance can support substantial scale.

83. Read Replicas
Possible future use:

analytics;

admin reporting;

heavy read-only queries.

Never use lagging replica for:

payout eligibility;

trading/risk decision;

payment confirmation state;

critical admin mutation precondition.

84. PostgreSQL Partitioning
Potential future candidates:

trade_executions
audit_records
security_events
account_events
Only introduce when table size/query patterns prove benefit.

85. Database Sharding
Not required for initial target.

Database sharding is a major complexity step and requires ADR.

Try:

indexing;

partitioning;

archiving;

read replicas;

vertical scale

first.

86. CDN
Use CDN for public/static assets.

Do not cache authenticated private API responses publicly.

87. Compression
Enable HTTP compression where beneficial.

Avoid repeatedly compressing already compressed images/files.

Realtime compression should be measured because CPU cost can outweigh bandwidth savings.

88. Payload Size
Trading account snapshot should remain compact.

Do not include full trade history on every equity update.

Separate:

snapshot
positions
history
analytics
89. API Field Selection
Avoid premature GraphQL.

REST DTOs can be designed for use-case-specific payloads.

Do not send giant database objects.

90. Admin Search Performance
Global search should query indexed identifiers first.

Search categories:

display IDs;

email;

phone;

payment/payout IDs;

ticket IDs.

Full fuzzy search can be added carefully.

No Elasticsearch required initially.

91. Support Search Performance
Support needs fast lookup by:

user ID
email
account ID
ticket ID
payment ID
payout ID
Use indexes/read models.

92. Cost Scaling
Measure cost per:

1,000 active traders
1M API requests
1M quote broadcasts
1,000 challenge purchases
1,000 payouts
1GB logs
This helps validate the low-price challenge business model.

93. Capacity Headroom
Do not run production continuously at 95–100% resource saturation.

Recommended target:

normal sustained CPU/memory well below hard maximum
so volatility/reconnect/breach bursts have headroom.

94. Degradation Strategy
Under overload, preserve critical operations first.

Priority:

Trading/risk
Financial state
Authentication/security
Payout/payment
Account state
Admin operations
Support
Analytics
Decorative/public realtime
Throttle/defer heavy analytics before risking trade-engine correctness.

95. Read-Only Mode
If infrastructure problem threatens writes:

READ_ONLY
may be activated.

Trading behavior must follow documented platform-mode semantics.

Do not silently enter an undocumented partial mode.

96. Trading Disabled Mode
For market/provider/system risk:

TRADING_DISABLED
block new trading/pending execution while preserving current state according to global safety rules.

97. Performance SLO Dashboard
Recommended internal dashboard:

API p50/p95/p99
Trading command p50/p95/p99
Tick processing p50/p95/p99
Feed lag
Engine event-loop lag
DB query p95
DB pool usage
Redis latency
Socket connections
Queue depth
Error rate
98. Capacity Review Trigger
Perform architecture capacity review when any of:

sustained Engine CPU > agreed threshold;

Engine memory pressure;

tick processing lag;

API p95 above target;

DB lock/contention growth;

reconnect storms;

queue backlog cannot recover;

capacity projection exceeds 2× measured safe load.

99. Scale Change Process
Major scaling change:

measure
→ identify bottleneck
→ design
→ ADR if architectural
→ load test
→ staging
→ production rollout
→ compare metrics
Do not add Kafka/Kubernetes/microservices purely because the user count increased.

100. Acceptance Criteria
The performance architecture is acceptable when:

1,000 concurrent users are load-tested;

10k–25k open-trade scenarios are measured;

Engine performs no DB query per tick;

tick handling uses symbol/account indexes;

API is horizontally scalable;

Redis is not financial truth;

WebSocket broadcasts are throttled;

DB queries are indexed/paginated;

critical queues are isolated;

restart/reconnect storms are tested;

scaling decisions are based on metrics;

future Engine sharding includes single-owner fencing.
