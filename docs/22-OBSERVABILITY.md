22 — Observability

Current product/risk authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). New sales have one evaluation; retained multi-phase and scalping-hold examples describe historical contracts only.

Project: PropFirm V2
Status: Canonical production observability, telemetry, health, alerting and operational diagnostics specification
Structured Logging: Pino
Metrics: Prometheus-compatible/OpenTelemetry-compatible instrumentation where selected
Tracing: Optional initially; OpenTelemetry-compatible when introduced
Primary Goal: Trace a user/system action through API → Engine/provider/worker → PostgreSQL/audit/outbox → final durable outcome
Primary Principle: Observability explains system behavior; it is not durable business truth
Related Docs: 07-AUTH-SECURITY.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 12-PAYMENTS-PAYOUTS.md, 15-SUPPORT-WORKSPACE.md, 21-ERROR-HANDLING.md, 23-DEPLOYMENT-INFRA.md, 25-REALTIME-EVENTS.md, 26-DATA-INTEGRITY.md, 28-MARKET-DATA.md, 33-INCIDENT-RUNBOOKS.md

1. Purpose

Observability must make it possible to answer:

What happened?
When did it happen?
Which service handled it?
Which user/account/operation was affected?
Which provider/worker/Engine path was involved?
What was the latency?
Did a durable state transition commit?
Did a downstream side effect complete?
Did a retry occur?
Was the result idempotent?
Was a provider outcome unknown?
Was the system healthy at that moment?
Which deployment/config version was running?
What evidence exists for incident/support investigation?

2. Observability Pillars

PropFirm V2 uses four complementary pillars:

Logs
Metrics
Traces
Durable Audit / Domain Evidence

Audit is deliberately separate from operational telemetry.

3. Operational Truth vs Business Truth

Observability systems may be:

delayed
sampled
temporarily unavailable
retained for shorter periods
aggregated

Therefore:

logs/metrics/traces
!=
authoritative financial/business state

Authoritative state remains in:

PostgreSQL
Trading Engine hot state where currently authoritative
provider evidence
immutable ledger/audit/executions

4. Core Correlation Goal

A support/incident engineer should be able to follow:

Trader clicks Close Position
→ API/realtime gateway receives command
→ Engine command accepted
→ execution recorded
→ position updated
→ realized P&L settled
→ ledger/balance updated
→ risk recalculated
→ realtime event emitted
→ audit/domain event where applicable

using stable correlation fields.

5. Correlation IDs

Generate an edge request ID when absent.

Propagate, where relevant:

requestId
correlationId
clientCommandId
jobId
providerEventId
providerOperationId
outboxEventId
financialTransactionId
executionId
incidentId

6. requestId

Represents one inbound request/connection action.

Examples:

HTTP request
webhook request
Socket.IO command
Admin action request

7. correlationId

Represents the wider logical operation across service/process boundaries.

Example:

Payout approval
→ provider-send job
→ provider response
→ ledger settlement
→ notification

may share one correlation ID.

8. clientCommandId

Trading client logical command identity.

Use it for:

duplicate retry investigation
Engine outcome reconciliation
trade dispute timeline

9. jobId

BullMQ/background job identity.

Do not confuse with business-operation identity.

One business operation may have multiple job attempts.

10. providerEventId

Provider-supplied webhook/event identity where available.

11. providerOperationId

Local durable identity for outbound provider call.

Essential when provider outcome becomes uncertain.

12. outboxEventId

Durable outbox message identity.

Useful for:

publish attempt
consumer processing
dedupe
stuck event investigation

13. ID Generation

Use stable opaque IDs.

Do not embed:

email
wallet
KYC number
password

inside correlation IDs.

14. Incoming Request ID

If a trusted edge passes a request ID:

validate format/length

before accepting.

Otherwise generate server-side.

15. Untrusted Client Correlation

Do not allow a malicious client to inject arbitrary enormous/unsafe correlation strings into logs.

Bound and normalize.

16. Correlation Propagation

Propagate via:

HTTP headers
typed internal command envelope
BullMQ job metadata
provider operation record
outbox payload metadata
Socket command/event envelope
audit reference

where appropriate.

17. Recommended Header

Potential:

X-Request-ID

for external request ID.

Exact API header naming should match 06-API-CONTRACTS.md.

18. Internal Correlation Header

Potential:

X-Correlation-ID

for trusted service calls.

Do not expose internal topology unnecessarily.

19. Pino

Use:

Pino

for structured application logs.

20. Central Logger Package

Recommended shared logger wrapper:

packages/shared/logging

or equivalent.

It should standardize:

Pino config
redaction
base fields
serializers
error normalization
request context
log levels

21. Service Names

Canonical service names:

web
admin
support
api
engine
worker

Additional infrastructure exporters may use distinct names.

22. Log Format

Production:

structured JSON

Local:

pretty human-readable transport

may be used without changing log semantics.

23. Common Log Fields

Recommended:

timestamp
service
environment
version
gitCommit
level
message
requestId
correlationId
userId
accountId
operation
durationMs
errorCode

Only include identifiers when needed/permitted.

24. Extended Operational Fields

Where useful:

clientCommandId
jobId
jobAttempt
provider
providerEventId
providerOperationId
outboxEventId
executionId
positionId
orderId
payoutId
paymentId
challengeId
fundedAccountId
supportTicketId
competitionId
incidentId
configRevision
engineInstanceId

25. No Mandatory High-Cardinality Fields

Not every log needs:

userId
accountId
positionId

Include only when relevant.

26. Message Style

Use stable action-oriented messages.

Good:

payout_provider_send_started
engine_command_rejected
market_feed_state_changed
payment_confirmed

Avoid prose-only logs that are hard to search.

27. Log Event Name

Recommended field:

event

Example:

{
  "event": "payout.provider_send_unknown",
  "message": "Payout provider outcome could not be confirmed."
}

28. Log Levels

Recommended semantics:

fatal
error
warn
info
debug
trace

29. fatal

Use for process-level unrecoverable condition:

invalid critical config
cannot initialize durable dependency where service cannot run
integrity condition requiring shutdown

30. error

Use when operation failed unexpectedly and requires investigation/retry.

31. warn

Use for abnormal but handled state:

provider degraded
idempotent duplicate webhook
slow query threshold crossed
stale feed
retry scheduled

32. info

Use for material lifecycle/operational events.

Do not INFO-log every market tick.

33. debug

Detailed diagnostics for development/targeted production debugging.

34. trace

Very high-volume detail.

Normally disabled in production.

35. Error Serialization

Log structured:

error.name
error.message
error.code
error.category
error.stack
cause chain where safe

36. Error Stack

Stack may exist in protected logs.

Never return stack to client.

37. Error Code

Use stable domain/infrastructure error code where available.

38. Exception Boundary

Unhandled exceptions should include:

service
request/correlation
operation
safe context

and trigger appropriate alert/error-rate metric.

39. Promise Rejection

Unhandled promise rejection is process health concern.

Log as fatal/error and follow Node runtime policy.

40. Redaction

Central Pino redaction must protect:

password
passwordHash
access token
refresh token
cookie
Authorization
2FA secret
TOTP secret
recovery code
provider secret
API key
private key
JWT private key
encryption key
KYC document
full sensitive PII
wallet private/signing key

41. Header Redaction

Redact:

authorization
cookie
set-cookie
x-api-key
provider signature secrets where present

42. Body Redaction

Sensitive request fields:

password
token
otp
totp
recoveryCode
document payload

must not be logged.

43. Query String Redaction

Avoid placing secrets in URL/query at all.

If third-party callback includes sensitive values:

strip/redact before logging

44. KYC Redaction

Never log:

government ID number
full DOB unless strictly needed
document image/base64
selfie
proof-of-address image
full home address

45. Payout Destination Logging

Avoid full wallet address in broad logs.

Prefer:

walletFingerprint
maskedWallet
payoutId

46. IP Address Logging

