23 — Deployment & Infrastructure

Project: PropFirm V2
Initial Cloud Target: Google Cloud Platform
Local Runtime: Docker Compose
Orchestration Requirement: No Kubernetes requirement at launch
Deployment Model: Separately deployable frontend surfaces + API + Engine + Worker
Durable Truth: PostgreSQL
Ephemeral/Queue/Realtime Coordination: Redis
Object Storage: Private cloud object storage
Live Market Data: Engine outbound HTTPS/SignalR connection to BiQuote
Primary Principle: Prefer operational simplicity, isolation and recoverability over infrastructure complexity.
Related Docs: 02-ARCHITECTURE.md, 22-OBSERVABILITY.md, 24-ENVIRONMENT-CONFIG.md, 25-REALTIME-EVENTS.md, 26-DATA-INTEGRITY.md, 31-PROVIDER-INTEGRATIONS.md, 32-PERFORMANCE-SCALING.md, 33-INCIDENT-RUNBOOKS.md

1. Purpose

This document defines how PropFirm V2 is built, packaged, deployed, networked, operated, backed up, scaled and recovered.

It covers:

local Docker Compose
test/staging/production isolation
GCP deployment shape
runtime unit separation
container images
networking
DNS
TLS
reverse proxy/load balancing
PostgreSQL
Redis
object storage
secret management
worker queues
Trading Engine deployment
future Engine HA
BiQuote egress and optional future MT5/DWX isolation
CI/CD
database migrations
rollbacks
health checks
autoscaling
resource limits
backup/PITR
restore drills
platform modes
emergency close
operational security
deployment observability
production readiness

It deliberately does not lock:

a specific GCP compute product before cost/credit review
Kubernetes
Kafka
Elasticsearch
premature read replicas
premature Engine sharding
an optional future MT5 bridge host architecture

2. Infrastructure Philosophy

The initial infrastructure must be:

simple enough for a small team to operate
isolated from V1
recoverable
observable
secure by default
cheap enough for early-stage operation
scalable without complete rewrite

Do not optimize for:

maximum theoretical scale
fashionable cloud architecture
many microservices
multi-region active-active
Kubernetes expertise

before measured production need exists.

3. Runtime Units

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
Secret Store
Observability backend

Selected live provider connectivity:

Engine outbound HTTPS/SignalR to `biquote.io`

Optional later:

Separate MT5/Wine/DWX trading host for an optional adapter only

4. Runtime Unit Ownership

web

Purpose:

public landing
Trader portal
Trading terminal frontend

Should not contain:

database credentials
provider secrets
authoritative trading logic

5. admin

Purpose:

SUPER_ADMIN frontend

Separate:

origin
auth surface
JWT audience
cookies
route namespace

from Trader/Support.

6. support

Purpose:

Support Agent workspace

Separate deployment/surface from Admin.

7. api

Purpose:

business/application API
auth
REST endpoints
socket gateway where selected
provider-facing HTTP endpoints/webhooks
Admin/Support APIs

API should remain horizontally scalable where possible.

8. engine

Purpose:

live trading execution
risk evaluation
market-data consumption
account hot state

Engine is separately deployable from API.

Initial topology:

one authoritative Engine instance

9. worker

Purpose:

BullMQ/background jobs
email
notifications
certificates
reconciliation
payment polling
payout reconciliation
economic-calendar sync
analytics
maintenance
cleanup

Worker must not become a second business-rule implementation.

10. Shared Infrastructure

Shared durable/operational infrastructure:

PostgreSQL
Redis
Object Storage
Load Balancer / Reverse Proxy
Secrets
Monitoring/Logging

11. Initial GCP Strategy

Initial cloud target:

Google Cloud Platform

Exact GCP service product remains selected at deployment time using:

available credits
monthly cost
operational complexity
performance
private networking needs
persistent-connection support
resource predictability
backup support

12. GCP Service Selection Rule

Do not hardcode a specific GCP product into domain/application architecture.

The deployment layer should be able to choose a suitable:

container-based compute service
or
VM/container host

for stateless services.

13. Recommended Initial GCP Shape

Conceptual:

Web/Admin/Support
→ container/static-compatible hosting

API
→ container service or VM/container host

Worker
→ container service or VM/container host

Engine
→ dedicated container/VM with stable CPU/memory

PostgreSQL
→ managed PostgreSQL where budget permits

Redis
→ managed Redis where budget permits
   OR
   controlled private VM/container for early stage

Object Storage
→ GCP object storage

Secrets
→ managed secret store

Optional MT5/DWX adapter (when enabled)
→ separate trading VM/VPS when enabled

14. Why Engine Is Different

API can usually scale statelessly.

Engine owns:

hot trading state
open positions
pending-order indexes
risk state
market-data subscriptions
account command serialization

Therefore Engine deployment requires stronger ownership semantics.

15. Initial Availability Strategy

At launch prefer:

one active Engine
+
fast restart
+
durable reconciliation
+
strong monitoring

rather than two active Engines without fencing.

16. No Kubernetes Requirement

Do not require:

GKE
Kubernetes manifests
Helm
operators
service mesh

at launch.

17. When Kubernetes Could Be Considered

Only after evidence that:

service count
deployment complexity
autoscaling needs
traffic volume
multi-region needs
operational maturity

justify it.

Requires ADR.

18. Deployment Stages

Recommended progression:

Stage 1 — Local
Stage 2 — Test/CI
Stage 3 — Staging
Stage 4 — Initial Production
Stage 5 — Scale when measured

19. Stage 1 — Local

Run:

web
admin
support
api
engine
worker
PostgreSQL
Redis
Mock providers

through Docker Compose where practical.

20. Stage 2 — Test / CI

Use isolated:

test DB
test Redis
mock providers
test storage
test email sink
fixed clocks

No production providers.

21. Stage 3 — Staging

Use:

production-like service separation
isolated PostgreSQL
isolated Redis
staging object storage
provider sandboxes
staging domains
real deployment pipeline
migration rehearsal
load/security testing

22. Stage 4 — Initial Production

Use:

real GCP application infrastructure
private PostgreSQL
private Redis
real object storage
approved providers
separate Engine
separate Worker
TLS
secrets manager
backups
alerts

MT5 host only when MT5 integration is enabled.

23. Stage 5 — Scale When Measured

Possible future additions:

multiple API replicas
multiple Worker replicas
queue specialization
Engine sharding
warm standby
read replicas
dedicated analytics pipeline
additional market-data providers
CDN/WAF

No addition solely because it is fashionable.

24. Local Compose Isolation

Run V2 as:

docker compose -p propfirm-v2 up -d

25. V2 Isolation

V2 must use separate:

