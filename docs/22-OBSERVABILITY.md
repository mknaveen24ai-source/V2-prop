22 — Observability

Logging: Pino structured logs
Goal: trace user action → API → Engine/provider/worker → DB/audit outcome.

1. Correlation IDs

Generate at edge if absent.

Propagate:

requestId
correlationId
clientCommandId
jobId
providerEventId

Use in logs/audit/outbox where relevant.

2. Log Structure

Common fields:

service
environment
version
level
message
requestId
correlationId
userId
accountId
operation
durationMs
errorCode

Only include sensitive identifiers when needed and permitted.

3. Services

Distinct service name:

web
admin
support
api
engine
worker

4. Redaction

Redact:

password;

token;

cookie;

Authorization;

2FA secret;

provider secret;

KYC document;

private key.

Configure logger redaction centrally.

5. API Metrics

Track:

request rate;

latency p50/p95/p99;

status/error rate;

auth failures;

rate-limit hits;

DB query latency;

pool saturation.

6. Engine Metrics

Track:

ticks/sec
tick processing latency
feed lag
active accounts
open positions
pending orders
orders/sec
executions/sec
command latency
risk evaluations/sec
breaches
reconciliation duration
Engine ready state

7. Feed Metrics

Per provider/symbol aggregate:

connected;

last tick age;

sequence gaps;

reconnect count;

stale symbols;

provider errors.

8. Realtime Metrics

connections;

reconnects;

room counts;

outbound messages/sec;

bytes/sec;

dropped/coalesced updates;

auth failures.

9. Worker Metrics

queue depth;

active;

completed;

failed;

retry count;

oldest job age;

outbox backlog.

10. Payment Metrics

pending;

confirmation time;

mismatch count;

provider failures;

duplicate webhooks;

confirmed-to-challenge latency.

11. Payout Metrics

requested;

under review;

approved;

processing;

paid;

rejected;

average processing duration;

SLA breaches;

provider failure.

12. Risk Metrics

warnings by rule;

breaches by rule;

challenge failures;

funded failures;

daily reference resets;

news-window violations;

scalping violations.

13. Fraud Metrics

Operational only:

cases opened;

cases unresolved;

signals by type;

shared-wallet signals;

shared-device signals.

Do not use metric counts publicly as proof of fraud.

14. Support Metrics

open;

urgent;

unassigned;

SLA;

first response;

resolution;

agent workload.

15. Database Metrics

CPU/storage;

connections;

active/idle;

slow query;

lock waits;

deadlocks;

replication/PITR health if applicable;

backup status.

16. Redis Metrics

latency;

memory;

evictions;

connections;

command errors;

queue health.

17. Health Endpoints

Each backend service:

/live
/ready
/version

Liveness

Process alive.

Readiness

Can safely serve intended traffic.

Engine not ready until reconciliation + feed prerequisites complete.

18. Dependency Health

Readiness may consider:

DB;

Redis;

required provider.

Do not mark service dead because optional email provider is down.

Expose degraded status separately.

19. Alerts

Critical examples:

Engine not ready
Market feed stale
Postgres unavailable
Redis unavailable
Payout provider failures
Outbox backlog
Queue failure spike
Error-rate spike
Emergency control activated
Backup/PITR failure

20. Alert Severity

SEV1 platform/trading/financial critical
SEV2 major degradation
SEV3 limited degradation
SEV4 warning/info

Runbooks in 33-INCIDENT-RUNBOOKS.md.

21. Audit vs Logs

Audit:

durable business/security action evidence.

Logs:

operational diagnosis.

Do not rely on transient logs as sole proof of admin financial action.

22. Tracing

Distributed tracing is optional initially.

If introduced, prioritize:

API→DB;

API→Engine command;

API→provider;

worker→provider.

Do not add heavy tracing to every market tick without measuring overhead.

23. Dashboard Set

Recommended:

Platform Overview

API

Engine/Market Feed

Database/Redis

Payments/Payouts

Worker/Queues

Support

Security/Fraud operations

24. Retention

Operational log retention can differ by environment.

Security IP/device logs have admin-configurable retention.

Audit/financial retention follows stricter policy.

25. Acceptance Criteria

request correlation end-to-end;

Engine/feed measurable;

payout SLA measurable;

queues visible;

backups monitored;

critical alerts mapped to runbooks;

sensitive log redaction tested.