Security events may record IP where permitted.

Operational logs should minimize unnecessary IP duplication.

47. Device Data

Device fingerprint/security metadata should live in controlled security context, not be sprayed across all logs.

48. Redaction Test

Automated tests inject known sentinel secrets and assert they never appear in produced logs.

49. Frontend Logging

Frontend logs must not send:

JWT/cookies
KYC documents
wallet details
PII-rich form data

to telemetry vendor.

50. Browser Error Telemetry

If selected, capture:

route
component
release
browser
error category
correlation/request ID if safe

without sensitive state.

51. Metrics Principles

Metrics should be:

cheap
low-cardinality
actionable
stable
owned

52. Metric Naming

Recommended Prometheus style:

propfirm_<domain>_<metric>_<unit?>

Example:

propfirm_api_request_duration_seconds

Exact prefix can evolve.

53. Metric Types

Use:

Counter
Gauge
Histogram
Summary only where justified

54. Histograms

Prefer histograms for:

latency
duration
size

so p50/p95/p99 can be derived centrally.

55. Cardinality Rule

Never label metrics with unbounded identifiers:

userId
accountId
orderId
positionId
wallet
email
requestId
correlationId

56. Safe Labels

Examples:

service
environment
route template
method
status class
error code category
provider
queue
symbol when enabled symbol set is bounded
ruleId when rule catalog is bounded
state
result

57. Route Labels

Use:

/api/v1/payouts/:id

not raw:

/api/v1/payouts/8f...

58. User Counts

Use aggregate gauges.

Do not create one time series per user.

59. API Request Metrics

Track:

request rate
request duration
response status
error rate
in-flight requests
request size where useful
response size where useful

60. API Latency

Expose histograms enabling:

p50
p95
p99

by route/method where cardinality is controlled.

61. API Error Rate

Differentiate:

4xx expected/client
5xx server
429 rate limit
domain conflict
provider/infrastructure

62. Auth Metrics

Track:

login attempts
login success
login failure
2FA failure
refresh success/failure
session revocations
refresh reuse detections
password reset requests

with privacy-safe labels.

63. Rate-Limit Metrics

Track:

hits
blocked requests
bucket/policy name
surface

Do not label by IP.

64. API DB Metrics

Track request-level/database-client:

query duration
pool active
pool idle
pool wait
pool saturation
query errors

65. Slow Query

Define operational threshold per environment/load test.

Exact value TBD.

Capture normalized query name/fingerprint, not sensitive parameter values.

66. API Dependency Metrics

Track outbound:

Engine command
provider API
storage
email

latency/failure separately.

67. Engine Metrics

Canonical:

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

68. Engine Instance Identity

Metrics/logs include:

engineInstanceId

where low-cardinality.

69. Engine Ownership Metrics

Track:

accountsOwned
ownership conflicts
fencing failures when future sharding exists
promotion/failover count

70. Engine Readiness Gauge

Recommended:

0 / 1

plus readiness-reason metrics/logs.

71. Engine Command Metrics

Track:

received
accepted
rejected
unknown
duplicate/replayed
latency
queue/serialization wait

72. Engine Command Rejection Labels

Bounded reason categories:

ACCOUNT_LOCKED
INSUFFICIENT_MARGIN
MARKET_CLOSED
STALE_FEED
POSITION_LIMIT
INVALID_ORDER
RISK_STATE

73. Order Metrics

Track:

orders created
orders rejected
pending triggered
pending cancelled

74. Position Metrics

Track:

open positions
positions opened/sec
positions closed/sec
partial closes/sec
close-all operations

75. Execution Metrics

Track:

executions/sec
execution latency
execution rejection
slippage distributions
commission/swap settlement counts where useful

Do not expose customer trade data publicly.

76. Tick Metrics

Track:

received
accepted
rejected
duplicate
out-of-order
unknown symbol

77. Tick Processing Latency

Measure:

received by adapter
→ normalized
→ Engine processed

with minimal hot-path overhead.

78. Tick Log Rule

Do not log every healthy tick.

Use metrics and targeted sampled diagnostics.

79. Feed Metrics

Per provider and bounded enabled-symbol aggregate:

connected
feed state
last valid tick age
provider latency
sequence gaps
out-of-order count
invalid ticks
reconnect count
stale symbols
spec refresh failure
subscription failure

80. Feed State Gauge

States:

CONNECTING
HEALTHY
DEGRADED
STALE
DISCONNECTED

can be represented by labeled gauge.

81. Symbol Cardinality

If enabled symbol universe grows significantly, avoid per-symbol metrics explosion.

Use:

enabled symbols only
top/hot symbols
aggregates by category/provider

82. Feed Lag

Differentiate:

provider timestamp lag
receipt age
processing lag

where provider timestamps are trustworthy.

83. Feed Reconnect Metrics

Track:

attempts
success
failure
time to READY

84. Market Spec Metrics

Track:

spec refresh success/failure
critical spec drift
symbol trade-ready state

85. Realtime Metrics

Track:

connections
reconnects
room joins
room join denials
room counts
symbol subscriptions
outbound messages/sec
bytes/sec
coalesced updates
dropped ephemeral updates
slow clients
disconnects
auth failures
sequence-gap recoveries

86. Realtime Quote Metrics

Track:

quote source rate
UI broadcast rate
coalescing ratio
fanout latency

87. Realtime Backpressure

Track:

outbound queue depth
slow-client count
slow-client disconnect count
ephemeral drop count

88. Reconnect Storm

Alert/graph:

connections/sec
reconnects/sec
snapshot recoveries/sec

89. Worker Metrics

Track:

queue depth
waiting
active
completed
failed
retried
stalled
oldest job age
job duration
job wait duration
dead-letter count

90. Queue Families

At minimum:

critical-finance
notifications
email
certificates
reconciliation
analytics
maintenance

if deployed as separate queues.

91. Queue Priority Visibility

Dashboard should make visible whether:

critical-finance

is being starved by lower-priority work.

92. Outbox Metrics

Track:

unpublished count
oldest unpublished age
publish rate
publish failures
retry count
consumer dedupe

93. Outbox Critical Alert

Old outbox backlog for financial/lifecycle events may be SEV2/SEV1 depending impact.

94. Job Retry Metric

Differentiate:

transient retry
provider retry
dead-letter/final failure

95. Payment Metrics

Track:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

counts.

96. Payment Funnel

Operational funnel:

created
→ detected
→ confirming
→ confirmed
→ Challenge fulfilled

97. Payment Confirmation Time

Measure:

payment detected
→ confirmed

or provider-specific canonical timing.

98. Confirmed-to-Challenge Latency

Track:

Payment CONFIRMED
→ Challenge created/activated

99. Duplicate Webhook Metrics

Track:

duplicate/replayed provider events

as expected operational signal.

Do not alert on every duplicate if provider commonly retries.

100. Payment Provider Metrics

Track:

API request latency
webhook signature failure
provider errors
rate limits
timeouts
reconciliation mismatches

100A. Plisio Operational Metrics

Concrete real-data facts for `PlisioPaymentProvider`:

- invoices by provider status: new, pending, pending internal, completed, expired, error, cancelled;
- create-unknown and definitive create failures;
- callback verification failures and exact redeliveries;
- invoice-family currency switches;
- reconciliation recoveries, failures, attempt count, and due backlog;
- manual-review and late-payment counts;
- settlement rate, confirming age, and confirmed-to-fulfillment duration;
- Plisio dependency health based on recent successful evidence, not configuration alone.

Cardinality rule:
Do not use invoiceId, paymentId, userId, or wallet as unbounded metrics labels.
Logs may contain safe internal/provider references where permitted.

Alerts:
- spike in Plisio callback verification failures → security/configuration alert;
- sustained old pending/confirming payments or due reconciliation backlog → stuck-payment alert;
- create timeout/unknown or provider failure rate over threshold → provider outage alert;
- confirmed payment with incomplete fulfillment → immediate financial recovery alert.