Docker project
network
PostgreSQL volume
Redis instance/data
ports
container names
environment files
storage path/bucket

26. Never Reuse V1 Database Volume

Explicitly forbidden:

mount V1 database volume into V2 PostgreSQL

V2 is a clean project.

27. Never Reuse V1 Redis Data

Do not inherit:

sessions
BullMQ jobs
cache keys
socket state
rate-limit keys

from V1.

28. Local Ports

Recommended defaults:

web       3000
admin     3001
support   3002
api       4000
engine    4100 internal/health
postgres  5433 host → 5432 container
redis     6380 host → 6379 container

29. Port Flexibility

Local defaults may change for port conflicts.

Code must use typed environment configuration, not hardcoded localhost:4000.

30. Local Network

Recommended Compose network:

propfirm-v2

or Compose-generated equivalent.

Internal services should reach each other through service DNS names.

31. Local Service DNS

Example:

postgres:5432
redis:6379
api:4000
engine:4100

inside Compose network.

32. Local Public Exposure

Only expose ports necessary for local development.

PostgreSQL/Redis host ports are for developer tooling only.

33. Production Network Zones

Conceptually separate:

PUBLIC EDGE
APPLICATION PRIVATE NETWORK
DATA PRIVATE NETWORK
TRADING PROVIDER NETWORK

34. Public Edge

Internet-facing:

www/app
admin
support
api
load balancer/reverse proxy

35. Private Network

Private:

PostgreSQL
Redis
Engine internal control transport
Worker internal dependencies
optional future MT5 bridge
provider credentials/endpoints where possible

36. No Public PostgreSQL

Production PostgreSQL must not be directly internet-accessible.

37. No Public Redis

Production Redis must not be directly internet-accessible.

38. No Public Engine Control Port

Engine internal control/health transport should not be publicly reachable unless explicitly secured/required.

39. No Public Provider Ingress

The selected BiQuote path is outbound-only from Engine. Any optional future MT5/DWX bridge should
accept traffic only from trusted Engine/provider-adapter infrastructure.

40. Reverse Proxy / Load Balancer

Responsibilities may include:

TLS termination
HTTP→HTTPS redirect
routing
security headers
request-size limits
WebSocket upgrade
health checks
rate/DDoS controls where available

41. WebSocket Support

The public edge must support:

Socket.IO/WebSocket

for realtime.

Configure:

upgrade headers
timeouts
idle behavior
connection draining

based on selected platform.

42. Connection Draining

During deployment, realtime/API infrastructure should allow graceful connection draining where supported.

Clients reconnect through normal snapshot recovery.

43. TLS

Production HTTPS is mandatory.

44. HTTP Redirect

Public HTTP:

301/308 → HTTPS

after deployment is ready.

45. HSTS

Enable only after:

production domains confirmed
TLS stable
subdomain implications reviewed

Do not accidentally lock broken domains into HTTPS during testing.

46. TLS Certificate Management

Prefer managed certificate issuance/renewal where available.

Monitor certificate expiry even when managed.

47. Internal TLS

Use TLS for private service/database/provider connections where supported/appropriate.

48. DNS

Recommended public layout:

www.example.com
app.example.com
admin.example.com
support.example.com
api.example.com

Exact production domain:

TBD

49. DNS Separation

Separate subdomains improve:

security surface isolation
cookies
CORS
deployment independence
monitoring

50. DNS TTL

Use lower TTL during initial migration/cutover where operationally useful.

Increase after stability if desired.

Exact value is operational configuration.

51. DNS Verification

Before production:

domain ownership
TLS
redirects
CORS
cookie scope
email links
webhook callback URLs

must be verified.

52. Environment Separation

Canonical environments:

local
test
staging
production

53. Separate Environment Resources

Each environment has separate:

PostgreSQL
Redis
secrets
provider credentials/modes
storage bucket/prefix
cookies
origins/domains
queues
MT5/sandbox connection where applicable

54. No Shared Production DB

Staging/test must never share the production database.

55. No Shared Production Redis

Staging/test must never share production Redis.

56. No Shared Production KYC Bucket

KYC/support upload test files stay outside production storage.

57. Production Provider Guard

Staging/test must not have access to real outgoing payout credentials.

58. Staging Banner

Admin/Support staging surfaces should display:

STAGING

clearly to reduce operator mistakes.

59. Docker Build Principles

Use:

multi-stage builds
lockfile install
minimal runtime image
non-root runtime user where practical
production-only runtime dependencies
healthcheck or platform health configuration
build metadata

60. Monorepo Build

Build only the target application/service plus required workspace dependencies.

Avoid copying the entire dev environment into every runtime image.

61. pnpm

Use lockfile-controlled install:

pnpm-lock.yaml

62. Reproducible Install

CI/container build should use frozen lockfile behavior.

63. TypeScript Build

Compile strict TypeScript before production image.

Production runtime should not depend on TypeScript transpilation at request time.

64. Source Maps

If production source maps are generated:

store securely
upload to observability system if used
do not expose publicly unintentionally

65. Non-Root Runtime

Containers should run as non-root where compatible.

66. Read-Only Filesystem

Use read-only runtime filesystem where feasible.

Writable paths should be explicit.

67. Temp Directory

If temporary files are needed:

bounded
non-sensitive where possible
cleaned

KYC uploads should go to object-storage workflow, not persistent container disk.

68. Container Image Secrets

Never bake:

.env
JWT keys
provider API keys
database password
MT5 password
storage credentials

into the image.

69. Build Metadata

Each image should include safe metadata:

service
version
git commit
build time

70. Image Tagging

Recommended:

git SHA
release version

Avoid relying only on mutable:

latest

for production rollback.

71. Image Registry

Use a private/controlled container registry.

72. Image Scanning

Enable vulnerability scanning where available.

Do not block emergency patch deployment solely on noisy false positives without triage, but critical known exploitable issues should block normal release.

73. Dependency Security

CI should detect known vulnerable dependencies using selected tooling.

74. API Deployment

API is designed to be:

stateless at process level

for durable session/business state.

75. Shared API State

Shared through:

PostgreSQL
Redis
durable session records
object storage

76. No In-Memory Session Truth

If one API replica dies, valid sessions should not disappear solely because they were in memory.

77. API Horizontal Scaling

Future:

N API replicas
→ load balancer

78. API Replica Readiness

Replica enters load balancer only after:

config validated
DB/Redis dependencies initialized
required migrations compatible
startup checks complete

79. Graceful API Shutdown

On termination:

stop accepting new traffic
drain requests
close Socket.IO connections gracefully where possible
close DB/Redis clients
exit

80. Web/Admin/Support Deployment

