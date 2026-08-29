23 — Deployment & Infrastructure

Initial target: Google Cloud Platform
Local: Docker Compose
No Kubernetes requirement

1. Runtime Units

Deploy separately:

web
admin
support
api
engine
worker

Shared infrastructure:

PostgreSQL
Redis
Object Storage
Reverse Proxy / Load Balancer

Later:

Separate MT5/Wine/DWX trading host

2. Recommended Initial GCP Shape

Prefer operational simplicity.

Possible mapping:

Web/Admin/Support/API/Worker:
container-based compute service or VM/container host

Engine:
dedicated container/VM with stable CPU/memory

PostgreSQL:
managed PostgreSQL where budget permits

Redis:
managed Redis or controlled private VM/container initially

Storage:
GCP object storage

Secrets:
managed secret store

Exact service product should be selected from current cost/credit constraints at deployment time.

3. Network

Public:

HTTPS load balancer/reverse proxy;

web;

admin;

support;

API endpoint.

Private:

PostgreSQL;

Redis;

Engine control transport;

worker;

provider credentials;

storage private endpoints where practical.

4. TLS

Production HTTPS required.

Redirect HTTP→HTTPS.

HSTS after domain/TLS verified.

5. DNS

Recommended subdomains:

www.example.com
app.example.com
admin.example.com
support.example.com
api.example.com

Exact domain TBD.

6. Local Compose Isolation

Run V2:

docker compose -p propfirm-v2 up -d

V2 uses separate:

network;

Postgres volume;

Redis;

ports;

container names.

Never reuse V1 database volume.

7. Local Ports

Recommended:

web      3000
admin    3001
support  3002
api      4000
engine   4100 internal/health
postgres 5433 host
redis    6380 host

8. Environment Separation

local
test
staging
production

Separate:

DB;

Redis;

secrets;

providers/sandbox;

storage prefix/bucket;

cookies/domains.

9. Docker Images

Use multi-stage builds.

Requirements:

non-root runtime user where practical;

minimal runtime image;

lockfile install;

healthcheck;

build metadata;

no dev dependency execution in production unless needed.

10. API Scaling

Stateless API replicas behind load balancer.

Shared state:

PostgreSQL;

Redis;

session store.

No in-memory-only session truth.

11. Worker Scaling

Scale by queue.

Potential queues:

critical-finance
notifications
email
certificates
reconciliation
analytics
maintenance

Do not let long analytics jobs block payout reconciliation.

12. Engine Deployment

Initial:

one authoritative Engine instance

with fast restart/reconciliation.

Do not run two active instances on same accounts without fencing/sharding.

Engine should receive stable CPU resources.

13. Future Engine HA

When required:

shard by account;

lease/fencing token;

no dual ownership;

warm standby;

automatic or manual failover after safe ownership transfer.

Requires ADR before implementation.

14. MT5 Host

Later:

separate VM/VPS
Fedora/Windows-compatible host as chosen
Wine + MT5 if Linux route
DWX/bridge

Do not run MT5 inside web/API containers.

Restrict network access to trusted Engine/provider adapter.

15. PostgreSQL

Production recommendations:

private network;

TLS;

automated backups;

PITR where supported;

connection limits;

monitoring;

maintenance window;

restore testing.

16. Backup

Automated.

PITR where supported.

Define:

retention;

backup frequency;

RPO;

RTO;

restore drill schedule.

Values finalized before production.

17. Redis

Private.

Use authentication/TLS as supported.

Redis loss must not destroy durable financial truth.

BullMQ data recovery strategy documented.

18. Object Storage

Use for:

KYC;

support attachments;

certificates;

exports.

Private bucket.

Signed/authorized temporary access.

Lifecycle retention by data category.

19. Secrets

Managed secret store preferred.

Inject at runtime.

Do not bake secrets into image.

20. CI/CD

GitHub Actions:

install
format
lint
typecheck
unit
integration
build
selected e2e
container build
staging deploy
production promotion

21. Migration Deployment

Before app rollout:

validate migration;

backup for risky change;

apply compatible migration;

deploy app;

verify;

contract/remove old schema only later.

22. Rollback

Application rollback must consider schema compatibility.

Do not assume older image works after destructive migration.

Use expand/contract.

23. Observability

Every deployment publishes:

service version;

git commit;

build time.

Health and metrics wired before production.

24. Autoscaling

Web/API/worker may autoscale later.

Engine autoscaling is not generic replica scaling.

Do not autoscale Engine without account ownership model.

25. Resource Limits

Set CPU/memory requests/limits appropriate to runtime even without Kubernetes.

Monitor:

OOM;

event loop lag;

Engine GC;

DB pool.

26. Security Edge

rate limiting;

WAF/CDN optional;

CORS;

security headers;

admin protection;

DDoS controls from cloud platform where available.

27. Admin Access

Admin app may be internet-accessible via HTTPS, but:

mandatory 2FA;

strict rate limit;

session limits;

security logs.

Optional IP allowlist may be added later but is not required by current product rule.

28. Platform Modes

Mode stored durably and propagated to API/Engine.

Do not depend on one frontend environment flag.

29. Emergency Close

Emergency request survives caller/browser disconnect.

Use durable job/state:

requested
→ executing
→ completed/failed

Idempotent.

30. Deployment Checklist

Before production:

legal country list;

18+ policy;

secret rotation;

backups/PITR;

restore test;

provider production credentials;

webhook validation;

KYC storage permissions;

TLS;

admin 2FA;

alert routes;

runbook;

load test;

Engine recovery test.

31. Acceptance Criteria

V2 isolated from V1;

private DB/Redis;

backups + PITR;

Engine separately deployable;

no Kubernetes dependency;

MT5 isolated;

secrets managed;

staging before production;

rollback/migration safe.