101. Payment Mismatch Metrics

Track:

underpayment cases
overpayment cases
mismatch-review age
resolution duration

without exposing wallet/PII.

102. Refund Metrics

Track:

refund requested/approved where applicable
provider processing
paid/confirmed
failed
unknown
reconciliation mismatch

103. Payout Metrics

Track counts by state:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
PAID
REJECTED
CANCELLED

104. Payout Duration

Measure:

request → review
request → approval
approval → processing
processing → paid
request → paid

105. Payout SLA Metrics

Track:

open within SLA
approaching SLA
breached SLA

using configured SLA.

106. Payout Provider Metrics

Track:

send attempts
send success
send rejection
unknown result
provider timeout
provider reconciliation duration
fee availability

107. Unknown Provider State

Gauge/count:

payout_provider_unknown_operations

with age histogram.

Aging unknown real-money operations are high priority.

108. No TXID Metric Label

Never use blockchain TXID as a metric label.

109. Payout Forfeiture Metrics

Operationally track:

forfeiture count
forfeiture amount by bounded currency/type

access-restricted.

110. Scaling Payout Metrics

Track:

qualifying cycles
target reached
forced settlement duration
qualifying payouts PAID
2/2 review entries
scaling approvals
holds
continue decisions
terminal failures
overshoot reset amount

111. Scaling Shortfall Metric

Until business treatment is resolved, detect:

Equity target crossed
forced close settled below exact qualifying gross

as:

scaling_settlement_shortfall_detected_total

and alert for manual/product resolution.

Do not fabricate money.

112. Risk Metrics

Track:

risk evaluations/sec
breaches by rule
Challenge failures
Funded failures
daily reference resets
news warnings
news terminal violations
completion holds
risk reconciliation issues

113. Scalping Metrics — Correct Model

Scalping is not a first-warning/second-failure violation counter.

Track:

scalping contribution %
Historical scalping contract only: accounts above 20% completion threshold
accounts currently held by scalping completion gate
time from target reach to compliance
realized scalping profit aggregate

114. No scalping_violation_count

Do not implement metric implying:

scalping violation 1
scalping violation 2

That model is obsolete.

115. Consistency Metrics

Track:

accounts target reached but held by consistency
highest profitable day ratio distribution
time from target reach to consistency compliance

116. Daily Loss Metrics

Track:

daily resets
reset failures
accounts near floor
daily-loss breaches
broker-day reset latency

"Near floor" is operational only unless product defines user warnings.

117. Max Drawdown Metrics

Track:

Challenge trailing DD breaches
Funded static DD breaches
highestBalance update anomalies

118. News Metrics

Track:

news warnings
second-violation failures
blocked commands during window
provider/calendar mapping errors

119. Position Limit Metrics

Track:

10-open-position limit rejections
concurrent-trigger rejections

120. Risk Rule Labels

Use stable:

ruleId

from BUSINESS-RULES.md where cardinality remains bounded.

121. Challenge Metrics

Operational:

active
pending review
held
passed
failed
expired
reset pending

122. Challenge Review Metrics

Track:

review queue depth
oldest review age
approve/hold/reject
review duration

123. Phase Metrics

Track by:

model
phase number
status

124. Completion-Hold Metrics

Track reasons:

CONSISTENCY
SCALPING
OTHER_CANONICAL_GATE

only defined gates.

125. Funded Metrics

Track:

active
payout locked
scaling review
held
failed
reset pending
mode

126. Funded Mode Metrics

By:

NON_SCALING
SCALING

bounded label.

127. Funded Reset Metrics

Track:

requests
paid resets
completed resets
failures

for NON_SCALING only.

128. Scaling Metrics

Track:

level distribution
current cycle
payout counter 0/2,1/2,2/2
reviews
approval duration
overshoot adjustments

129. KYC Metrics

Track operational counts:

REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

130. KYC Review Metrics

Track:

queue depth
oldest age
review duration
resubmission rate
approval/rejection counts

131. KYC Privacy

Never label metrics by:

country + userId
document number
DOB
identity link target

if it creates sensitive/high-cardinality exposure.

132. KYC Storage Metrics

Track:

upload failures
scan/validation failures
signed URL failures
object-access errors

133. Fraud Metrics

Operational only:

cases opened
cases unresolved
signals by type
shared-wallet signals
shared-device signals
shared-IP signals
manual dismissals
escalations

134. Fraud Metric Warning

Metric counts are:

signals

not proof of fraud.

Do not use publicly to imply guilt.

135. Fraud Public Reporting

No public metric such as:

"1,234 fraudsters caught"

without a legally/product-approved definition.

136. Support Metrics

Track:

open
urgent
unassigned
assigned
SLA approaching
SLA breached
first response time
resolution time
reopen rate
agent workload
escalations

137. Support Queue Metrics

Per bounded queue/category:

Trading
Challenge
Account
KYC
Payout
Payment
Competition
Technical
General

138. Support Presence

Presence metrics are ephemeral.

Do not treat them as durable staffing history unless separately designed.

139. Support Claim Conflicts

Track:

ticket claim conflicts
assignment overrides

as operational concurrency indicators.

140. Support Dispute Metrics

Track volume/duration of:

Trading disputes
Payout disputes
KYC cases

without leaking individual evidence into metric labels.

141. Notification Metrics

Track:

created
delivered realtime
email queued
email sent
email failed
email bounced where provider supports
read
read-all

142. Notification Delivery Latency

Measure:

durable notification created
→ realtime emitted

and:

email queued
→ provider accepted

143. Notification Failure

Email failure does not imply business transaction failure.

Dashboard should separate notification failure from domain operation health.

144. Certificate Metrics

Track:

generation queued
generated
failed
retry
download/access error

145. Competition Metrics

Track:

registrations
REAL participants
TEST/DEMO/SIMULATION participants
active competitions
leaderboard refresh duration
finalization duration
DQ count
prize awards
prize payout status

146. Competition Public Integrity

Public metrics must exclude:

TEST
DEMO
SIMULATION

from real-participant/prize-success statistics.

147. Affiliate Metrics

Track:

attributed purchases
commission earned
commission reversed
available commission
payout requested/paid
tier distribution
override usage

148. Affiliate Tier Metrics

Current tier bounds are business-defined.

Observability should label by stable tier identifier, not duplicate tier math in telemetry code.

149. Affiliate Self-Referral

Because self-referral is allowed, do not flag every self-referral metric as fraud.

If separately analyzed, label as policy-allowed behavior.

150. Coupon Metrics

Track:

redemptions
validation failures
usage-cap rejections
expired rejections
$0 orders
discount amount

151. Database Metrics

Track:

CPU
memory where exposed
storage
storage growth
connections
active/idle
pool saturation
query latency
slow query
lock waits
deadlocks
long transactions
vacuum
bloat
replication health where applicable
backup status
PITR health

152. PostgreSQL Connection Metrics

Dashboard:

max
used
available
pool waiters
per-service usage where available

153. DB Lock Metrics

Track:

lock waits
deadlocks
blocked transactions
long-held row locks

critical for payout/financial workflows.

154. Transaction Metrics

Track:

transaction duration
rollback rate
serialization/deadlock retry

155. DB Query Fingerprint

Use normalized fingerprint/operation name.

Never label metric with raw SQL parameters.

156. DB Storage Alert

Alert well before disk exhaustion.

Exact threshold set during deployment sizing.

157. Backup Metrics

Track:

last successful backup
backup duration
backup failure
PITR/WAL health
restore drill date/result

158. Restore Drill Metric

Recommended info gauge:

last_restore_drill_success_timestamp

or equivalent.

159. Redis Metrics

Track:

latency
memory
memory fragmentation
evictions
connections
command errors
blocked clients
ops/sec
keyspace hits/misses
queue health
Socket.IO adapter errors

160. Redis Eviction Alert

Eviction in a configuration where queue/realtime state should not evict unexpectedly requires investigation.