Frontend surfaces can be deployed independently.

81. Frontend Cache

Static assets should use content-hashed caching.

HTML/runtime manifests should avoid stale-cache deployment breakage.

82. Frontend Rollback

Previous image/static release must remain available for rapid rollback.

83. Frontend/API Compatibility

Rolling deploys require backward-compatible contracts across deployment window.

84. Worker Deployment

Worker is separately deployable.

85. Worker Queues

Recommended logical queue families:

critical-finance
notifications
email
certificates
reconciliation
analytics
maintenance

86. Queue Priority

Critical financial/reconciliation work must not be starved by:

analytics
bulk exports
maintenance

87. Worker Scaling

Scale per queue/capability.

88. Critical Finance Worker

May handle:

payout provider operations
refund reconciliation
payment reconciliation
financial repair jobs

with strict idempotency.

89. Notification Worker

Handles:

email
in-app fanout
certificate delivery

as configured.

90. Analytics Worker

Should be resource-isolated enough that expensive analytics cannot impact payout/reconciliation queues.

91. Worker Concurrency

Configure queue concurrency from:

provider limits
DB pool
CPU
job characteristics

not arbitrary high values.

92. Worker Retry

Use:

bounded retries
backoff
jitter
dead-letter/failure handling

where appropriate.

93. Worker Idempotency

Assume every job may run twice.

94. Worker Shutdown

Gracefully stop claiming jobs, finish/abandon safely according to queue semantics.

95. BullMQ Redis Dependency

BullMQ requires Redis.

Redis failure can delay jobs.

It must not erase already committed durable financial truth.

96. BullMQ Recovery

Document:

job retry
failed jobs
stalled-job detection
dead-letter handling
reconciliation from PostgreSQL

97. Queue Is Not Business Truth

A missing BullMQ job does not mean business state disappeared.

Critical workflows must be recoverable from PostgreSQL/outbox/reconciliation.

98. Engine Deployment

Initial:

one authoritative Engine instance

99. Engine Resources

Engine should receive:

stable CPU
predictable memory
low scheduling jitter
fast network to market-data/provider transport
fast network to PostgreSQL/Redis where needed

100. Engine CPU

Avoid aggressive CPU overcommit.

Trading/risk loop latency matters.

101. Engine Memory

Monitor:

hot accounts
positions
orders
symbol indexes
market data
GC
heap growth

102. Engine Readiness

Engine is not READY until:

durable state loaded
ownership established
market data ready
positions/orders reconciled
risk state reconciled
required configs loaded

103. Engine Liveness

Liveness answers:

process alive?

Do not restart healthy process simply because market provider is temporarily stale unless runbook says so.

104. Engine Readiness vs Liveness

Keep separate.

105. Engine Restart

On restart:

start not-ready
load durable accounts
rebuild indexes
reconcile
establish provider state
mark READY

106. Engine Crash Recovery

No process-local state may be the only durable evidence of:

execution
balance
risk breach
payout lock
scaling operation

107. One Engine Owner

Never run two active Engine instances on the same TradingAccounts without fencing.

108. Blue/Green Engine Danger

Generic blue/green strategy cannot simply run:

old Engine active
+
new Engine active

on same accounts.

109. Engine Deployment Strategy

Until fencing exists:

controlled stop
→ ownership/reconciliation
→ start new Engine

or another explicit safe handoff.

110. Engine Maintenance Window

Production Engine deployment may need a short trading maintenance/lock period if no safe live handoff exists.

The exact user-facing policy must be documented before launch.

111. Engine Deployment During Open Positions

Must preserve:

positions
pending orders
risk state
feed state

through durable recovery.

112. Engine Version Compatibility

Database schema/config versions must remain compatible through deployment.

113. Future Engine HA

Future requirements:

account sharding
lease
fencing token/generation
no dual ownership
warm standby
safe failover
reconciliation

114. Engine Sharding Key

Recommended conceptual:

TradingAccount ID

or stable partitioning thereof.

Final model requires ADR.

115. Fencing

A stale Engine must be unable to commit after a new owner takes over.

116. Warm Standby

Standby may:

preload state
monitor health

but must not execute commands until promoted with valid ownership.

117. Engine Failover

Failover:

detect active failure
→ obtain new ownership/fence
→ reconcile durable/provider state
→ mark new owner READY
→ accept commands

118. Manual vs Automatic Failover

Launch future HA may start with manual controlled failover before automation.

Requires ADR.

119. Engine Autoscaling

Do not use generic:

CPU > 70%
→ add Engine replica

without account ownership/sharding.

120. Optional MT5 Host

MT5 is a separate deployment unit only if the optional Mt5DwxMarketDataProvider is enabled. It is
not required for the selected BiQuote launch path.

121. Optional MT5 Architecture

Conceptual:

MT5 terminal
→ DWX/bridge
→ trusted network
→ Market/Execution Provider Adapter
→ Engine

122. MT5 OS

Possible future host:

Windows
or
Linux/Fedora-compatible host + Wine

Exact production route:

TBD

123. MT5 Host Isolation

Do not run MT5 inside:

web container
admin container
support container
API container

124. MT5 Resource Isolation

MT5 host should have:

stable CPU
adequate memory
persistent profile/config storage
reliable disk
reliable network
supervised process

125. MT5 Process Supervision

Use OS/service manager to ensure:

start
restart
logging
crash visibility

126. Wine Process Supervision

If Wine route:

Wine server/process
MT5 terminal
DWX/bridge

need explicit supervision/runbook.

127. MT5 Auto-Update Risk

Uncontrolled MT5 auto-update may break integration.

Production runbook should define:

update timing
testing
rollback

before real-money use.

128. MT5 Credentials

Stored in managed secrets/config appropriate to trading host.

Never placed in Git.

129. MT5 Network Rules

Only trusted Engine/provider adapter addresses may communicate with bridge.

130. MT5 Backup

Back up:

bridge config
EA/config files
deployment scripts
non-secret terminal config where useful

Secrets remain in secret manager.

131. MT5 Disaster Recovery

Document how to provision a replacement host from scratch.

Do not depend on one manually configured laptop/desktop.

132. PostgreSQL Role

PostgreSQL is durable truth.

133. Production PostgreSQL Requirements

Recommended:

private network
TLS
automated backups
PITR where supported
connection limits
monitoring
maintenance window
restore testing

134. Managed PostgreSQL

Prefer managed PostgreSQL where budget/credits permit because it reduces:

backup complexity
patching burden
failover burden
monitoring burden

135. Self-Managed PostgreSQL

If budget forces early self-managed deployment, document:

persistent disk
backup
PITR/WAL strategy
patching
monitoring
disk growth
failover
restore