161. Redis Memory Alert

Alert before max memory exhaustion.

162. BullMQ Redis Health

Separate:

Redis alive

from:

queues processing normally

163. Object Storage Metrics

Track:

upload success/failure
download access failure
signed URL generation failure
storage bytes
object count
lifecycle errors
malware-scan errors if implemented

164. KYC Bucket Metrics

Access failures to KYC bucket may be higher severity than certificate-bucket access failures.

165. Provider Metrics

Every adapter should expose standard metrics:

requests
success
failure
timeout
latency
rate-limit
reconnect
auth failure
unknown outcome

where meaningful.

166. Provider Label

Use bounded:

provider=<adapter-name>
operation=<normalized-operation>

167. Provider Raw Error Code

Provider raw error code can explode cardinality.

Map to normalized bounded categories where possible.

Keep raw code in logs.

168. Market Data Provider Metrics

See Market Data section.

169. Payment Provider Metrics

See Payment section.

170. Payout Provider Metrics

See Payout section.

171. Email Provider Metrics

Track:

accepted
rejected
bounce
timeout
rate limit

where provider supports.

172. Economic Calendar Provider Metrics

Track:

sync success/failure
last successful sync
event count
mapping failures
corrections

173. Provider Health State

Recommended:

HEALTHY
DEGRADED
UNAVAILABLE

normalized at operational layer.

Do not force all provider domains to identical business state machine.

174. Data Integrity Metrics

Track:

idempotency replays
idempotency conflicts
constraint conflicts
reconciliation issues
projection rebuilds
provider unknown operations
ledger mismatch
Engine ownership conflicts

175. Reconciliation Metrics

For each domain:

runs
duration
scanned count
issues detected
issues resolved
issues open
oldest issue age

176. Reconciliation Domains

At least:

Engine
positions/orders
risk
payments
payouts
ledger
affiliate
scaling
KYC→Funded
competitions
outbox
provider operations

177. Critical Reconciliation Metric

Potential:

reconciliation_critical_issues

gauge.

178. Ledger Metrics

Track:

financial transactions posted
ledger entries posted
posting failures
idempotency conflicts
balance mismatches
corrections
forfeitures
provider fee entries

179. Ledger/Balance Mismatch

Any non-zero unexplained mismatch is high priority.

180. Financial Metrics Privacy

Do not expose internal firm-share/ledger amounts publicly unless Product/Finance explicitly approves.

181. Auth Security Metrics

Track:

login failures
2FA failures
refresh reuse
session revocations
password reset
account lock/security events
rate-limit blocks
suspicious IP/device signals

182. Security Alert Correlation

Security alerts should link to:

securityEventId
requestId
sessionId where safe
userId where authorized

183. Brute-Force Alert

Use aggregate thresholds over time.

Do not page SEV1 on every failed login.

184. Admin Critical Action Metrics

Track counts of:

balance adjustment
payout decision
refund
free reset
scaling decision
system mode change
emergency close

for operational awareness.

Durable audit remains authoritative evidence.

185. Emergency Control Metrics

Track:

activated
scope
duration
completion/failure

186. Platform Mode Metrics

Gauge current mode.

Alert on emergency/trading-disabled modes according to intended operation.

187. Deployment Metrics

Every process exposes safe:

service version
git commit
build time
image digest where available
config revision
environment

188. /version

Recommended response:

{
  "service": "api",
  "version": "0.1.0",
  "gitCommit": "abc123...",
  "buildTime": "ISO-8601",
  "environment": "production"
}

Do not include secrets/internal hostnames.

189. Deployment Annotation

Dashboards should annotate:

production deploy
Engine deploy
config revision
provider switch
database migration

190. Deploy-to-Incident Correlation

Incident timeline should show whether anomaly began after:

code deploy
config change
migration
provider change

191. Health Endpoints

Each backend service:

/live
/ready
/version

192. /live

Liveness:

process alive
event loop functioning enough to answer

193. /ready

Readiness:

service can safely serve its intended traffic

194. /version

Build/runtime metadata only.

195. Liveness Must Be Cheap

Do not query every external provider/database deeply on every liveness check.

196. Readiness Can Check Dependencies

Readiness checks only critical dependencies required to safely serve.

197. API Readiness

Likely requires:

config valid
PostgreSQL available
Redis available if required for auth/realtime/rate-limit critical path
required internal dependencies ready

Exact failure policy per service.

198. Engine Readiness

Engine not ready until:

config loaded
ownership established
durable state hydrated
positions/orders reconciled
risk state reconciled
market feed prerequisites healthy/fresh
required provider state reconciled

199. Worker Readiness

Worker readiness depends on enabled capabilities:

Redis/BullMQ
PostgreSQL
required provider for active queue

200. Optional Dependency

Optional email provider outage must not automatically mark API process dead.

Expose:

DEGRADED

or dependency status separately.

201. Dependency Health Model

Recommended:

HEALTHY
DEGRADED
UNAVAILABLE
UNKNOWN

202. Health Response Privacy

Public health should not reveal:

DB hostname
Redis hostname
provider credential
internal IP
schema/table names

203. Protected System Health

SUPER_ADMIN may access richer:

dependency
state
latency
last success
last error category
reconciliation status

204. Health Probe Timeout

Dependency probes must have bounded timeout.

A stuck provider must not make /ready hang indefinitely.

205. Health Probe Caching

Expensive provider checks may be cached for a short operational interval.

Do not cache liveness itself.

206. Readiness Flapping

Use care to avoid extreme rapid flapping due to one transient probe.

But do not hide genuinely unsafe Engine/feed state.

207. Alerts

Alert only when there is:

actionable condition
meaningful impact/risk
clear owner/runbook

208. Core Critical Alerts

Examples:

Engine not ready
market feed stale
PostgreSQL unavailable
Redis unavailable
payout provider failures
unknown payout provider outcome aging
outbox backlog
critical queue failure spike
API error-rate spike
emergency control activated
backup/PITR failure
ledger mismatch
dual Engine ownership/fencing conflict
KYC storage access failure
TLS expiry

209. Alert Severity

Canonical:

SEV1
SEV2
SEV3
SEV4

210. SEV1

Platform/trading/financial critical.

Examples may include:

possible duplicate payout
ledger corruption/mismatch affecting money
dual active Engine ownership
market execution integrity compromised
production DB unavailable with active trading impact
critical security breach

211. SEV2

Major degradation.

Examples:

Engine unavailable but trading safely locked
major provider outage
large queue backlog
widespread API errors

212. SEV3

Limited degradation.

Examples:

email provider down
certificate generation backlog
single noncritical provider degraded

213. SEV4

Warning/informational.

Examples:

capacity warning
approaching SLA
noncritical retry increase

214. Severity Is Impact-Based

Do not bind alert severity only to metric threshold.

Consider:

scope
duration
financial risk
trading risk
security risk
customer impact

215. Alert Runbook

Every production paging alert links to:

33-INCIDENT-RUNBOOKS.md

or specific runbook section.

216. Alert Payload

Include:

alert name
severity
environment
service
start time
current value/state
runbook link
dashboard link
deployment version

No secrets.

217. Alert Deduplication

Repeated same incident should not page every second.

Use grouping/deduplication in selected alerting system.

218. Alert Flapping

Use sensible for/stability duration where safe.

Do not delay immediate critical integrity alerts unnecessarily.

219. Alert Routing

Different routes for:

trading/Engine
financial
security
infrastructure
support operations

where team size permits.

220. Acknowledgement

SEV1/SEV2 require explicit acknowledgement/ownership.

221. Escalation

If unacknowledged, escalate according to incident plan.

Exact timing TBD.

222. Silence

Temporary alert silence requires:

reason
expiry
owner

Never indefinite silent mute for critical alert.

223. Maintenance Window

Known deployment/maintenance may suppress expected alerts narrowly.

Integrity/security alerts should remain active.

224. Dashboard Set

Recommended:

1. Platform Overview
2. API
3. Engine / Market Feed
4. Realtime
5. Database / Redis
6. Worker / Queues / Outbox
7. Payments / Refunds
8. Payouts / Scaling
9. Risk / Challenges / Funded
10. KYC / Competition Cash Prizes
11. Affiliates / Coupons
12. Certificates / Email Deliverability
13. Support
14. Security / Fraud Operations
15. Reconciliation / Integrity
16. Deployment / Capacity

Operational Metrics:
- `certificates_generated_total{type}`
- `certificates_revoked_total{type}`
- `affiliate_commissions_earned_total`
- `affiliate_commissions_reversed_total`
- `coupon_redemptions_total{discount_type}`
- `coupon_redemption_zero_total`
- `email_deliveries_total{provider="resend",status}`
- `email_suppressions_total{reason}`
- `competition_prize_kyc_blocked_total`
- `swap_accruals_total{type="charge|credit"}`

225. Platform Overview Dashboard

Show:

service readiness
API traffic/error
Engine READY
market feed health
active users/connections
DB health
Redis health
queue backlog
payment/payout incidents
open SEV1/SEV2
latest deployment

226. API Dashboard

Show:

RPS
latency p50/p95/p99
5xx
429
auth failures
DB query latency
pool saturation
top slow routes

227. Engine Dashboard

Show:

READY
active accounts
ticks/sec
tick latency
command rate
command latency
open positions
pending orders
executions
risk eval rate
breaches
reconciliation duration
GC/event-loop lag

228. Market Feed Dashboard

Show:

provider state
stale symbols
last tick age
sequence gaps
out-of-order ticks
reconnects
latency
spec refresh errors

229. Realtime Dashboard

Show:

connections
reconnects
room joins
denied joins
quote fanout
coalescing
slow clients
Redis adapter health
sequence gaps

230. DB/Redis Dashboard

Show:

DB CPU/storage/connections
query latency
locks/deadlocks
backup/PITR
Redis latency/memory/evictions
queue Redis health

231. Worker Dashboard

Show by queue:

waiting
active
failed
retry
oldest age
duration
dead-letter

232. Outbox Dashboard

Show:

unpublished
oldest
publish rate
failures
consumer dedupe/retry

233. Payments Dashboard

Show:

state funnel
confirmation time
mismatch queue
provider failures
duplicate webhooks
confirmed-to-Challenge latency
refund status

234. Payout Dashboard

Show:

state counts
SLA
provider unknowns
provider send failures
time to PAID
rejections
forfeitures
fees

235. Scaling Dashboard

Show:

targets reached
locked accounts
forced settlement duration
qualifying payout counts
2/2 reviews
approvals/holds
overshoot
shortfall detections

236. Risk Dashboard

Show:

daily resets
Challenge breaches
Funded breaches
news warnings
news terminal violations
consistency holds
scalping completion holds
position-limit rejects
risk reconciliation issues

237. KYC Dashboard

Show:

queue
age
review duration
resubmissions
storage errors

No raw PII.

238. Support Dashboard

Show:

open
urgent
unassigned
SLA
first response
resolution
agent workload
escalations

239. Security/Fraud Dashboard

Show:

auth failures
2FA failures
refresh reuse
rate limits
security events
fraud cases
fraud signals

Operational only.

240. Reconciliation Dashboard

Show:

open issues
critical issues
oldest issue
issues by domain
resolved
projection rebuilds
provider unknowns
ledger drift

241. Deployment Dashboard

Show:

service version
git SHA
build
config revision
deploy time
restart count
resource utilization

242. Dashboard Time Range

Default recent operational range, with zoom.

Financial/audit history should use dedicated Admin read models for long periods.

243. Dashboard Access

Operational dashboards are not public.

Access restricted to authorized operators/Admin depending deployment.

244. Tracing

Distributed tracing is optional initially.

245. Trace Priorities

If introduced, prioritize:

API → PostgreSQL
API → Engine command
API → provider
worker → provider
worker → PostgreSQL
outbox → consumer

246. Market Tick Tracing

Do not trace every tick by default.

Hot-path tracing can:

increase latency
generate extreme volume/cost
distort performance

247. Tick Trace Sampling

If debugging feed latency:

sample
target selected symbol
temporary diagnostic session

248. OpenTelemetry

Preferred compatibility direction:

OpenTelemetry

when tracing/metrics export is introduced.

Exact backend vendor is not locked.

249. Trace Context

Propagate:

traceparent

where selected and supported.

Application correlationId remains useful even without full tracing.

250. Trace Span Names

Use stable:

HTTP GET /api/v1/...
engine.place_order
provider.payout.send
db.payout.lock
worker.reconcile.payment

251. Trace Attributes

Low-cardinality only.

Do not attach:

full request body
wallet
KYC PII
JWT

252. Trace Sampling

Use higher sampling for:

errors
financial operations
slow requests

if backend supports tail/dynamic sampling.

253. Financial Trace vs Audit

Trace can disappear due retention/sampling.

Audit/ledger remains durable proof.

254. Support Trace Search

Support/operations may search by:

requestId
correlationId
clientCommandId
payoutId
paymentId
executionId

through protected tooling.

255. Audit vs Logs

Audit:

durable evidence of business/security action

Logs:

operational diagnosis

256. Never Replace Audit With Logs

Admin financial action must not be proven only by:

Pino INFO line

257. Audit Correlation

Audit record should include:

requestId/correlationId

where available.

258. Logs vs Execution Evidence

Trade execution evidence is immutable business/technical record.

Logs supplement it.

259. Logs vs Provider Evidence

Provider raw/normalized receipt record is durable integration evidence.

Log lines supplement it.

260. SLO / SLI

Do not publish external availability/latency SLO promises until measured and owned.

261. Internal SLIs

Recommended internal indicators:

API successful request latency
Engine command latency
market feed freshness
payout processing time
payment fulfillment latency
notification delivery latency
queue age
reconciliation time

262. Error Budget

May be added later after real SLOs exist.

Not required at launch.

263. Payout SLA

Payout SLA is a product/admin-configured operational promise.

Observability measures it exactly from durable timestamps.

264. Support SLA

Support workspace defines SLA.

Observability measures:

time to first response
time to resolution
breach count

265. Backup SLI

Track:

backup succeeded
PITR healthy
restore drill recency

266. Engine Recovery SLI

Measure:

Engine process start
→ READY

267. Feed Recovery SLI

Measure:

disconnect
→ healthy/reconciled READY

268. Incident Metrics

Track:

SEV count
time to acknowledge
time to mitigate
time to resolve
repeat incidents

269. Incident Evidence

For SEV1 preserve:

logs
metrics snapshots
traces
audit
provider responses
execution records
market evidence
deploy version
config version
security events

as defined in Runbooks.

270. Postmortem Metrics

All SEV1 and important SEV2 require postmortem according to Runbooks.

271. Logging Availability Failure

If centralized log exporter fails:

service should continue where safe

Do not block payout/trade commit solely because log shipping is unavailable.

272. Audit Availability Failure

Different rule:

If audit is required atomically for a privileged operation and cannot be written:

operation fails

according to Data Integrity.

273. Metrics Export Failure

Metrics exporter failure should not stop trading.

Alert via alternate health/log path if possible.

274. Tracing Export Failure

Tracing export failure must not fail user transaction.

275. Telemetry Backpressure

Do not let telemetry queue block:

Engine tick loop
financial transaction
provider webhook

276. Async Export

Use bounded asynchronous export for logs/metrics/traces where tooling requires.

277. Log Buffer

Bound buffers.

If exporter unavailable:

drop/debug lower-priority logs before blocking critical runtime

according to logger setup.

278. Critical Error Log

Try to preserve error logs, but runtime integrity takes priority over unlimited log buffering.

279. Local Logging

Local may print pretty logs to console.

280. Test Logging

Tests default quieter.