before production.

136. PostgreSQL Public Access

Disabled.

137. PostgreSQL Authentication

Use dedicated service credentials.

Avoid one superuser account for all services.

138. PostgreSQL Roles

Potential:

app_api
app_engine
app_worker
migration
read-only support/reporting

subject to Database Design.

139. Migration Role

Schema migration credentials may have stronger privileges than runtime services.

Do not inject migration superuser into every runtime container.

140. Connection Pool

Size from:

DB max connections
API replica count
Engine
Worker concurrency
Admin/Support
migrations
monitoring

141. Pool Budget

Total potential connections must remain below database capacity with headroom.

142. Pooler

A connection pooler may be added if required.

Do not add complexity before measured need.

143. Row Lock Compatibility

Critical financial/Engine transaction paths must preserve required locking semantics if a pooler is introduced.

144. DB Timeouts

Configure:

statement timeout
idle transaction timeout
lock timeout

based on workload.

Exact values are operational TBD.

145. DB Monitoring

Track:

connections
CPU
memory
disk
IOPS/latency
query latency
locks
deadlocks
long transactions
vacuum/bloat
replication/PITR health

146. DB Disk

Alert before exhaustion.

147. DB Migrations

Only through version-controlled migration tooling.

148. DB Manual Changes

Avoid manual production schema edits.

Emergency changes must later be captured in migration/history.

149. Backup

Production backup is mandatory.

150. Backup Objectives

Define:

retention
backup frequency
RPO
RTO
restore drill schedule

before production.

151. RPO

Recovery Point Objective:

maximum acceptable data loss

Exact value:

TBD before production

152. RTO

Recovery Time Objective:

maximum acceptable restoration time

Exact value:

TBD before production

153. PITR

Enable point-in-time recovery where supported.

154. Backup Encryption

Backups encrypted at rest.

155. Backup Access

Least privilege.

156. Backup Region

If available/budget appropriate, consider backup copy outside the primary failure domain.

Exact cross-region policy requires cost/risk decision.

157. Restore Is Part of Backup

A backup never tested for restore is not sufficient.

158. Restore Drill

Periodically:

provision isolated restore target
restore database
run migrations if needed
run integrity/reconciliation checks
measure restore time
document result

159. Restore Drill Data

Protect production-derived PII if restore drill uses production backup.

Prefer restricted isolated environment.

160. Restore Verification

Verify:

users
Challenge state
trading accounts
executions
ledger
payments
payouts
KYC metadata
audit
outbox

161. Provider Reconciliation After Restore

Critical:

external providers may have advanced beyond restored DB time

Before resuming:

payout sends
refunds
payment fulfillment
trading

reconcile.

162. Restore Safe Mode

After major restore:

financial sends disabled
trading disabled/limited as appropriate
provider reconciliation
ledger check
Engine state reconstruction
then reopen

163. Redis Role

Redis supports:

BullMQ
Socket.IO adapter
caching
rate limits
presence
ephemeral coordination

164. Redis Must Be Private

No internet exposure.

165. Redis TLS/Auth

Use authentication/TLS as supported by selected deployment.

166. Redis Persistence

Redis persistence strategy depends on managed/self-hosted deployment.

Even with persistence, Redis is not sole durable financial truth.

167. Redis Loss

Must not destroy:

ledger
payout truth
payment truth
Challenge truth
trade executions
KYC truth

168. Redis Loss Impact

May cause:

queue delays
lost ephemeral presence
socket fanout degradation
cache misses
rate-limit resets

169. Redis Recovery

After Redis recovery:

rebuild caches
resume BullMQ
reconcile durable jobs/state
clients resnapshot

170. BullMQ Durability Strategy

Critical jobs should be reconstructible from:

outbox
provider operation table
business state
reconciliation scan

171. Redis Memory

Monitor:

used memory
evictions
fragmentation
connections
command latency
blocked clients
queue depth

172. Redis Eviction

Do not allow eviction policy to silently remove critical queue/rate state unexpectedly without understanding behavior.

173. Object Storage

Use private object storage for:

KYC
support attachments
certificates
exports
future evidence artifacts

174. Bucket Isolation

Separate by environment.

Potentially separate sensitive classes:

KYC
support
certificates/exports

if access/retention needs differ.

175. Private Objects

No public ACL.

176. Access

Use:

short-lived signed URL
or
authorized API streaming

177. Object Naming

Use opaque IDs.

Do not embed PII in object key.

178. Encryption

Provider-managed encryption at rest minimum.

Additional application encryption where required by KYC/security docs.

179. Lifecycle Retention

Different categories need different retention.

Do not apply one global deletion rule.

180. Object Versioning

May be enabled where useful for accidental overwrite protection.

KYC submission immutability should primarily be enforced by application/data model, not reliance on object versioning alone.

181. Deletion

Object deletion should follow:

retention eligibility
legal requirements
business state
audit

182. Orphan Cleanup

Background job may detect unattached temporary uploads.

Do not delete finalized evidence.

183. Storage Monitoring

Track:

capacity/cost
upload failures
access failures
signed URL errors
malware scanning failures if enabled

184. Secrets

Use managed secret store where possible.

185. Secret Injection

Inject at runtime.

186. No Secret in Image

Never bake into Docker image.

187. No Secret in GitHub Logs

CI masks secrets and avoids set -x or equivalent around secret operations.

188. Secret Scope

Inject only to services that require secret.

189. Payout Secret

Outgoing payout provider credentials should be available only to the authorized execution worker/service.

190. Optional MT5 Secret

When the optional adapter is enabled, its credentials are available only to the Engine/trading
host/provider adapter.

191. DB Migration Secret

Migration workflow may have elevated DB privileges unavailable to normal app runtime.

192. Secret Rotation

Before production document:

JWT signing-key rotation
encryption-key rotation
provider credential rotation
DB credential rotation
optional MT5 credential rotation when enabled

193. Secret Version

Use secret versions rather than overwriting without trace where supported.

194. Secret Rotation Rollout

Deploy compatible readers before revoking old key where necessary.

195. CI/CD

Primary:

GitHub Actions

196. CI Pipeline

Recommended:

checkout
install
format check
lint
typecheck
unit tests
integration tests
build
selected E2E
security/dependency checks
container build
image scan
publish immutable image
staging deploy
staging smoke tests
manual/controlled production promotion
production smoke tests

197. CI Branch Policy

Never deploy production from arbitrary unreviewed branch.

198. Main Branch

Production release should originate from:

reviewed/approved main/release commit

according to Git workflow.

199. Feature Branch Deployment

Feature branches may deploy preview environments if later useful.

Not required at launch.

200. CI Caching

Cache:

pnpm store
build artifacts
Docker layers

safely.

Cache must not leak secrets between trust contexts.

201. CI Secrets

Production deployment secrets restricted to protected environment/job.

202. Pull Request Security

Untrusted PR code should not receive production secrets.

203. CI Database

Integration tests use dedicated test DB.

204. CI Redis

Use isolated test Redis.

205. CI Providers

Mock/sandbox only.

206. CI Artifacts

Store:

test reports
coverage
E2E screenshots/videos
build logs
load/security reports

with appropriate retention.

207. Release Artifact

Promote the same tested image artifact from staging to production where practical.

Avoid rebuilding different code for production.

208. Image Digest

Record immutable digest.

209. Deployment Manifest

Record:

release version
git SHA
image digest
config revision
migration version
deployment time

210. Production Promotion

Prefer controlled promotion after:

staging green
migrations verified
critical tests passed
manual review where required

211. No Auto-Prod on Every Commit

Early-stage production may use manual promotion to reduce risk.

212. CI/CD Failure

A failed production deployment should stop before unsafe partial rollout where possible.

213. Database Migration Deployment

Use:

expand
migrate/backfill
switch
contract

214. Pre-Deploy Migration Validation

Before production:

migration syntax
migration ordering
fresh DB migration
upgrade-from-current migration
backfill
constraint validation
performance risk
rollback/forward-fix plan

215. Risky Migration Backup

Take/confirm backup/PITR before material risky migration.

216. Migration Compatibility

New schema must remain compatible with:

old app
+
new app

during rollout window where rollback is required.

217. Expand Phase

Examples:

add nullable column
add new table
add new index concurrently where supported
add new optional field

218. Backfill Phase

Populate new representation safely.

219. Switch Phase

Deploy code using new representation after validation.

220. Contract Phase

Only later remove old schema.

221. Destructive Migration

Avoid in same release as application switch.

222. Migration Locking

Assess whether DDL can lock large tables.

Use safer online/concurrent techniques where supported.

223. Migration Runtime

Do not start multiple migration runners against same schema without coordination.

224. Migration Failure

Stop deployment.

Investigate/forward-fix rather than blindly rerun unsafe migration.

225. Rollback Principle

Application rollback depends on schema compatibility.

226. Code Rollback

Use previous immutable image.

227. Schema Rollback

Do not casually run destructive down migrations on production data.

Prefer forward-compatible corrections.

228. Rollback Matrix

Before release know:

Can frontend roll back independently?
Can API roll back?
Can Worker roll back?
Can Engine roll back?
Is DB schema backward compatible?
Are provider contract changes backward compatible?

229. Engine Rollback

Requires careful state handoff/reconciliation, not generic rolling replacement.

230. Provider Rollback

If provider adapter changed, verify old adapter remains compatible with current provider config/state.

231. Feature Rollback

Feature flags may disable non-financial rollout safely.

Do not use flags to rewrite locked financial rules.

232. Release Verification

After deployment verify:

version
health
DB connectivity
Redis
provider connectivity
queue processing
auth
realtime
Engine readiness
critical API
Admin login
Support login

233. Production Smoke Tests

Use synthetic/non-destructive checks.

Do not create accidental real payout.

234. Synthetic Production Test Account

May be useful for safe limited checks if formally marked and excluded from real financial/prize systems.

235. Health Endpoints

Each server service should expose:

/live
/ready

or equivalent.

236. Liveness

Answers:

process should remain running?

237. Readiness

Answers:

should receive new traffic/commands?

238. Web Readiness

Static frontend readiness = asset/server available.

239. API Readiness

Requires critical dependencies according to API needs.

240. Worker Readiness

Requires Redis/queue and required dependencies for enabled capabilities.

241. Engine Readiness

Stricter:

ownership
durable state
market data
risk
orders/positions
provider reconciliation

242. Health Privacy

Public health endpoint should not reveal:

DB hostname
Redis hostname
provider secrets
internal topology

243. Protected Diagnostics

Admin/operations can see richer health details.

244. Deployment Observability

Every deployment emits safe metadata.

245. Deployment Metadata

service
version
git commit
build time
image digest
environment
config revision
deployment ID

246. Logs

Use structured logs in production.

247. Metrics

At minimum:

request rate/errors/latency
CPU/memory
event-loop lag
DB pool
Redis
queue depth
Engine tick/command latency
provider health
realtime connections

248. Traces

Distributed tracing can connect:

HTTP request
→ API use case
→ DB
→ Worker/provider

where selected observability tooling supports it.

249. Alerts

Alert routes must be configured before production.

250. Critical Alerts

Examples:

Engine not ready
provider outage
possible duplicate payout
database unavailable
disk near full
PITR broken
Redis unavailable
critical queue backlog
KYC storage permission failure
TLS expiry

251. Deployment Alert

Notify if production deployment fails or unhealthy rollback is required.

252. SLOs

Do not publish production SLOs until measured/owned.

Set internal operational targets before launch.

253. Autoscaling

Web/API/Worker may autoscale later.

254. Web Autoscaling

Usually based on:

request concurrency
CPU
memory

depending platform.

255. API Autoscaling

Consider:

request concurrency
CPU
event-loop lag
latency
DB pool pressure

256. Worker Autoscaling

Consider:

queue depth
job age
job duration
provider rate limits

257. Autoscaling DB Guard

Adding API/Worker replicas increases DB/Redis connections.

Autoscaler must respect connection budget.

258. Engine Autoscaling

Not generic.

Requires sharding/fencing.

259. Realtime Autoscaling

When Socket.IO gateway scales:

Redis adapter
authorized joins
connection draining
reconnect behavior

must be tested.

260. Resource Limits

Set CPU/memory limits even without Kubernetes where platform supports.

261. Why Limits Matter

Protect against:

runaway memory
noisy process
unexpected cost
host exhaustion

262. CPU Limits

Do not starve Engine.

263. Memory Limits

Allow normal Node heap + native overhead.

Monitor OOM.

264. Node Heap

Tune only after profiling.

Do not copy random --max-old-space-size values.

265. Event Loop Lag

Monitor API/Worker/Engine.

266. Engine GC

Track GC pauses/heap growth.

267. DB Pool

Pool size is a shared infrastructure limit.

268. File Descriptors

Realtime sockets may require higher FD limits on VM/container hosts.

Measure/configure.

269. Ephemeral Ports

High outbound provider connections may require OS/network tuning later.

Not a launch assumption.

270. Security Edge

Required controls:

TLS
rate limiting
CORS
security headers
admin protection
DDoS protections available from platform

Optional:

WAF
CDN
IP allowlist

271. WAF

Optional early.