On failure:

capture relevant structured logs

281. Staging Logging

Production-like log format.

Useful for validating redaction and dashboards.

282. Production Logging

Structured JSON.

283. Log Retention

Retention differs by category/environment.

284. Operational Application Logs

Exact retention:

TBD

based on cost/security/incident needs.

285. Security Logs

IP/device/security-event retention is Admin/compliance-controlled.

286. Audit Retention

Stricter than operational logs.

Exact legal retention per policy.

287. Financial Evidence Retention

Ledger/payment/payout/execution evidence follows financial/legal requirements, not ordinary log TTL.

288. KYC Access Logs

May require stricter retention/access control.

289. Trace Retention

Can be shorter than logs due cost.

Exact value TBD.

290. Metrics Retention

Long enough for:

capacity trends
incident comparison
SLA

Exact value depends on backend/cost.

291. Data Residency

Observability backend must be reviewed for sensitive-data residency/compliance before production.

292. Telemetry Vendor

No vendor is locked by this document.

Possible implementation should preserve:

Pino
Prometheus/OpenTelemetry compatibility
portable dashboards/alerts where practical

293. GCP Integration

When deploying to GCP, selected logging/metrics backend may integrate with GCP services.

Exact product selected with cost/credit constraints.

294. Cost Control

High-volume telemetry sources:

market ticks
Socket quotes
HTTP access logs
debug traces

can become expensive.

295. Cost Control Rules

Use:

metrics instead of per-tick logs
sampling
retention tiers
structured aggregation
bounded labels
debug enablement by scope/time

296. No Cost-Driven Blindness

Do not disable:

financial error logs
provider unknown tracking
Engine readiness metrics
backup failure alerts
security events

merely to reduce cost.

297. Debug Session

Recommended temporary diagnostic controls:

enable debug for service
specific correlation/account if safe
time-bounded
operator/reason

Do not enable global trace-level indefinitely.

298. Runtime Log-Level Change

If supported:

audited/config-controlled
time-bounded

for production.

Not required at launch.

299. PII Access Control

Only authorized operators should search PII-linked identifiers in logs.

300. Data Minimization

Prefer stable internal IDs over:

email
phone
full name
wallet
address

301. Hashing

Where correlation is needed without raw value, use:

HMAC/fingerprint

with protected key if appropriate.

Do not use unsalted public hash for sensitive values if reversible through dictionary attack.

302. Log Injection

Structured logging reduces risk, but sanitize untrusted message fields.

Do not concatenate raw newlines/control sequences into log event names.

303. Provider Payload Logging

Do not dump full raw provider payload at INFO.

Persist required evidence in secure integration storage; log safe summary/reference.

304. Webhook Logging

Log:

provider
event ID
event type
verification result
normalized transition

not raw secret/signature/body unless secure debug workflow.

305. Database Error Logging

Log:

operation
error class/code
query fingerprint

not credentials or sensitive parameters.

306. Redis Error Logging

Log:

operation category
latency
error

not session/token values.

307. Metrics Endpoint

Expose internal metrics endpoint to monitoring network only.

308. Public Metrics

Do not expose raw Prometheus metrics publicly.

309. Metrics Auth/Network

Protect through:

private network
service identity
reverse-proxy restriction

depending deployment.

310. Health Endpoint Public Scope

/live may be public/minimal if load balancer requires.

Detailed health remains protected.

311. Admin System Health

Admin can see high-level:

API
Engine
Market Feed
DB
Redis
Worker
Providers
Storage
Backups
Realtime

state.

312. Admin Health Is Read-Only

System health UI must not become generic infra shell.

Operational actions belong to named Admin workflows.

313. Support Health

Support may receive safe incident/feed context relevant to customers.

No provider credentials/internal stack details.

314. Status Page

A public status page may be added later.

Only publish verified operational state.

315. Public Status Accuracy

Do not automatically expose raw internal metric fluctuations as public outages.

Incident owner confirms customer-impacting status.

316. Production Alert Test

Before launch, deliberately trigger non-destructive test alert and verify:

delivery
routing
acknowledgement
runbook link

317. Backup Alert Test

Simulate/test backup failure signal in non-production.

318. Engine Alert Test

Simulate Engine not-ready in staging.

319. Feed Alert Test

Use MockMarketDataProvider stale/disconnect scenario.

Day 30 market-data telemetry also exposes provider connection/reconnect/disconnect state, received,
normalized and rejected provider tick counts, Engine accepted/rejected/duplicate/out-of-order/stale
counts, unknown symbols, abnormal-spread flags, abnormal-jump flags, desired/active subscriptions and
per-symbol LIVE/DEGRADED/STALE/DISCONNECTED state. Healthy ticks are not logged at INFO. BiQuote
transport errors remain server-side and are normalized into feed state rather than exposed to Trader.

320. Payout Provider Alert Test

Use sandbox/mock provider timeout/UNKNOWN scenario.

321. Queue Alert Test

Create controlled stuck/failed test job.

322. Reconciliation Alert Test

Inject synthetic mismatch in test/staging.

323. Secret Redaction Test

Inject sentinel:

password=SECRET_SENTINEL
Authorization=Bearer SECRET_SENTINEL

and assert absent from output.

324. KYC Redaction Test

Use fake KYC data and ensure document/PII fields do not appear.

325. Wallet Redaction Test

Ensure full test wallet does not appear in general logs.

326. Metric Cardinality Test

Load test should verify time-series count remains bounded.

327. Metric Correctness Test

Counters/gauges must reflect actual domain events.

Do not count retries as new logical payout/payment unless metric explicitly means attempts.

328. Idempotency Metric Test

Duplicate request increments:

idempotency replay

not:

business success count

twice.

329. Payment Metric Test

Duplicate CONFIRMED webhook must not increment:

Challenges created

twice.

330. Payout Metric Test

Duplicate PAID webhook must not increment:

payouts paid
scaling payout count

twice.

331. Scaling Metric Test

Ensure only PAID qualifying payout updates 0/2 counter metric.

332. Scalping Metric Test

Ensure:

completion hold

is measured and no obsolete warning/second-breach metric exists.

333. News Metric Test

First warning and second terminal violation tracked distinctly.

334. Daily Reset Metric Test

Exactly one reset metric per account/broker day logical reset.

Retry should not double-count business reset.

335. Engine Metrics Performance Test

Instrumentation overhead must be measured under target tick/order load.

336. No Per-Account Metrics Explosion

Under 25k open trades target, metrics cardinality must remain bounded.

337. Logging Performance Test

Verify Pino logging configuration does not materially degrade hot-path latency.

338. Realtime Metrics Performance Test

Do not increment extremely expensive labels per socket message with unbounded dimensions.

339. Tracing Performance Test

If tracing enabled, load-test sample rate and exporter overhead.

340. Health Endpoint Test

For each service:

healthy
critical dependency down
optional dependency down
shutdown/draining

341. Engine Readiness Test

Engine remains not-ready during:

state hydration
risk reconciliation
feed stale
ownership unresolved
provider reconciliation

342. Redis Health Test

Redis down:

API/realtime/worker degraded according to service
durable business truth preserved

343. PostgreSQL Health Test

DB unavailable:

durable mutation paths fail closed
readiness reflects unsafe condition

344. Provider Health Test

Optional email provider down should not mark Engine dead.

345. Alert Severity Test

Known staging scenarios map to expected SEV.

346. Runbook Link Test

Every paging alert has valid runbook reference.

347. Dashboard Acceptance Test

Each dashboard can answer its intended operational questions without querying raw production DB manually.

348. Incident Search Test

Given one:

correlationId

operator can locate relevant service logs/trace/audit references.

349. Trade Dispute Search Test

Given:

executionId

Support/Admin can find:

execution evidence
market/feed incident context
Engine logs
correlation

without relying on ephemeral logs as sole evidence.

350. Payout Investigation Test

Given:

payoutId

operator can correlate:

Admin decision
provider operation
provider outcome
ledger state
notification

351. Payment Investigation Test

Given:

paymentId

operator can correlate:

provider event
confirmation
Challenge creation
affiliate commission
refund

352. KYC Investigation Test

Given:

kycCaseId

operator can locate:

submission/review audit
storage-access errors

without logging documents.

353. Observability CI

CI includes:

logger schema tests
redaction tests
metrics registration test
duplicate metric-name prevention
health contract tests

354. Duplicate Metric Registration

Node hot reload/test imports must not crash due duplicated metric registration.

Use centralized registry.

355. Metric Ownership Registry

Recommended documentation:

Metric
Type
Labels
Description
Owner
Dashboard
Alert?
Cardinality estimate

356. Alert Ownership Registry

Recommended:

Alert
Condition
Severity
Owner
Runbook
Dashboard
Silence policy

357. Dashboard Ownership Registry

Every dashboard has owner and review cadence.

358. Stale Dashboard

Remove/update obsolete dashboards when metrics change.

359. Observability-as-Code

Prefer version-controlled:

metric definitions
dashboard definitions
alert rules

where selected platform supports.

360. Environment Separation

Observability data must label/isolate:

local
test
staging
production

361. Production Alerts from Test

Never page production responders because a test metric accidentally used production environment label.

362. Test Data Exclusion

Public/business transparency metrics must exclude test/simulation entities.

363. Internal Synthetic Monitoring

Synthetic checks must be explicitly labeled:

synthetic

and excluded from business KPIs.

364. Capacity Metrics

Track:

concurrent users
Socket connections
open trades
active accounts
API RPS
Engine command rate
tick rate
DB connections
Redis memory
queue age

against tested capacity.

365. Capacity Thresholds

Do not copy arbitrary 70/80/90% thresholds everywhere.

Set alert thresholds after load test and resource sizing.

366. Capacity Trend

Use week/day trends to detect:

DB growth
Redis growth
open-position growth
log/storage cost growth

367. Cost Observability

Track/estimate:

logging volume
metrics cardinality
trace volume
storage
network egress
provider request volume

368. Cost Alert

Unexpected telemetry/provider cost spike should alert before exhausting credits/budget.

369. No Marketing Claims from Raw Metrics

Operational metrics are not automatically public evidence.

Do not publish:

uptime %
payout speed
fraud rate
win rate
reserve coverage
trader count

without approved definitions and real-data pipeline.

370. Transparency Metrics

Public transparency must source defined real aggregates from durable data.

Observability dashboards are not public transparency source by default.

371. Retention Matrix

Recommended categories:

application logs
security logs
audit
financial records
traces
metrics
incident evidence
market diagnostic captures

Each has separate retention owner/policy.

372. Deletion

Observability deletion follows:

retention
legal hold
incident preservation
privacy request where applicable

373. Legal Hold

SEV/security/financial investigation may require preserving evidence beyond normal log TTL.

374. Incident Snapshot

For severe incidents, capture protected snapshot/export of relevant telemetry before normal retention expires.

375. Clock Synchronization

All hosts should maintain reliable synchronized time.

376. Clock Skew Metrics

Monitor significant host/provider clock skew where possible.

377. Timezone

Logs use:

UTC

for timestamps.

Broker trading-day metadata can be separate.

378. Timestamp Precision

Use millisecond or higher precision where useful for Engine/provider ordering.

379. Broker Day Field

Risk logs may include:

brokerTradingDay

to investigate midnight resets.

380. Sequence Fields

Market/Engine realtime logs may include:

providerSequence
normalizedSequence
accountSequence

where useful.

381. No Sequence Metric Labels

Sequence numbers are high-cardinality values.

Use them in logs, not metric labels.

382. Sampling

Log sampling permitted for high-volume repetitive healthy events.

383. Never Sample All Financial Errors

Critical financial/integrity errors should be retained.

384. Never Sample Audit

Audit is durable and independent from log sampling.

385. Engine Debug Sampling

Temporary sampling can target:

symbol
operation type
correlation

with safe controls.

386. Log Storm Protection

Repeated identical provider error can overwhelm logs.

Use:

rate-limited logging
aggregation
metric counter

while preserving first/periodic diagnostics.

387. Error Fingerprint

Group recurring errors by:

errorCode
stack fingerprint
service
operation

388. Frontend Performance Metrics

Optional:

Core Web Vitals
route load time
terminal render latency
chart update/render rate
JS errors

389. Frontend Error Boundary Metrics

Track:

error boundary triggered
route/component category
release

without user data.

390. Trading UI Metrics

Optional:

command submit → ack latency
snapshot recovery duration
socket reconnect duration

This is UX telemetry, not authoritative Engine latency.

391. Admin UX Metrics

Operational:

queue load failures
filter/query latency
export duration

392. Support UX Metrics

Operational:

ticket load latency
message send latency
reconnect

393. Privacy Review

Before production telemetry provider rollout, review:

PII fields
IP handling
retention
region
vendor access
sampling
data export
deletion

394. Security Review

Ensure observability credentials themselves are protected.

395. Telemetry Credentials

Store:

log exporter token
metrics remote-write token
trace exporter secret

in secret manager.

396. No Public Dashboard Tokens

Frontend must not receive private observability backend credentials.

397. Read-Only Dashboards

Operational dashboard users should be read-only unless platform requires alert/admin editing.

398. Production Log Access

Restricted by least privilege.

399. KYC Log Access

Stricter access may be required.

400. Audit Access

Admin read access to audit is separate from ability to modify system state.

401. Health Endpoint Abuse

Health endpoints should be lightweight and rate-limited/protected as appropriate to avoid DoS amplification.

402. Version Endpoint Privacy

Do not expose dependency versions that materially aid attackers if not needed.

Safe app version/SHA is operational decision.

403. Deployment Metadata Exposure

Public /version may expose only minimum.

Detailed image/config revision can remain protected.

404. Observability Failure Mode

If telemetry backend is unavailable:

trading/business system continues where safe
local logs/buffers bounded
alert on exporter failure through available channel

405. No Circular Dependency

Do not require monitoring backend to be healthy before Engine can mark READY.

406. Readiness Must Not Depend on Metrics Export

Metrics/log exporter is optional dependency.

407. Incident Runbooks

33-INCIDENT-RUNBOOKS.md owns operational response procedures.

Observability owns:

detection
evidence
alert
dashboard
correlation

408. Incident Severity Mapping

Use canonical SEV1–SEV4 from Runbooks.

409. Incident Detection Example — Engine

Signal combination:

Engine ready=0
+
command rejects ACCOUNT_NOT_READY
+
feed/provider status

helps distinguish cause.

410. Incident Detection Example — Market Feed

Signal:

stale symbol count > 0
+
last tick age
+
provider connection state

411. Incident Detection Example — Payout

Signal:

provider UNKNOWN
+
operation age
+
one active payout
+
no PAID transition

412. Incident Detection Example — DB

Signal:

DB connection failure
+
pool saturation
+
query latency

413. Incident Detection Example — Redis

Signal:

Redis unavailable
+
queue stalled
+
Socket adapter failure

Durable financial state remains checked separately.

414. Incident Detection Example — Ledger

Signal:

balance reconciliation mismatch

should create high-severity integrity issue even if APIs appear healthy.

415. Incident Detection Example — Security

Signal combination:

refresh reuse
+
suspicious login failures
+
session revocation

may warrant investigation.

416. Acceptance Criteria — Correlation

Complete when:

edge request gets request ID;

correlation ID propagates across critical service boundaries;

trading commands retain clientCommandId;

worker jobs retain business correlation;

provider events/operations retain normalized IDs;

audit/outbox can be correlated where relevant.

417. Acceptance Criteria — Logging

Complete when:

Pino structured logging is centralized;

service/environment/version fields are consistent;

errors are structured;

no healthy tick INFO spam;

logs are searchable by key business/internal identifiers.