Consider when:

public attack volume
compliance
bot abuse
DDoS

justify cost/complexity.

272. CDN

Useful for:

landing/static assets

Do not cache authenticated private API responses incorrectly.

273. DDoS

Use cloud-provider edge protections where available.

274. Rate Limiting

Application security rate limits remain active even if WAF/CDN exists.

275. CORS

Explicit origins.

No credentialed wildcard.

276. Security Headers

Recommended:

Content-Security-Policy
X-Content-Type-Options
Referrer-Policy
Permissions-Policy where appropriate
HSTS after verified
frame-ancestors policy

Exact CSP must be tested with charts/providers.

277. CSP and TradingView

If external chart resources are used, CSP must explicitly allow required origins without broad wildcard.

278. Admin Access

Admin app may be internet-accessible via HTTPS.

Required:

mandatory 2FA
strict rate limits
session limits
security logs
critical re-auth

279. Admin IP Allowlist

Optional future hardening.

Not required by current product rule.

280. Admin Separate Origin

Keep Admin cookies/auth isolated.

281. Support Access

Support app internet-accessible only if operationally required.

Uses separate Support auth domain.

282. Bastion/VPN

Not required at launch for web Admin access.

Could be added later for infrastructure/operator access.

283. Cloud Console Access

Use least-privilege IAM and MFA for operators.

284. Root/Owner Account

Protect cloud owner/root-level identity strongly.

Use only for account administration/emergency.

285. Service Accounts

Each runtime unit should use least-privilege cloud service identity where supported.

286. API Service Identity

Access only required:

DB
Redis
Storage
Secrets

as needed.

287. Worker Service Identity

May additionally access:

EmailProvider
PayoutProvider
Object Storage

for enabled jobs.

288. Engine Service Identity

Needs:

DB
market-data/provider
internal coordination

not KYC bucket browsing.

289. Frontend Service Identity

Should not need DB/provider secrets.

290. Object Storage IAM

KYC access restricted to authorized API/Admin KYC flow.

291. Provider Network Egress

If provider supports fixed allowlist IP, stable egress/NAT may be required.

Exact network design depends on provider.

292. Egress Restriction

Consider restricting high-value services to required provider destinations.

Not mandatory until infrastructure/provider supports it.

293. Platform Modes

Platform mode stored durably.

294. Platform Mode Is Not Env Flag

Do not use:

NEXT_PUBLIC_TRADING_DISABLED=true

as authoritative trading halt.

295. Mode Propagation

Canonical:

Admin/System state
→ PostgreSQL durable mode
→ outbox/event
→ API/Engine update
→ frontend display

296. Mode Types

Exact modes belong to System/Incident docs.

Possible concepts:

NORMAL
TRADING_DISABLED
READ_ONLY
MAINTENANCE
EMERGENCY

Do not add without owning spec.

297. Engine Mode Acknowledgement

For trading-affecting mode:

Engine must acknowledge/apply

before UI claims system safely locked.

298. Emergency Close

Emergency close request must survive browser/caller disconnect.

299. Emergency Close State Machine

Canonical:

REQUESTED
→ EXECUTING
→ COMPLETED
or
FAILED

300. Emergency Close Operation

Persists:

operation ID
scope
requestedBy
reason
requestedAt
state
progress
error/evidence
completedAt

301. Emergency Close Idempotency

Repeated button/API retry reuses logical operation.

302. Emergency Close Scope

Could target:

account
group
platform

only as supported by Admin/System spec.

303. Emergency Close Engine Execution

Engine receives durable operation and serializes account close commands.

304. Emergency Close Disconnect

Caller disconnect does not cancel operation.

305. Emergency Close Crash

Worker/Engine restart resumes/reconciles durable operation.

306. Emergency Close Audit

Critical Admin action:

reason
confirmation
fresh re-auth
audit

according to RBAC/Auth.

307. Maintenance Deployments

For changes incompatible with live trading:

announce maintenance
lock trading
settle/reconcile as required
deploy
verify Engine
unlock

Exact user communication follows Notification/Incident docs.

308. Zero-Downtime Goal

Stateless frontend/API deployments should aim for minimal/no downtime.

Engine has separate safety requirements.

309. No False Zero-Downtime Claim

Do not claim zero downtime until deployment and Engine handoff are tested.

310. Production Capacity Baseline

Current engineering target:

~1,000 concurrent/logged-in users
~10,000–25,000 open trades

Must be validated with load testing before production claims.

311. Capacity Testing

Test:

API requests
WebSocket connections
quote fanout
hot symbol
order bursts
Engine open positions
Risk updates
Worker queues
DB pool
Redis
Admin/Support use

312. Capacity Headroom

Launch with headroom above measured expected normal load.

Exact percentage TBD.

313. Cost Monitoring

Track per environment:

compute
database
Redis
storage
egress
logging
provider
backups

314. Cost Alerts

Set budget/cost alerts before production.

315. Credits

GCP credits should inform service selection but not compromise:

backup
security
private DB
data durability

316. Cost Optimization Order

Prefer:

right-size
reduce idle staging resources
storage lifecycle
logging retention
provider subscription optimization

before compromising correctness.

317. Staging Cost

Staging may run smaller than production but should preserve topology/integration behavior.

318. Scale-to-Zero

Potentially useful for noncritical staging/stateless services.

Do not apply to:

Engine
Redis/PostgreSQL required for active system
an optional MT5 host when enabled

without understanding consequences.

319. PostgreSQL Scaling

Scale in order:

query/index optimization
pool tuning
vertical resources
read models
read replica if proven
partitioning where needed

not premature sharding.

320. Redis Scaling

Measure:

memory
ops/sec
network
queue pressure
socket fanout

before cluster complexity.

321. Object Storage Cost

Use lifecycle rules consistent with retention requirements.

322. Logs Cost

High-volume tick logs can be extremely expensive.

Do not INFO-log every market tick.

323. Observability Sampling

Trace sampling may be tuned.

Never sample away all evidence for critical financial/security operations.

324. Time Synchronization

Hosts should use reliable system time synchronization.

325. Broker Time

Broker day logic is application/provider-level.

Do not change OS timezone to simulate broker midnight.

326. NTP Failure

Large clock skew should alert because it can affect:

JWT
provider signatures
timestamps
reconciliation
scheduled jobs

327. Deployment Regions

Initial region should consider:

target users
selected provider and, if enabled, optional MT5 location
database latency
GCP availability
cost
data residency/legal requirements

Exact region:

TBD

328. Region Co-Location

Prefer API/Engine/DB/Redis in low-latency network proximity.

329. Optional MT5 Region