418. Acceptance Criteria — Redaction

Complete when tests prove no:

password
JWT
refresh token
cookie
TOTP secret
provider secret
private key
KYC document
full payout destination

leaks into general logs.

419. Acceptance Criteria — API

Complete when:

RPS/latency/error rate exist;

auth/rate-limit metrics exist;

DB query/pool metrics exist;

dependency latency is visible;

route labels are bounded.

420. Acceptance Criteria — Engine

Complete when:

ticks/sec and processing latency are visible;

command rate/latency/outcome visible;

active accounts/open positions/pending orders visible;

risk evaluation/breach visible;

reconciliation duration visible;

READY state visible;

GC/event-loop/resource health visible.

421. Acceptance Criteria — Feed

Complete when:

provider connectivity visible;

last tick age visible;

stale symbols visible;

sequence gaps/out-of-order/reconnects visible;

feed-state transition alerts exist;

symbol cardinality remains bounded.

422. Acceptance Criteria — Realtime

Complete when:

active connections/reconnects visible;

room/subscription metrics visible;

fanout/coalescing/backpressure visible;

auth failures visible;

Redis adapter degradation visible.

423. Acceptance Criteria — Worker/Outbox

Complete when:

queue depth/age/fail/retry visible;

critical queues separated;

outbox backlog/age visible;

dead-letter/stalled work visible.

424. Acceptance Criteria — Payment

Complete when:

state funnel visible;

confirmation time visible;

duplicate webhooks visible;

mismatch queue visible;

provider failure visible;

CONFIRMED→Challenge latency visible.

425. Acceptance Criteria — Payout

Complete when:

state counts visible;

SLA visible;

provider send/unknown/failure visible;

PAID duration visible;

no TXID/wallet labels leak;

scaling payout count reconciles.

426. Acceptance Criteria — Risk

Complete when:

breaches by rule visible;

news warnings/violations visible;

daily reset visible;

consistency completion hold visible;

scalping contribution/completion hold visible instead of obsolete scalping warning counters;

risk reconciliation visible.

427. Acceptance Criteria — Support

Complete when:

queue depth/urgency/unassigned visible;

SLA/first response/resolution visible;

agent workload visible;

assignment conflicts/escalations visible.

428. Acceptance Criteria — Database

Complete when:

connections/pool visible;

query latency visible;

locks/deadlocks visible;

storage growth visible;

backup/PITR status visible;

restore drill tracked.

429. Acceptance Criteria — Redis

Complete when:

latency/memory/evictions visible;

connections/errors visible;

BullMQ/realtime adapter health visible;

Redis failure does not erase durable truth.

430. Acceptance Criteria — Health

Complete when:

/live, /ready, /version exist for backend services;

liveness/readiness semantics differ;

Engine waits for reconciliation/feed readiness;

optional dependency failure produces degraded state, not false process death;

public health reveals no sensitive topology.

431. Acceptance Criteria — Alerts

Complete when:

SEV1–SEV4 semantics exist;

critical alerts are actionable;

every paging alert links to runbook;

routing tested;

duplicate/flapping behavior controlled;

emergency mode and backup failure alerts tested.

432. Acceptance Criteria — Tracing

If tracing is enabled:

propagation works across selected boundaries;

sampling is bounded;

hot market tick path is not fully traced by default;

trace failure cannot fail user transaction;

secrets/PII absent from spans.

433. Acceptance Criteria — Dashboards

Complete when dashboards exist for:

Platform
API
Engine/Feed
Realtime
DB/Redis
Worker/Outbox
Payments
Payouts/Scaling
Risk
KYC
Support
Security/Fraud
Reconciliation
Deployment

434. Acceptance Criteria — Retention

Complete when:

operational logs have environment-specific policy;

security logs have retention owner;

audit/financial evidence uses stricter retention;

incident/legal hold can preserve evidence;

data-residency/privacy reviewed.

435. Acceptance Criteria — Performance

Complete when:

instrumentation overhead load-tested;

metric cardinality bounded;

logging does not block Engine;

telemetry exporter failure is non-fatal;

no unbounded local telemetry buffers.

436. Explicit Non-Goals at Launch

Do not introduce without need:

full tracing of every market tick
per-user metric series
per-account Prometheus labels
public raw metrics endpoint
observability as financial truth
log-based accounting
mandatory heavyweight APM vendor
Kubernetes-only monitoring stack
Elasticsearch solely because logs exist

437. Explicit TBDs

Remain configuration/implementation dependent:

exact observability backend/vendor
exact metrics backend
exact tracing backend
exact log-retention periods
exact metric-retention periods
exact trace-retention period
exact latency SLOs
exact alert thresholds
exact alert escalation timing
exact slow-query threshold
exact high-cardinality symbol cutoff
exact telemetry sampling rates
exact protected/public /version detail
exact debug-session controls

438. AI / Codex Rule — No Scalping Violation Counter

Current Challenge scalping model is a completion dilution gate.

Do not add:

scalping warning count
second scalping breach
scalping violation 1/2

metrics.

439. AI / Codex Rule — No PII Metrics

Never label metrics with:

email
wallet
user ID
account ID
KYC number
IP
request ID

unless a bounded non-production diagnostic explicitly requires it.

440. AI / Codex Rule — No Secrets in Logs

Do not "temporarily" log tokens/provider payloads/passwords to debug production.

Use safe references/redaction.

441. AI / Codex Rule — No Per-Tick INFO Logs

Use metrics/sampling.

442. AI / Codex Rule — Logs Are Not Audit

If durable audit is required:

write audit

Do not substitute a log line.

443. AI / Codex Rule — Health Semantics

Do not make /live fail because optional provider is degraded.

Do not make /ready succeed when Engine is unsafe/unreconciled.

444. AI / Codex Rule — No Metric Retry Double Count

Business-result metrics count logical committed result.

Attempt metrics count attempts.

Keep them separate.

445. AI / Codex Rule — No Public Fraud Claims

Fraud signals are investigation inputs, not proof.

446. AI / Codex Rule — Telemetry Cannot Block Engine

Logging/tracing exporter must never become a blocking dependency of Engine hot path.

447. AI / Codex Rule — Bounded Cardinality

Before adding any metric label, ask:

How many possible values can this have in production?

If unbounded:

put it in logs/traces, not metrics

448. Final Observability Principle

The operational diagnostic path is:

User/System Action
→ requestId + correlationId
→ structured logs
→ bounded metrics
→ optional traces
→ durable domain/audit evidence
→ dashboards/alerts
→ runbook

The financial/business truth path remains:

PostgreSQL
+
Engine authoritative state
+
provider evidence
+
ledger/audit/executions

Never:

log line
→ assume payout happened

Never:

missing metric
→ assume business event did not happen

Never:

one user/account
→ one metric time series

Never:

telemetry exporter slow
→ Engine tick loop slow

PropFirm V2 observability must remain:

correlated
structured
redacted
low-cardinality
actionable
performance-safe
incident-oriented
business-truth-aware

When a production incident occurs, the system should let an operator move from:

alert
→ dashboard
→ correlation ID
→ logs/traces
→ durable evidence
→ runbook
→ verified recovery

without guessing what happened.

## Day 29 Engine health contract

`GET /live` is a cheap process/event-loop response and does not query PostgreSQL or a provider.
`GET /ready` returns 200 only in runtime phase `READY` with a successful bounded PostgreSQL probe;
all startup, ownership, hydration, reconciliation, market-wait, failure and draining phases return
503. `GET /version` exposes only service name and application version. Readiness responses expose the
phase but no credentials, account identifiers or dependency versions.

## Day 31 Orders observability

The internal order service exposes bounded process statistics for created orders, rejected
commands, pending orders created, pending orders cancelled and duplicate commands. These counters
carry no account/order/client-command labels and are not durable business truth. Day 31 adds no
per-tick logs, traces, PostgreSQL work, Redis work or telemetry exporter dependency.