If an MT5 adapter is enabled, its trading host should have low-latency reliable connectivity to
broker/provider and Engine.

Exact location depends on broker/server.

330. Multi-Region

Not required at launch.

331. Future Multi-Region

Requires major ADR for:

database
Engine ownership
provider connectivity
sessions
realtime
object storage
failover

332. Logging Region/Residency

Sensitive KYC/security logs may have data-residency constraints.

Legal review before production.

333. Data Residency

Exact legal/data-residency requirements:

TBD through legal/compliance

Do not choose region solely on price.

334. Backup Retention

Exact retention:

TBD before production

335. Log Retention

Different categories:

application logs
security logs
audit
provider logs
market diagnostics

may need different retention.

336. Audit Retention

Must satisfy compliance/legal policy.

Not tied to normal app-log rotation.

337. Container Log Rotation

If self-hosted VM/container:

rotate/bound logs

to prevent disk exhaustion.

338. Persistent Disks

For self-managed DB/Redis and any enabled optional MT5 host:

persistent disks
snapshots
monitoring

as appropriate.

339. Stateless Container Rule

Web/API/Worker containers should not rely on local filesystem persistence for business truth.

340. Worker Temp Files

Exports/certificates should upload to object storage before job success.

341. Crash-Safe Artifact Generation

If Worker crashes during artifact generation:

retry idempotently
clean temp file
avoid duplicate durable record

342. Certificate Storage

Certificate metadata in DB; file in object storage where applicable.

343. Export Storage

Exports private, expiry/retention controlled.

344. KYC Storage

Highest sensitivity.

Use separate permissions and lifecycle.

345. Support Attachments

Private, malware-validation path according to Support/KYC security policies.

346. Deployment Access Control

Only authorized maintainers can deploy production.

347. Separation of Duties

At early stage one owner may hold multiple responsibilities.

Still record:

who deployed
what SHA
what config revision

348. Deployment Approval

Critical production changes should require explicit approval/manual promotion.

349. Audit Cloud Changes

Use cloud/GitHub audit logs.

350. Emergency Deployment

Security/critical incident may use expedited path.

Still preserve:

commit
artifact
operator
reason
verification

351. Production Checklist — Legal/Product

Before launch:

legal country list approved
18+ production policy confirmed
KYC legal requirements reviewed
payment/payout provider terms approved
privacy/retention policy approved

352. Production Checklist — Security

Admin mandatory 2FA
separate auth surfaces
critical re-auth
rate limits
CORS
security headers
TLS
secret manager
secret rotation plan
provider webhook validation
private KYC storage

353. Production Checklist — Data

PostgreSQL private
automated backups
PITR
restore test
migration tested
reconciliation tested
ledger balance checks

354. Production Checklist — Redis/Queues

Redis private
auth/TLS as supported
BullMQ stalled-job handling
critical queue monitoring
recovery/reconciliation path

355. Production Checklist — Trading

Mock Engine/Risk suite green
real provider staging tests
market-data outage tests
Engine restart/recovery
single ownership verified
risk breach recovery
scaling recovery
feed reconciliation

356. Conditional Production Checklist — Optional MT5

If enabled:

dedicated host
process supervision
credentials
network restriction
bridge auth
provider reconciliation
rebuild/recovery procedure
update policy

357. Production Checklist — Payments/Payouts

provider production credentials
webhook signature verification
idempotency
UNKNOWN provider outcome recovery
manual payout review
no blind resend
refund reconciliation
network config

357A. Plisio Payment Dependency

Plisio is the selected external dependency for incoming challenge payments. It is not the payout,
prize, affiliate, or refund provider.

Before production launch, ensure:
- Plisio merchant/shop and high-risk business approval is explicitly confirmed by the owner;
- `PAYMENT_PROVIDER=plisio` and all Plisio URLs use HTTPS;
- the API key is injected server-side from the secret manager and restricted to stable API egress IPs;
- Status URL is `/api/v1/webhooks/payments/plisio?json=true` and is publicly reachable;
- success/failure URLs point to the Trader payment-status surface and have no settlement authority;
- underpayment is disabled, shop-paid commission is confirmed, expiry matches runtime config, and only approved currencies are enabled;
- HMAC-SHA1 JSON callback verification, replay protection, invoice-family switching, `CREATE_UNKNOWN` recovery, and reconciliation are tested;
- callback, create, reconciliation backlog, settlement, and dependency-health alerts are enabled;
- historical `BTCPAY_SERVER` rows remain read-only and no BTCPay runtime adapter/config/webhook remains.

The complete setup and recovery contract is `PLISIO-INTEGRATION.md`.

358. Production Checklist — KYC

private bucket
signed access
encryption
Admin permission
Support restriction
retention policy
document access audit

359. Production Checklist — Observability

logs
metrics
alerts
provider health
Engine health
DB health
Redis health
queue health
TLS expiry
deployment metadata

360. Production Checklist — Runbooks

At minimum:

database outage
Redis outage
Engine crash
market-data outage
provider payout uncertainty
MT5 outage if the optional adapter is enabled
KYC storage incident
security incident
deployment rollback
restore
emergency close

361. Production Checklist — Load

Run:

API
WebSocket
quote fanout
hot symbol
Engine position load
DB pool
Redis queue
Admin/Support

tests.

362. Production Checklist — Recovery

Prove:

API restart
Worker restart
Engine restart
Redis restart
DB restore
provider reconciliation

363. Production Go/No-Go

Production release is blocked if any critical item lacks:

owner
tested implementation
runbook
recovery path

364. Deployment Acceptance Criteria — Isolation

Complete when:

V2 does not reuse V1 DB volume;

V2 uses isolated Redis/network/ports;

staging/test do not access production state;

production providers are isolated from test.

365. Acceptance — Runtime Units

Complete when:

web/admin/support/api/engine/worker are separately deployable;

Engine can restart independently;

Worker can scale independently;

frontends can deploy independently.

366. Acceptance — GCP

Complete when:

GCP is the initial cloud target;

exact service products are selected through deployment ADR/cost review;

architecture is not coupled to one proprietary compute primitive unnecessarily;

no Kubernetes is required.

367. Acceptance — Networking

Complete when:

only intended public endpoints are internet-accessible;

DB/Redis/Engine and any enabled optional MT5 host are private;

TLS is mandatory;

CORS/origin policy is explicit;

WebSocket path works through edge.

368. Acceptance — PostgreSQL

Complete when:

private network;

backups;

PITR;

monitoring;

connection budget;

migration strategy;

restore drill.

369. Acceptance — Redis

Complete when:

private access;

queue/fanout configured;

Redis loss does not destroy durable truth;

queue reconciliation documented;

memory/latency monitored.

370. Acceptance — Storage

Complete when:

private buckets;

environment isolation;

signed/authorized access;

KYC least privilege;

retention/lifecycle policy;

orphan cleanup.

371. Acceptance — Secrets

Complete when:

managed secret store;

runtime injection;

no image/Git secrets;

least-privilege service access;

rotation plan;

CI masking.

372. Acceptance — CI/CD

Complete when:

lint/typecheck/tests/build before deploy;

immutable image artifacts;

staging deploy first;

production promotion controlled;

deployment metadata recorded;

production smoke test runs.

373. Acceptance — Migration/Rollback

Complete when:

expand/contract;

risky migration backup/PITR check;

backward compatibility during rollout;

older image compatibility known;

destructive rollback not assumed.

374. Acceptance — Engine

Complete when:

one authoritative Engine;

stable resources;

readiness/reconciliation;

safe restart;

no dual active ownership;

future HA requires fencing/ADR.

375. Conditional Acceptance — Optional MT5

Applies only if MT5/DWX is later selected as an alternate provider. Complete when:

separate host;

not inside API/web;

restricted network;

process supervision;

secrets handled;

recovery/rebuild documented.

376. Acceptance — Observability

Complete when:

version/SHA/build/config revision visible;

health/metrics/logs active;

alert routes tested;

deployment failures visible;

critical infrastructure incidents alert.

377. Acceptance — Backup/Recovery

Complete when:

automated backups;

PITR;

RPO/RTO defined;

restore drill passes;

restored DB reconciles provider state before risky operations resume.

378. Acceptance — Security Edge

Complete when:

HTTPS;

secure headers;

rate limits;

Admin 2FA;

security logs;

DDoS/cloud edge protections available;

optional WAF/IP allowlist deferred unless needed.

379. Acceptance — Platform Modes

Complete when:

mode stored durably;

Engine/API consume authoritative mode;

frontend flag is presentation only;

emergency close survives caller disconnect.

380. Acceptance — Capacity

Complete when:

target concurrency/open positions load-tested;

resource headroom established;

DB pool verified;

Engine GC/event-loop measured;

realtime fanout measured.

381. Explicit Non-Goals at Launch

Do not introduce without evidence/ADR:

Kubernetes
GKE requirement
Kafka
Elasticsearch
active-active multi-region
multiple active Engines for same account
automatic Engine autoscaling
premature DB sharding
premature read replicas
service mesh
complex GitOps platform
self-built secrets manager

382. Explicit TBDs

Must be finalized before production where relevant:

exact GCP compute products
production region
exact managed PostgreSQL product/size
exact Redis deployment choice/size
RPO
RTO
backup retention
restore drill cadence
DB pool sizes
CPU/memory sizing
autoscaling thresholds
WAF/CDN choice
DNS/domain
final MT5 OS/VM provider, only if the optional adapter is enabled
MT5 bridge protocol, only if the optional adapter is enabled
provider egress/IP allowlist requirements
data-residency constraints
log-retention periods
maintenance deployment policy
Engine live-handoff strategy before fencing exists

383. Cost/Free-Credit Principle

Because initial deployment may use GCP credits, choose services using:

monthly cost
credit eligibility
operational simplicity
reliability

at deployment time.

Do not sacrifice:

backups
private DB/Redis
secret security
financial reconciliation

to save a small amount of infrastructure cost.

384. AI / Codex Rule — No Kubernetes

Do not generate Kubernetes manifests as the default deployment implementation.

385. AI / Codex Rule — No GCP Product Guessing

If GCP product has not been selected:

keep deployment interface/topology generic

Do not silently choose a product and couple the architecture to it.

386. AI / Codex Rule — V2 Isolation

Never mount/reuse:

V1 DB
V1 Redis
V1 storage
V1 Compose project

without explicit migration task.

387. AI / Codex Rule — Engine Ownership

Never scale Engine by simply adding replicas.

388. AI / Codex Rule — No Secret Baking

Never write secret into:

Dockerfile
image layer
frontend env
GitHub artifact
Git

389. AI / Codex Rule — Migration Safety

Never combine destructive schema removal with first deployment using replacement schema unless explicitly proven safe.

390. AI / Codex Rule — No Blind Rollback

Check schema/provider compatibility before rolling back image.

391. AI / Codex Rule — External Provider Uncertainty

After restore/deployment/provider timeout:

reconcile

before retrying real money movement.

392. AI / Codex Rule — Redis Is Not Truth

Do not design recovery that assumes Redis contains the only copy of:

payout
payment
execution
ledger
Challenge

393. AI / Codex Rule — No Public Internal Services

Do not expose:

PostgreSQL
Redis
Engine control port
MT5 bridge

to the public internet as a shortcut.

394. AI / Codex Rule — Environment Separation

Never use production secrets/providers during automated tests.

395. AI / Codex Rule — Production Mock Guard

Do not fall back to mock provider when a real production provider fails.

Fail/degrade safely.

396. AI / Codex Rule — Restore Before Resume

After DB restore:

provider reconciliation
ledger checks
Engine reconstruction

before enabling risky operations.

397. Final Deployment Principle

The initial PropFirm V2 production shape should remain understandable:

Internet
→ HTTPS Edge / Load Balancer
→ Web / Admin / Support / API

API
→ PostgreSQL
→ Redis
→ Object Storage

Worker
→ PostgreSQL
→ Redis
→ Providers

Engine
→ PostgreSQL
→ Redis/coordination where required
→ MarketDataProvider
→ Trading provider/MT5 bridge when enabled

Optional MT5/DWX adapter, when enabled
→ Separate private trading host

Scaling path:

measure
→ optimize
→ scale stateless API/Worker
→ specialize queues
→ add Engine ownership/fencing
→ shard Engine only when needed

Never:

add Kubernetes because "production uses Kubernetes"

Never:

run two active Engines on the same accounts

Never:

restore database
→ immediately resend unknown payouts

Never:

deploy secret inside image

PropFirm V2 deployment must remain:

isolated
cost-aware
secure
recoverable
observable
migration-safe
provider-safe
Engine-ownership-safe

Before production, every critical infrastructure component must have:

health check
alert
backup/recovery path
owner
runbook
tested failure behavior

## Day 29 initial Engine deployment lock

Deploy exactly one active Engine replica. Its PostgreSQL advisory lock makes an accidentally started
second replica remain not-ready, but it does not provide automatic promotion, sharding or stale-owner
fencing. Graceful termination first marks the Engine draining, stops accepting new HTTP traffic,
releases the ownership lock, discards hot state and then closes the database pool. A later topology
change requires an ADR and persistence-boundary fencing before more than one active Engine is
authorized.
