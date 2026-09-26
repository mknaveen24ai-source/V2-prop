24 — Environment & Configuration

Project: PropFirm V2
Status: Canonical environment, runtime-configuration and secret-boundary specification
Central Package: packages/config
Supported Environments: local, test, staging, production
Primary Rule: Parse, validate and expose configuration through typed service-specific config objects; do not scatter raw environment reads across the codebase.
Related Docs: 02-ARCHITECTURE.md, 07-AUTH-SECURITY.md, 18-CODING-STANDARDS.md, 23-DEPLOYMENT-INFRA.md, 25-REALTIME-EVENTS.md, 28-MARKET-DATA.md, 31-PROVIDER-INTEGRATIONS.md

1. Purpose

This document defines how PropFirm V2 handles:

environment identity
service runtime configuration
environment variables
public runtime configuration
secrets
provider selection
service URLs
database/Redis configuration
security keys
feature flags
product configuration boundaries
versioned rule snapshots
local/test/staging/production differences
startup validation
config deployment
secret rotation
config observability
testing
failure behavior

It exists to prevent:

raw process.env reads everywhere
secret leakage into frontend bundles
production starting with development defaults
tests hitting production data/providers
mutable business rules living only in env files
one service receiving secrets it does not need
silent fallback to insecure/default values
unversioned rule changes affecting active accounts
configuration drift between services

2. Canonical Environments

Supported environments:

local
test
staging
production

These are product/runtime environments.

They are not Git branches.

3. local

Purpose:

developer workstation
deterministic manual development
Docker Compose/local services
Mock providers by default
safe non-production secrets

Local may use:

local PostgreSQL
local Redis
MockMarketDataProvider
mock/sandbox payment provider
local email sink
filesystem/object-storage emulator
mock economic calendar

4. test

Purpose:

unit tests
integration tests
contract tests
E2E tests
load-test fixtures where isolated

Test must be deterministic and isolated.

5. staging

Purpose:

production-like integration
deployment validation
provider sandbox testing
migration rehearsal
browser QA
observability validation
failure/recovery testing

Staging must not share mutable production data stores.

6. production

Purpose:

real users
real financial operations
approved provider integrations
real KYC documents
real payout operations
real market-data/trading integration

Production must fail closed on missing critical configuration.

7. Environment Isolation

Never allow:

test → production database
test → production Redis
test → production payout provider
test → production payment wallet
staging → production KYC bucket
local → production provider credentials

8. Automated Test Safety

Automated tests must never point at:

production database
production Redis
production object storage
production payment provider
production payout provider
production MT5 bridge
production email recipient list
production economic-calendar write integration

9. Environment Identity

Use:

APP_ENV

as the explicit PropFirm application environment.

Recommended values:

local
test
staging
production

10. NODE_ENV

NODE_ENV represents Node/runtime build behavior.

Typical:

development
test
production

Do not use NODE_ENV alone as the full business/deployment environment model.

11. APP_ENV vs NODE_ENV

Recommended:

APP_ENV=local
NODE_ENV=development

APP_ENV=test
NODE_ENV=test

APP_ENV=staging
NODE_ENV=production

APP_ENV=production
NODE_ENV=production

This avoids treating staging as development.

12. Config Principle

All environment variables are parsed once through:

packages/config

No scattered:

process.env.X

reads in business/application/domain modules.

13. Raw Environment Access

Allowed only inside:

packages/config

or a tiny bootstrap layer that immediately delegates to it.

14. Typed Config

Configuration consumers receive typed objects.

Example conceptual API:

const config = loadApiConfig();
config.database.url;
config.redis.url;
config.security.cookies.secure;

Not:

process.env.DATABASE_URL!

throughout the application.

15. Runtime Validation

Use a runtime schema library such as:

Zod

consistent with the project stack.

16. Fail Fast

Missing or invalid required configuration:

startup fails

before service begins accepting traffic.

17. No Silent Critical Defaults

Production must never silently default:

JWT signing key
encryption key
admin security secret
provider secret
database password
payment provider credential
payout provider credential
MT5 credential

18. Config Categories

Canonical high-level categories:

Runtime
Infrastructure
Networking
Database
Redis
Security
Authentication
Providers
Storage
Email
Market Data
Trading Engine
Realtime
Observability
Feature Flags
Public Frontend Runtime

19. Runtime Configuration

Examples:

APP_ENV
NODE_ENV
SERVICE_NAME
PORT
LOG_LEVEL
APP_VERSION

20. Infrastructure Configuration

Examples:

DATABASE_URL
REDIS_URL
service URLs
object-storage endpoint/bucket
provider endpoints
internal service endpoints

21. Security Configuration

Examples:

JWT signing/verification keys
cookie policy
encryption keys
TOTP issuer
CSRF configuration
allowed origins
session security settings

22. Provider Selection

Examples:

MARKET_DATA_PROVIDER
MARKET_DATA_SYMBOLS
BIQUOTE_HUB_URL
BIQUOTE_BASE_URL
MARKET_DATA_STALE_FOREX_MS
MARKET_DATA_STALE_METAL_MS
MARKET_DATA_STALE_INDEX_MS
MARKET_DATA_FUTURE_TOLERANCE_MS
PAYMENT_PROVIDER
PAYOUT_PROVIDER
EMAIL_PROVIDER
STORAGE_PROVIDER
ECONOMIC_CALENDAR_PROVIDER

KYC verification has no provider-selection variable. The workflow is permanently manual and
in-platform. `STORAGE_PROVIDER` remains valid for private KYC document storage.

23. Runtime Engine Configuration

Examples:

ENGINE_INSTANCE_ID
ENGINE_SHARD_ID
ENGINE_HTTP_PORT
ENGINE_OWNERSHIP_MODE

Only introduce fields needed by the selected Engine ownership implementation.

24. Realtime Runtime Configuration

Examples:

UI_QUOTE_BROADCAST_HZ
SOCKET_TRANSPORT_POLICY
SOCKET_PAYLOAD_LIMIT
SOCKET_SUBSCRIPTION_LIMIT

Exact values remain implementation/configuration decisions.

25. Example Server Variables

Recommended naming baseline:

NODE_ENV
APP_ENV
SERVICE_NAME
PORT
DATABASE_URL
REDIS_URL
LOG_LEVEL

ADMIN_2FA_ISSUER

MARKET_DATA_PROVIDER
PAYMENT_PROVIDER
PAYOUT_PROVIDER
EMAIL_PROVIDER
STORAGE_PROVIDER
ECONOMIC_CALENDAR_PROVIDER

WEB_ORIGIN
ADMIN_ORIGIN
SUPPORT_ORIGIN
API_PUBLIC_URL

26. Auth Secret Naming

The current Auth architecture uses separate Trader/Admin/Support trust domains.

Prefer scoped variables rather than one universal secret.

Examples:

TRADER_JWT_PRIVATE_KEY / TRADER_JWT_PUBLIC_KEY
ADMIN_JWT_PRIVATE_KEY / ADMIN_JWT_PUBLIC_KEY
SUPPORT_JWT_PRIVATE_KEY / SUPPORT_JWT_PUBLIC_KEY

or selected equivalent key material.

Exact algorithm/key representation follows AUTH-SECURITY.md.

27. Avoid Stale Generic SESSION_SECRET

A generic:

SESSION_SECRET

may be insufficient if the actual Auth implementation uses:

separate JWT signing keys
rotating refresh sessions
separate audiences
separate surfaces

Keep variable naming aligned with the implemented Auth design.

28. JWT Key IDs

If JWT signing uses key rotation:

kid

and active/verification key sets may require config such as:

TRADER_JWT_ACTIVE_KID
ADMIN_JWT_ACTIVE_KID
SUPPORT_JWT_ACTIVE_KID

Exact structure follows selected key-management implementation.

29. Key Material Source

Prefer:

secret manager
mounted secret file
secure deployment secret injection

over committed .env files in production.

30. Environment Files

Local development may use:

.env.local
.env.test

or equivalent tooling.

Do not commit real secrets.

31. .env.example

Repository should include safe templates:

.env.example

with:

variable names
descriptions/comments
safe placeholders

No real credential values.

32. .gitignore

Ignore:

.env
.env.local
.env.*.local
secret files
provider credential files

except intentionally committed safe example templates.

33. Public vs Secret Config

Only explicitly declared public values may enter frontend bundles.

Default:

server-only

34. Never Public

Never expose:

DATABASE_URL
REDIS_URL containing credentials
JWT signing private keys
refresh secret material
encryption keys
provider API secrets
storage credentials
MT5 credentials
payout-provider secrets
Admin bootstrap credentials
KYC encryption key

35. Public Variable Allowlist

Frontend runtime config must use an explicit allowlist.

Never:

Object.entries(process.env)

and forward everything.

36. Public Prefix

If framework uses a public prefix:

NEXT_PUBLIC_*

only values intentionally safe for browser may use it.

37. Public Config Examples

Potential safe public values:

public API base URL
public WebSocket URL if separate
public app environment label
public feature-display flag
public build/version identifier

Only if disclosure is harmless.

38. Public URL vs Secret Internal URL

Distinguish:

API_PUBLIC_URL

from:

API_INTERNAL_URL

when infrastructure requires both.

39. Public Config Build-Time Risk

Next.js/client bundling may embed public variables at build time.

Treat every public variable as permanently visible to users.

40. Secret Classification

Recommended classes:

PUBLIC
INTERNAL_NON_SECRET
SECRET
HIGH_SENSITIVITY_SECRET

41. High-Sensitivity Secrets

Examples:

JWT private signing key
TOTP encryption key
KYC encryption key
PayoutProvider credential
MT5 account password
storage master credential

42. Secret Redaction

Config objects should support safe diagnostic output that redacts:

password
token
secret
private key
connection credential
wallet signing material

43. Config Logging

At startup log safe metadata:

APP_ENV
SERVICE_NAME
provider implementation names
feature-flag names/states if safe
config schema version

Never log secret values.

44. Database Config

Server applications requiring PostgreSQL may receive:

DATABASE_URL

45. Direct DB URL

If future infrastructure uses a pooler and certain locking/migration operations need direct DB access:

DIRECT_DATABASE_URL

may be introduced.

Do not add until infrastructure needs it.

46. Read Replica URL

Do not add/read from a separate:

READ_DATABASE_URL

at launch unless read replica actually exists.

Premature replica config creates complexity.

47. DB Pool Configuration

Potential:

DB_POOL_MAX
DB_POOL_IDLE_TIMEOUT_MS
DB_STATEMENT_TIMEOUT_MS

Set from capacity/testing, not arbitrary copied values.

48. Database Environment Safety

Production database validation should detect obvious unsafe configuration such as:

localhost in managed production where prohibited
database name containing "_test" where policy forbids

but do not rely solely on naming heuristics for security.

49. Test DB Safety Marker

Recommended explicit variable:

ALLOW_DESTRUCTIVE_TEST_DATABASE=true

only in test harness if destructive setup/teardown runs.

Test helper should refuse destructive DB reset outside:

APP_ENV=test

50. Redis Config

Services using Redis receive:

REDIS_URL

51. Redis Namespace

Test environment should use an isolated:

namespace/prefix
or dedicated Redis instance

52. Redis Key Prefix

Recommended per environment/service:

propfirm:v2:<env>:<service>:

Exact format may evolve.

53. Cross-Environment Redis Protection

Never let staging/test use production keyspace.

54. Redis Is Not Financial Truth

Config cannot turn Redis into a financial source of truth.

55. Service URLs

Recommended internal URLs:

API_INTERNAL_URL
ENGINE_INTERNAL_URL

only if current deployment topology requires HTTP/service transport.

Do not invent service URL where no network call exists.

56. Public Origins

Canonical browser origins:

WEB_ORIGIN
ADMIN_ORIGIN
SUPPORT_ORIGIN

57. Origin Validation

Parse as valid origins.

Reject malformed:

wildcard production origin
URL with unexpected path
unsupported scheme

when policy requires exact origins.

58. CORS Allowlist

Prefer typed list:

CORS_ALLOWED_ORIGINS

or derive from canonical origins.

Do not use:

*

for credentialed production requests.

59. Cookie Domain

If cookie domain config is needed:

COOKIE_DOMAIN

validate environment-specific domain.

Do not make local .localhost and production domain behavior identical by assumption.

60. Cookie Security

Production config must enforce:

Secure
HttpOnly
appropriate SameSite

as defined by Auth Security.

61. Admin 2FA Issuer

Use:

ADMIN_2FA_ISSUER

for TOTP issuer/label semantics.

62. Encryption Keys

Potential separate keys:

TOTP_ENCRYPTION_KEY
KYC_DATA_ENCRYPTION_KEY
SENSITIVE_PII_ENCRYPTION_KEY

Only if implemented with separate cryptographic domains.

63. Key Separation

Do not reuse one key for unrelated purposes such as:

JWT signing
KYC field encryption
TOTP encryption

64. Key Rotation

Secret/key configuration must support eventual rotation.

65. Rotation Principle

Rotation must not require invalidating/decrypting all historical data incorrectly.

Design:

key ID/version
active encryption/signing key
allowed previous verification/decryption keys

where applicable.

66. Key Rotation Is Not Env Rename

Rotation is a controlled security operation.

Document in runbook when implemented.

67. Provider Config Boundary

Provider-specific variables live with adapter config.

Examples:

PAYMENT_PROVIDER_API_KEY
PAYMENT_PROVIDER_WEBHOOK_SECRET

PAYOUT_PROVIDER_API_KEY

BIQUOTE_HUB_URL
BIQUOTE_BASE_URL
MARKET_DATA_SYMBOLS

# Optional future authenticated providers only; BiQuote public reads currently require no key.
MARKET_DATA_PROVIDER_USERNAME
MARKET_DATA_PROVIDER_PASSWORD

STORAGE_PROVIDER_ENDPOINT
STORAGE_PROVIDER_BUCKET

Actual names depend on selected provider.

68. Provider Discriminated Config

packages/config should validate based on provider selection.

Conceptually:

MARKET_DATA_PROVIDER=mock
→ no real provider credential required

MARKET_DATA_PROVIDER=biquote
→ BIQUOTE_HUB_URL and BIQUOTE_BASE_URL are validated URLs; no API key is currently required

69. Invalid Provider Combination

Startup fails when:

provider selected
+
required provider config missing

70. Unused Provider Secret

A service should not require credentials for a provider it does not use.

71. Market Data Providers

Canonical names/concepts:

MockMarketDataProvider
BiQuoteMarketDataProvider
CommercialFeedProvider
Mt5DwxMarketDataProvider (optional future)

Actual env enum may use normalized IDs such as:

mock
biquote

72. Production Mock Market Data Guard

Production must not accidentally start with:

MARKET_DATA_PROVIDER=mock

unless explicitly running an isolated non-real simulation deployment.

Default production policy:

reject

72.1 Day 30 Market-Data Configuration

Local/test defaults to `MARKET_DATA_PROVIDER=mock`. Staging and production must explicitly select a
provider; production rejects mock and selects `biquote` for the initial live path.

```text
MARKET_DATA_PROVIDER=biquote
BIQUOTE_HUB_URL=https://biquote.io/hubs/tick
BIQUOTE_BASE_URL=https://biquote.io
MARKET_DATA_SYMBOLS=EURUSD,GBPUSD,USDJPY,USDCHF,AUDUSD,USDCAD,NZDUSD,EURGBP,EURJPY,GBPJPY,EURCHF,EURCAD,EURAUD,GBPAUD,GBPCAD,GBPCHF,AUDJPY,AUDCAD,CADJPY,CHFJPY,XAUUSD,XAGUSD,US30,US500,NAS100,GER40,UK100,JP225,FRA40,AUS200
MARKET_DATA_STALE_FOREX_MS=30000
MARKET_DATA_STALE_METAL_MS=30000
MARKET_DATA_STALE_INDEX_MS=30000
MARKET_DATA_FUTURE_TOLERANCE_MS=5000
MARKET_DATA_INITIAL_RETRY_MS=1000
MARKET_DATA_MAX_RETRY_MS=30000
MARKET_DATA_MAX_SPREAD_BPS=100
MARKET_DATA_MAX_JUMP_BPS=1000
```

The URLs are non-secret. Do not add `BIQUOTE_API_KEY` unless the official contract changes.
The three staleness values are independently tunable operational configuration for FOREX, METAL and
INDEX symbols. All default to 30 seconds initially; production tuning is not a hardcoded business
rule. `MARKET_DATA_STALE_AFTER_MS` is not part of the Day 30 configuration contract.

73. MT5 Credentials

Optional future MT5 config may include:

bridge endpoint/path
account/login
password
server
protocol auth

No exact names until bridge is finalized.

74. MT5 Config Isolation

Only Engine/provider adapter receives MT5 credentials.

Not:

web
admin frontend
support frontend
worker unless explicitly needed

75. Payment Provider Config

Selected incoming provider: `PAYMENT_PROVIDER=plisio`

Environment definitions managed through packages/config:

PAYMENT_PROVIDER=plisio
PLISIO_BASE_URL=https://api.plisio.net/api/v1
PLISIO_API_KEY=               # server secret — PENDING
PLISIO_CALLBACK_URL=          # public HTTPS callback; adapter appends json=true
PLISIO_SUCCESS_URL=           # Trader payment-status route
PLISIO_FAILURE_URL=           # Trader payment-status route
PLISIO_SOURCE_CURRENCY=USD
PLISIO_EXPIRE_MINUTES=60
PLISIO_ALLOWED_PSYS_CIDS=     # optional comma-separated shop-enabled provider IDs
PLISIO_REQUEST_TIMEOUT_MS=10000

When PAYMENT_PROVIDER=mock (development / CI / unit testing):
PLISIO secret/URL variables are not required.

Security rules:
Never commit real credentials to Git, .env.example, README, docs, tests, frontend, or logs.
.env.example contains placeholders only.

76. Payment Environment Guard

Production:

live provider mode (`PAYMENT_PROVIDER=plisio` with validated credentials/shop approval)

Staging/test:

sandbox/mock (`PAYMENT_PROVIDER=mock`) or a separately controlled Plisio staging shop

where supported.

Validate to prevent staging from creating real payment addresses unexpectedly.

77. Payout Provider Config

Outgoing payout credentials are higher sensitivity.

Only the service/worker that executes authorized payouts receives them.

78. Payout Environment Guard

Automated tests must never have real payout credentials.

79. Email Provider

Possible implementations:

local sink
SMTP
commercial provider

80. Local Email Sink

Local/test should avoid sending to real customer email addresses.

81. Test Email Safety

Test environment may rewrite recipients to:

test inbox
sink
capture server

if email implementation needs delivery testing.

82. Storage Provider

Possible:

local filesystem adapter
object-storage emulator
GCS/S3-compatible provider

depending deployment.

83. KYC Storage Environment

Production KYC documents must never write to public/local development storage accidentally.

84. Storage Bucket Separation

Use separate buckets/containers per environment.

85. Economic Calendar Provider

Provider selected through typed config.

Mock/test provider should support deterministic fixtures.

86. Permanent Manual KYC Configuration

There is no KYC verification-provider selection or external KYC secret. Do not add
`KYC_PROVIDER`, vendor API keys, webhook secrets or provider endpoints. Existing internal
`KYC_DATA_ENCRYPTION_KEY` and `STORAGE_PROVIDER` configuration remain valid for encrypted structured
PII and private document objects.

87. Service-Specific Validation

Each service validates only configuration it needs.

88. Why Service-Specific

Avoid:

web process requiring DB password
Admin frontend requiring payment provider secret
Engine requiring email credentials

89. apps/web Config

May require:

APP_ENV
public API URL
public realtime URL if separate
public build/version
safe public feature flags

Must not require:

DATABASE_URL
JWT private key
provider secret

90. apps/admin Config

May require:

APP_ENV
Admin API public URL
Admin realtime URL
safe public build config

No server secret in client bundle.

91. apps/support Config

Same principle:

public Support API URL
public realtime URL
safe UI config

92. apps/api Config

Likely requires:

Database
Redis
Auth keys
cookie/CORS/origins
service URLs
Storage/KYC config
provider client configs needed by API

93. apps/engine Config

Likely requires:

Database
Redis if selected transport/coordination uses it
MarketDataProvider
Engine instance identity
market/trading provider config
internal transport config
logging/observability

94. Engine Does Not Need

Normally:

SMTP credentials
KYC document encryption key
marketing config
coupon UI config

unless a concrete responsibility changes.

95. apps/worker Config

Depends on worker queues.

May require:

Database
Redis/BullMQ
EmailProvider
StorageProvider
PaymentProvider polling
PayoutProvider
EconomicCalendarProvider

only for enabled job types.

96. Worker Capability Config

If one worker process handles multiple queues, validate all enabled worker capabilities.

If workers split later, validate per process role.

97. packages/config Structure

Recommended:

packages/config/
  src/
    base/
    schemas/
    services/
    providers/
    public/
    secrets/
    flags/
    index.ts

Exact filenames may evolve.

98. Base Schema

Common fields:

APP_ENV
NODE_ENV
SERVICE_NAME
LOG_LEVEL
APP_VERSION

99. Service Schemas

Examples:

webConfigSchema
adminConfigSchema
supportConfigSchema
apiConfigSchema
engineConfigSchema
workerConfigSchema

100. Provider Schemas

Examples:

marketDataProviderConfigSchema
paymentProviderConfigSchema
payoutProviderConfigSchema
emailProviderConfigSchema
storageProviderConfigSchema
economicCalendarProviderConfigSchema

101. Parsed Config Is Immutable

After startup:

Object.freeze / readonly typed object

or equivalent discipline.

Do not mutate environment-derived config at runtime.

102. One Parse Per Process

Parse once during bootstrap.

Do not repeatedly parse env on each request.

103. Startup Sequence

Recommended:

process starts
→ read raw environment
→ parse base config
→ parse service-specific config
→ parse selected-provider config
→ validate cross-field invariants
→ create typed config
→ initialize logging
→ initialize dependencies
→ health not-ready
→ run startup/reconciliation
→ ready

104. Config Validation Error

Startup error should name:

variable/config field
expected shape
service

without printing secret value.

105. Example Safe Error

Invalid configuration:
PAYOUT_PROVIDER_API_KEY is required when PAYOUT_PROVIDER=example

106. Unsafe Error

Do not print:

PAYOUT_PROVIDER_API_KEY="actual-secret"

107. Cross-Field Validation

Validate relationships.

Examples:

APP_ENV=production
→ secure cookie required

PAYMENT_PROVIDER=mock
+ APP_ENV=production
→ reject unless explicit simulation mode

WEB_ORIGIN must not equal ADMIN_ORIGIN if deployment intentionally isolates surfaces

PUBLIC API URL must be HTTPS in production where TLS terminates publicly

108. Environment-Provider Compatibility

Maintain explicit compatibility matrix.

Example conceptual:

Environment

Market

Payment

Payout

Email

Storage

local

Mock

Mock

Mock

Sink

Local

test

Mock

Mock

Mock

Sink

Test

staging

Mock/Sandbox

Sandbox

Sandbox

Staging

Staging

production

Approved Real

Approved Real

Approved Real

Production

Private Production

Exact provider names come later.

109. Local Recommended Ports

Recommended defaults from Architecture:

web       3000
admin     3001
support   3002
api       4000
engine    4100
Postgres  5433 host → 5432 container
Redis     6380 host → 6379 container

These may change if local port conflicts exist.

110. Local URLs

Recommended:

WEB_ORIGIN=http://localhost:3000
ADMIN_ORIGIN=http://localhost:3001
SUPPORT_ORIGIN=http://localhost:3002
API_PUBLIC_URL=http://localhost:4000

Only as local defaults.

111. Engine Local Port

4100 is needed only if Engine exposes an internal HTTP health/service endpoint.

Do not expose it publicly by default.

112. Database Local Port

Host:

5433

Container:

5432

113. Redis Local Port

Host:

6380

Container:

6379

114. Production Network Exposure

Production should not publicly expose:

PostgreSQL
Redis
Engine internal endpoint
MT5 bridge

115. Local Defaults

Safe local defaults may include:

MockMarketDataProvider
local PostgreSQL
local Redis
email sink
local filesystem/storage emulator
mock PaymentProvider
mock PayoutProvider
mock EconomicCalendarProvider

116. Local Secret Defaults

Safe development-only secrets may exist in explicitly local tooling.

Production may never reuse them.

117. Production Default Policy

For security-sensitive field:

no value
→ startup failure

rather than fake fallback.

118. Test Environment

Tests should be deterministic.

Use:

dedicated test DB
dedicated Redis namespace
mock providers
fixed broker/scenario clock where needed
controlled IDs
deterministic random seeds where randomness exists

119. Test Clock

Do not depend on real wall clock for:

broker midnight
Challenge expiry
staleness
session expiry
notification schedule

when deterministic tests can inject Clock.

120. Test Provider Clock

Mock Market Data/Payment providers should use injected test time where useful.

121. Test DB Lifecycle

Integration tests may:

create isolated schema/database
migrate
seed
run
destroy/reset

with strict environment guard.

122. Test Data

Never use copied real KYC/user/financial production records.

Use synthetic fixtures.

123. Staging Data

Prefer synthetic/staging-specific data.

Do not clone raw production KYC documents into staging.

124. Production Data Access

Production credentials should be available only to services/operators requiring them.

125. Mutable Product Configuration

Do not store mutable product rules only in environment variables.

126. Database/Admin-Managed Product Config

Examples:

Challenge product catalog
Challenge prices
symbol allowlist/denylist
symbol execution overrides
coupon configuration
competition configuration
affiliate payout threshold
affiliate overrides
news symbol mappings
transparency overrides
platform/country restrictions

127. Why Product Rules Are Not Env

Product rules need:

Admin management
audit
versioning
effective dates
historical snapshots
runtime visibility

Env is poor for this.

128. Business Config vs Infrastructure Config

Infrastructure:

DATABASE_URL
REDIS_URL
provider endpoint
service port

Product:

Challenge target
coupon
symbol enabled
competition rule
affiliate threshold

Keep separate.

129. Security Config vs Product Config

Security configuration such as:

JWT key material
cookie security
encryption key

belongs to secure runtime config.

Rate-limit policy may be typed runtime/security configuration or DB-managed policy depending operational needs.

130. Config Ownership

Each config value should have:

owner
source
type
scope
mutability
secret classification
validation
restart requirement
versioning requirement

131. Configuration Registry

Maintain a generated/documented registry.

Recommended columns:

Key
Description
Type
Required In
Default
Secret?
Public?
Restart?
Owner
Source

132. Rule Snapshots

When mutable product config affects active account behavior:

create immutable version/snapshot
assign snapshot
active account reads assigned version
future edits do not rewrite history

133. Snapshot Candidates

Examples:

Challenge rules
Funded mode rules
competition rules
symbol/execution config
commission override
spread/slippage config
affiliate commission rate
payout eligibility config where needed

134. Active Account Snapshot

An account should not dynamically fetch today's global rule for historically locked behavior.

135. New Config Version

Admin edit:

draft/change
→ validate
→ publish/activate version
→ future eligible entities use new version

Existing entities continue their assigned version unless authoritative rule explicitly supports migration.

136. No Retroactive Env Override

Do not create env like:

FORCE_DAILY_LOSS_PERCENT=3

that silently changes active Challenge accounts.

137. Product Config Cache

Runtime may cache database-managed product config.

Cache is:

versioned
refreshable
rebuildable

PostgreSQL remains durable source.

138. Config Cache Invalidation

Use:

version/event/poll

to reload safely.

Do not rely solely on process restart for frequently Admin-managed config.

139. Atomic Runtime Config Swap

Engine/API should observe:

old complete version
or
new complete version

never half-updated config.

140. Config Validation Before Activation

Admin-managed config must be validated before publication.

Examples:

spread markup doesn't invert market
competition end > start
coupon percentage valid
symbol mapping exists

141. Feature Flags

Feature flags are:

typed
centralized
named
owned
observable
temporary where possible

142. Feature Flag Purpose

Use for:

rollout
experimental UI
provider cutover
new endpoint exposure
new read-model rollout

143. Feature Flags Must Not Alter Locked Money Formulas

Forbidden:

FLAG_NEW_DAILY_LOSS_PERCENT
FLAG_NEW_SCALING_SPLIT
FLAG_IGNORE_PAYOUT_MINIMUM

unless Product explicitly changes business rules and snapshots/versioning are handled.

144. Feature Flag Scope

Possible:

environment
service
user cohort
internal-only

Do not add complex targeting engine at launch unless needed.

145. Feature Flag Default

Every flag declares a safe default.

146. Production Unknown Flag

Unknown/invalid flag value:

startup failure

or safe-disabled depending flag class.

Do not silently enable experimental feature.

147. Kill Switch

Emergency operational modes should use explicit system controls/config defined by Incident/System docs, not ad-hoc feature flags.

148. Config Change Classes

Three broad types:

Infrastructure Config
Product Business Config
Architecture Config

149. Infrastructure Config Change

Examples:

DATABASE_URL
Redis endpoint
service port
provider credential
secret rotation

Applied via deployment/secret/config management.

150. Product Business Config Change

Examples:

Challenge product
coupon
competition
symbol allowlist
affiliate threshold

Applied through Admin/domain workflow.

Audit/version where required.

151. Architecture Config Change

Examples:

new message broker
new Engine topology
new database
new provider architecture

Requires ADR when material.

152. Config Restart Policy

Each runtime config declares:

RESTART_REQUIRED
HOT_RELOADABLE
DATABASE_DYNAMIC

153. Restart-Required Examples

Usually:

DATABASE_URL
REDIS_URL
JWT private key active set depending implementation
provider credentials
service port

154. Hot-Reloadable Runtime Config

Only use when implementation supports safe atomic reload.

Examples may include:

log level
UI quote throttle
provider non-critical tuning

Do not assume hot reload exists.

155. Database Dynamic Config

Product configuration changed through Admin/database.

156. Runtime Config Version

Service may expose safe:

config schema version
deployment config revision/hash

for operations.

Do not expose secret values.

157. Config Drift

Detect when replicas expected to run same config revision differ.

158. Config Drift Metrics

Possible:

config_revision_mismatch
config_validation_failures_total
config_reload_failures_total

159. Config Health

Health should distinguish:

config parsed
dependencies reachable
service ready

160. Missing Runtime Secret

Process should:

fail startup

not repeatedly crash on first request requiring it.

161. Secret Manager

Production target should use GCP secret-management capability or deployment equivalent.

Exact service can be finalized in Deployment Infra.

162. Secret Injection

Prefer:

environment injection
mounted secret files
managed secret references

over hardcoded config files.

163. Secret Rotation Process

Conceptual:

provision new secret/key
→ deploy services able to accept new+old where necessary
→ switch active key
→ verify
→ revoke old

164. JWT Rotation

If asymmetric keys are used:

new private signing key
+
verification set includes old public key

during transition.

Exact TTL overlap follows Auth policy.

165. Encryption Key Rotation

Data-encryption key rotation may require:

key version tagging
lazy or batch re-encryption
old key retained for decrypt

until migrated.

166. Provider Credential Rotation

Rotate without changing provider business identity accidentally.

167. Secret Rotation Audit

Operationally log:

key identifier/version
actor/deployment
time

never secret.

168. Secret Expiry Alert

If provider/credential has expiry:

monitor expiration

before production failure.

169. Local Secret Handling

Developers should use individual/local non-production credentials.

Do not share production secrets through chat, Git, screenshots or docs.

170. Docker Compose

Local Compose should provide safe:

PostgreSQL
Redis
optional storage emulator
optional mail sink

171. Compose .env

Use local-only file ignored by Git.

172. Docker Build Args

Do not pass server secrets as build args that become image history/layers.

173. Container Runtime Secrets

Inject at container runtime.

174. Frontend Build Secrets

Never require backend secret to compile frontend.

175. CI Configuration

CI requires only:

test configuration
build configuration
deployment credentials for authorized stages

176. CI Secret Scope

Pull-request CI should not automatically receive high-value production secrets unless absolutely required and securely gated.

177. CI Test Provider

Use mock/sandbox.

178. Migration Job Config

Migration job requires:

database connection
APP_ENV
migration mode
logging

not unrelated provider credentials.

179. Migration Safety

Production migration command must verify:

APP_ENV=production
explicit production deployment context

and avoid destructive test helpers.

180. Seed Command Safety

Production:

generic development seed
→ forbidden

unless a specific audited bootstrap operation exists.

181. Admin Bootstrap

Initial SUPER_ADMIN provisioning is a sensitive one-time deployment workflow.

Do not keep permanent:

ADMIN_PASSWORD=changeme

default.

182. Admin Bootstrap Secret

If temporary bootstrap secret exists:

one-time
high entropy
rotated/removed after use
not committed

183. Service Identity

Internal services use infrastructure/service credentials.

Do not give workers a SUPER_ADMIN user JWT.

184. Service Identity Config

Future config may include:

service identity credential
mTLS certificate
internal token

depending chosen service-to-service auth.

185. Logging Config

Recommended:

LOG_LEVEL
LOG_FORMAT
SERVICE_NAME
APP_VERSION

186. Production Log Level

Do not enable verbose secret-bearing debug logs permanently.

Exact level is operational choice.

187. Observability Config

Potential:

OTEL_EXPORTER_ENDPOINT
SENTRY_DSN
METRICS_ENABLED
TRACING_ENABLED

only if selected tooling exists.

188. Observability Secret Classification

DSNs/tokens may be sensitive even if not equivalent to database credentials.

Classify appropriately.

189. No Phantom Integrations

Do not add env for:

Kafka
Elasticsearch
Twilio
Stripe

unless PropFirm V2 actually selects/uses them.

The launch architecture explicitly avoids premature Kafka and does not lock Stripe.

190. Config Deletion

When integration is removed:

remove schema
remove env docs
remove secrets
remove deployment references

Avoid stale config forever.

191. Deprecating Variables

Use controlled migration:

support old + new temporarily
warn
migrate deployments
remove old

for production-safe rename.

192. Alias Conflict

If both old/new variables exist with conflicting values:

startup failure

rather than arbitrary precedence.

193. Config Documentation Generation

Recommended to generate .env.example and registry docs from the same typed schema metadata where practical.

194. Required/Optional Semantics

Each field must explicitly be:

required
optional
defaulted
conditionally required

195. Empty String

Treat empty secret:

""

as missing.

196. Boolean Parsing

Accept only explicit values.

Avoid JavaScript truthiness where:

"false"

becomes true.

197. Integer Parsing

Validate:

finite integer
range
unit

198. Duration Values

Prefer explicit unit in name:

*_MS
*_SECONDS
*_MINUTES

or structured duration parser.

Avoid ambiguous:

TIMEOUT=60

199. Byte Limits

Prefer:

MAX_UPLOAD_BYTES

or parsed human-readable type with documented units.

200. URLs

Parse with URL validation.

201. Origin vs URL

Origin must have:

scheme
host
optional port
no path

202. Enum Validation

Provider/environment/log-level values use typed enums.

Unknown value fails validation.

203. CSV/List Config

If environment variable represents list:

ALLOWED_ORIGINS

parse carefully.

Reject accidental empty members/invalid values.

204. JSON-in-Env

Avoid large JSON business configuration in environment variables.

Use database/config files where appropriate.

205. Base64 Secrets

If deployment provides base64-encoded key material:

validate decode
validate key type/length

Do not assume any string is valid key.

206. Multiline Private Keys

Support secure representation through:

mounted file
secret manager
escaped multiline env

depending deployment.

207. Key Files

If key file path is configured:

validate readable
correct permissions
expected format

208. File Permissions

Sensitive mounted secrets should be readable only by service identity where possible.

209. Public Runtime Config Endpoint

If frontend needs runtime config independent of build:

GET /public-config

or static runtime file may be used.

Must return only allowlisted safe fields.

210. Do Not Return Server Config Object

Never expose entire parsed config.

211. Runtime Public Config Cache

Can be cached because it contains no secrets.

212. Environment Banner

Staging/Admin UI may visibly label:

STAGING

to reduce operator mistakes.

213. Production Banner

Do not rely solely on color.

If Admin has environment indicator, include explicit text.

214. Provider Mode Indicator

Admin System Health may show:

Mock
Sandbox
Live

for provider mode.

215. Dangerous Mismatch Alert

Examples:

APP_ENV=staging + payout provider mode=live
APP_ENV=production + market provider=mock

should fail startup or require explicit extraordinary simulation configuration.

216. Config Change Audit

Infrastructure secret/config changes are audited through deployment/cloud tooling.

Product config changes are audited in application Admin audit.

217. Config Change Correlation

Deployment should record:

release version
config revision
deployment ID

218. Config Rollback

Infrastructure config rollback should restore a known prior safe revision.

219. Product Config Rollback

Do not delete new product version.

Create/activate a new version equivalent to previous configuration where history/audit requires.

220. Rule Version IDs

Use immutable IDs.

Active account references ID, not mutable global row.

221. Effective Dates

If product config supports scheduled activation:

effectiveAt

must use authoritative server time.

222. Scheduling Timezone

Store scheduled instant in UTC.

If rule is based on broker day, preserve broker timezone semantics separately.

223. Environment Timezone

Application processes should generally run in:

UTC

unless a provider/runtime requirement explicitly differs.

224. Broker Time

Broker clock configuration is separate from OS timezone.

Do not change container timezone to implement broker midnight.

225. Locale

Server business logic should not depend on machine locale.

226. Decimal Locale

Never parse:

"1,23"

based on server locale for authoritative money.

API/config decimals use canonical format.

227. Product Pricing Config

Challenge price catalog belongs in database/domain.

Do not define one env per account size.

228. Challenge Rule Config

Targets/risk rules are authoritative business config/snapshots.

Not scattered env constants.

229. Affiliate Tier Config

Canonical affiliate tiers are business rules.

Do not redefine them independently through runtime env.

230. Affiliate Payout Threshold

Admin-configurable.

Not a fixed environment constant unless implementation uses env only as initial seed—which should then be migrated to DB-managed config.

231. Payout SLA

Admin-configurable business setting.

Not hardcoded env-only product rule.

232. USDT Networks

Provider/Admin configuration.

Do not hardcode network globally in environment document.

233. Stale Feed Threshold

Market Data operational config.

Exact value TBD.

It may live in typed runtime/provider config if appropriate.

234. Rate Limits

Auth Security defines configurable policy/defaults.

Do not invent new values here.

This document defines how they are loaded/validated, not their business/security numbers.

235. Session Lifetimes

Auth Security owns exact session/JWT TTL policy.

Do not create conflicting defaults here.

236. File Upload Limits

KYC/Support/Storage owns exact limits.

Config schema validates whichever implementation-approved value is selected.

237. UI Quote Throttle

Realtime/Market Data currently recommends:

4–10 updates/sec

for actively changing subscribed symbols.

Exact configured value within policy is implementation/runtime config.

238. Config Units for Quote Throttle

Prefer one clear representation:

UI_QUOTE_BROADCAST_HZ

or:

UI_QUOTE_BROADCAST_INTERVAL_MS

not both unless cross-validated.

239. Service Ports

Each service may have:

PORT

because each process validates its own value.

Avoid global variable collisions in a single env file when running multiple processes outside Compose.

240. Service-Specific Port Names

For monorepo root tooling, optional:

WEB_PORT
ADMIN_PORT
SUPPORT_PORT
API_PORT
ENGINE_PORT

can feed process-specific PORT.

Do not require both styles at runtime.

241. Environment Config Example — Local

Illustrative only:

APP_ENV=local
NODE_ENV=development

WEB_PORT=3000
ADMIN_PORT=3001
SUPPORT_PORT=3002
API_PORT=4000
ENGINE_PORT=4100

DATABASE_URL=postgresql://...@localhost:5433/...
REDIS_URL=redis://localhost:6380

MARKET_DATA_PROVIDER=mock
PAYMENT_PROVIDER=mock
PAYOUT_PROVIDER=mock
EMAIL_PROVIDER=local
STORAGE_PROVIDER=local
ECONOMIC_CALENDAR_PROVIDER=mock

# Resend Email Configuration (Production / Staging Placeholders)
# EMAIL_PROVIDER=RESEND
# RESEND_API_KEY=
# RESEND_WEBHOOK_SECRET=
# RESEND_FROM_EMAIL=
# RESEND_FROM_NAME=

Placeholders omitted intentionally.

242. Do Not Copy Local Example to Production

Production needs real:

hosts
secrets
TLS
provider mode
storage
security

from deployment tooling.

243. Environment Config Example — Test

Conceptual:

APP_ENV=test
NODE_ENV=test
DATABASE_URL=<dedicated-test-db>
REDIS_URL=<dedicated-test-redis>
MARKET_DATA_PROVIDER=mock
PAYMENT_PROVIDER=mock
PAYOUT_PROVIDER=mock
EMAIL_PROVIDER=test
STORAGE_PROVIDER=test

244. Staging Provider Selection

Prefer provider sandbox where available.

If real market data is required in staging:

read-only/non-real account context

must prevent real financial/trading side effects.

245. Production Provider Selection

Only approved production implementations.

No fallback from failed real provider to mock.

246. Provider Fallback

If a provider fails:

service degrades/fails closed

according to provider/domain policy.

Never silently switch to mock.

247. Feature Flag in Production

Experimental feature disabled by default unless rollout explicitly enables it.

248. Feature Flag Audit

If Admin can change runtime feature flag through DB/control plane:

audit

the change.

249. Secret Exposure Test

Build frontend and scan bundle for:

DATABASE_URL fragments
provider secret names/values
JWT private key marker
MT5 credentials
KYC encryption key

250. Config Schema Tests

Test every required variable.

251. Missing Required Config Test

For each service:

remove required field
→ startup validation fails

252. Invalid Enum Test

PAYMENT_PROVIDER=banana
→ fail

253. Invalid URL Test

DATABASE_URL=not-a-url
→ fail

254. Invalid Boolean Test

FEATURE_X=banana
→ fail

255. Empty Secret Test

SECRET=""
→ fail

256. Environment Guard Tests

production + mock payout
staging + production payout credential
test + production DB
production + insecure cookie

must fail where rule can be reliably asserted.

257. Service Isolation Tests

Verify:

web config loads without DB secret
engine config loads without SMTP secret
worker email-only mode loads without market credentials

where architecture supports it.

258. Public Config Tests

Ensure only allowlisted keys become public.

259. Frontend Bundle Test

Automated CI can scan compiled frontend artifacts for known secret variable values in test fixture.

260. Product Config Snapshot Tests

create rule version A
assign active account
publish rule version B
account still references A
new account receives B

261. Config Cache Tests

new version published
cache refreshes
atomic swap
no half-state

262. Feature Flag Tests

default
enabled
disabled
unknown value
production safe default

263. Key Rotation Tests

Where implemented:

old token/data valid during overlap
new data uses active key
old key revoked after migration/window

264. Provider Conditional Config Tests

For each provider enum:

required credentials present
missing credential fails
unrelated credential not required

265. Config Reload Test

Only for hot-reloadable settings.

Verify:

invalid new config rejected
old config remains active
valid config swaps atomically

266. Deployment Smoke Test

After deployment verify safe:

APP_ENV
service name
config revision
provider mode
origins
health

without printing secrets.

267. Production Startup Acceptance

Production service must not become ready until required config validates.

268. Observability

Recommended metrics:

config_validation_failures_total
config_reload_success_total
config_reload_failures_total
config_revision_info
secret_rotation_due_total
provider_mode_mismatch_total

269. Avoid High-Cardinality Config Metrics

Do not expose:

URLs with credentials
secret IDs if sensitive
raw config JSON

270. Startup Log

Example safe:

service=api
appEnv=production
version=...
marketProvider=commercial
paymentProvider=...
configSchemaVersion=...

271. Health Endpoint

Detailed protected health may show:

config valid
provider mode
dependency configured

No secret values.

272. Admin System Config View

SUPER_ADMIN may see safe operational configuration such as:

environment
deployment version
provider names/modes
feature flags
config revision
public origins
business config versions

273. Admin Must Not See Raw Secrets

Even SUPER_ADMIN UI should not display:

private keys
provider API keys
DB password
TOTP encryption key
MT5 password

274. Secret Change Through Admin UI

Not a launch requirement.

Prefer infrastructure secret manager/deployment workflow.

275. Product Config Admin UI

Admin can manage application business settings through explicit domain screens, not raw env editor.

276. No Generic Config KV Editor

Avoid production UI:

key = arbitrary string
value = arbitrary JSON

for sensitive business rules.

Use typed settings.

277. Config Audit

Product config update stores:

before
after
actor
reason
version
effective time

where material.

278. Configuration Backup

Database-managed product configuration is included in DB backups.

Infrastructure/secrets backup follows cloud/secret-management policy.

279. Secrets in Database Backup

Do not duplicate provider/master secrets into application DB merely for convenience.

280. Disaster Recovery

Recovery requires reconstructing:

infrastructure config
secret versions
provider configuration
database

from managed sources.

281. Config Drift After Restore

After DB restore:

current runtime config
↔ restored product config versions

must be reconciled before critical operations where necessary.

282. Environment Promotion

Do not "promote" database rows from staging to production wholesale.

Deploy code/config schema, then create approved production configuration.

283. Provider Sandbox IDs

Never assume sandbox provider IDs/references are valid in production.

284. Secret Naming Convention

Recommended:

<DOMAIN>_<PROVIDER?>_<PURPOSE>

Examples:

PAYOUT_PROVIDER_API_KEY
MARKET_DATA_BRIDGE_TOKEN
KYC_DATA_ENCRYPTION_KEY

285. Avoid Ambiguous Names

Avoid:

SECRET
KEY
TOKEN
URL

without domain context.

286. Config Naming Convention

Use uppercase snake case for environment variable names.

Typed application config uses camelCase/nested objects.

287. Dependent Units in Names

Examples:

SOCKET_REVALIDATE_INTERVAL_MS
SESSION_IDLE_TIMEOUT_MINUTES

if values are ever configured there.

288. No Password in URL Logs

Connection URL may contain password.

Redaction must sanitize it.

289. Database URL Parsing

Use trusted parser/provider.

Diagnostic rendering strips credentials.

290. Provider URL Validation

Production provider endpoint should use:

https/wss

where protocol supports secure transport.

291. Internal HTTP

Private/internal HTTP may be allowed inside protected network according to deployment design.

Do not assume public exposure.

292. TLS Termination

Whether TLS terminates at Nginx/load balancer/service belongs to Deployment Infra.

Public origin still uses HTTPS in production.

293. Proxy Trust

If behind reverse proxy, configure:

TRUST_PROXY

or equivalent carefully.

Do not blindly trust all forwarded headers.

294. Rate-Limit IP Integrity

Proxy configuration must preserve trustworthy client IP semantics used by rate limits/security.

295. Environment-Specific Logging

Test/local may use human-readable logs.

Production should use structured logs.

Exact format config belongs to Observability.

296. Development Error Detail

Detailed stack traces may be enabled locally.

Never expose them through production API responses.

297. Source Maps

Production source-map handling must not expose private source publicly unintentionally.

298. Debug Endpoints

Debug/admin-only endpoints disabled or protected in production.

299. Mock Provider Controls

Controls for injecting:

ticks
payment confirmation
payout success
KYC outcome

must be unavailable to normal production users.

300. Simulation Mode

If a production-like simulation environment exists later, give it a separate explicit mode/environment.

Do not overload real production.

301. Maintenance Mode

Platform maintenance/trading-disabled modes are dynamic system state, not necessarily env vars.

Use Admin/system controls where required by Incident docs.

302. Emergency Flags

Emergency:

TRADING_DISABLED

should be durable/admin/system control if it must change without deployment.

Do not force operator to redeploy just to halt trading.

303. Config Ownership Matrix

Recommended ownership:

Deployment/Infra
→ service URLs, ports, DB/Redis, secrets

Security
→ JWT/cookies/encryption/rate-limit policies

Provider Integration
→ provider selection/credentials

Product/Admin
→ Challenge/competition/coupon/affiliate/product config

Trading/Market Data
→ symbol/provider/execution operational config

Realtime
→ quote throttle/socket operational config

Observability
→ log/metrics/tracing config

304. Source of Truth Matrix

Environment variable / secret manager
→ deployment/runtime secrets

PostgreSQL product config
→ mutable business rules

Rule snapshots
→ historical active-account rules

Code constants
→ true compile-time invariants only

305. Code Constant Rule

Only use hardcoded constant when it is genuinely:

structural
protocol-level
non-environmental
non-product-mutable

306. No Magic Numbers

Operational thresholds should have named config/domain constant source.

307. Config Review

Every new env variable should answer:

Why is this environment-specific?
Which service needs it?
Is it secret?
Is it public?
Is it product config instead?
What is the safe default?
Does changing it require restart?
How is it tested?

308. ADR Trigger

Create ADR when configuration introduces material architecture behavior such as:

switching database topology
new message broker
new provider failover strategy
new secret management model
new Engine ownership strategy

309. Documentation Sync

When adding/removing config:

schema
.env.example
deployment config
service docs
provider docs
tests

update together.

310. Config Changelog

Material config changes should appear in CHANGELOG/deployment notes where operationally important.

311. Runtime Compatibility

Rolling deployment requires old/new versions to tolerate config during transition.

312. Config Schema Migration

For renamed/changed field:

introduce compatibility
deploy
migrate secret/config
verify
remove old support

313. Product Config Schema Migration

Database-managed config follows database migration/versioning rules.

314. Invalid Existing Product Config

New code must fail activation/use safely rather than silently reinterpret old incompatible JSON.

315. JSONB Config Version

If product/provider config uses JSONB:

schemaVersion

recommended.

316. Config Validation at Read

Persisted product config should be validated when loaded/activated.

317. Startup Readiness

Service readiness requires:

config valid
required dependencies initialized
startup reconciliation complete where applicable

318. Config Valid but Dependency Down

Differentiate:

CONFIG_VALID
DEPENDENCY_UNAVAILABLE

for diagnostics.

319. Missing Optional Dependency

If capability disabled, missing config is okay only when schema explicitly makes it conditional.

320. Capability Flags vs Provider Config

Permanent manual KYC is not a capability/provider-selection combination. No KYC verification
provider variable or external KYC API secret exists; the API validates only the approved internal
encryption and private-storage configuration it actually consumes.

321. Unsupported Combination

Startup must reject incompatible combinations.

Example conceptual:

PAYOUT_PROVIDER=none
+
ENABLE_REAL_PAYOUTS=true

322. Payment/Payout Provider Separation

Do not assume one provider config serves both incoming and outgoing flows.

Use separate provider selections if architecture does.

323. Storage Credentials Scope

KYC/storage worker/API can receive storage credentials.

Trading Engine should not.

324. Email Credentials Scope

Email worker receives SMTP/provider credential.

Frontend does not.

325. Economic Calendar Scope

Worker/API/Risk-related synchronization service may need calendar provider credentials.

Frontend gets normalized calendar data only.

326. Environment Safety Acceptance Criteria

Complete when:

local, test, staging, production are explicit;

tests cannot target production providers/data;

production mock provider is guarded;

environments use isolated DB/Redis/storage;

staging does not accidentally send real payouts.

327. Config Package Acceptance Criteria

Complete when:

all raw env reads are centralized;

schemas are typed;

service-specific loaders exist;

invalid config fails startup;

conditional provider config is validated;

parsed config is read-only.

328. Secret Acceptance Criteria

Complete when:

secrets are never committed;

public bundle is allowlisted;

frontend has no server secrets;

logs redact secrets;

provider credentials are service-scoped;

rotation strategy exists for critical keys.

329. Product Config Acceptance Criteria

Complete when:

mutable business config is DB/Admin managed;

changes are audited;

historical accounts use rule snapshots;

future config versions do not rewrite historical behavior;

cache reload is version-aware.

330. Feature Flag Acceptance Criteria

Complete when:

flags are typed;

safe defaults exist;

unknown values fail/disable safely;

financial formulas are not silently flag-controlled;

temporary flags have ownership/removal plan.

331. Service Config Acceptance Criteria

Complete when:

web/admin/support only receive public frontend config;

API validates server/security config;

Engine validates market/trading config;

Worker validates only enabled capabilities;

unnecessary secrets are not injected.

332. Local/Test Acceptance Criteria

Complete when:

local ports follow recommended defaults unless overridden;

local providers are safe mocks/emulators;

tests use deterministic clock/providers;

test database teardown is environment-guarded;

no production user data is used.

333. Production Acceptance Criteria

Complete when:

critical secrets have no insecure defaults;

public URLs/origins are valid;

secure cookie rules are enforced;

approved providers are selected;

production startup fails on mock/unsafe combinations;

DB/Redis/internal services are not publicly exposed by default.

334. Config Change Acceptance Criteria

Complete when:

infrastructure change goes through deployment;

business change goes through Admin/domain;

architecture change uses ADR when material;

restart/hot-reload semantics are known;

change is observable/auditable.

335. Testing Acceptance Criteria

Complete when tests cover:

missing config;

invalid config;

empty secrets;

enum parsing;

public/secret leakage;

service isolation;

provider conditional requirements;

environment guards;

rule snapshot stability;

key rotation where implemented.

336. Explicit Non-Goals

Do not introduce without need:

remote dynamic config platform
generic Admin env editor
Vault/Kubernetes requirement
Kafka config
Elasticsearch config
production mock provider fallback
one universal secret for all security surfaces
one env variable per product rule
hot reload for every setting
frontend access to internal service URLs

337. Explicit TBD Values

The original baseline correctly leaves these unset here:

session lifetimes
rate-limit values
stale-feed threshold
USDT networks
provider URLs
affiliate payout threshold
file-size caps

Some of these may now have recommended defaults in their owning specialized documents.

This document does not duplicate or override those values.

338. Additional TBD Values

Also provider/implementation dependent:

exact PaymentProvider
exact PayoutProvider
exact commercial MarketDataProvider
exact MT5 bridge endpoint/protocol config
exact secret-manager implementation
exact socket payload/subscription limits
exact DB pool sizing
exact Redis pool sizing
exact provider retry intervals
exact observability exporters
exact hot-reload settings

339. AI / Codex Rule — No Raw Env Reads

Do not add:

process.env.X

inside business/domain modules.

Add typed config field to packages/config.

340. AI / Codex Rule — No Secret in Frontend

Never fix a frontend integration by exposing server credential as:

NEXT_PUBLIC_*

341. AI / Codex Rule — No Product Rules in Env

Do not implement:

DAILY_LOSS_PERCENT
SCALING_SPLIT
CHALLENGE_TARGET

as unversioned env-only mutable rules.

342. AI / Codex Rule — No Fake Production Defaults

Missing production secret:

fail startup

Do not generate or fall back to:

dev-secret
changeme
localhost
mock

silently.

343. AI / Codex Rule — Service Least Privilege

Do not inject:

DB/provider/JWT/private secrets

into a service that does not need them.

344. AI / Codex Rule — No Provider Guessing

If provider is not selected:

keep interface/config enum
mark credential fields TBD

Do not invent URLs or network values.

345. AI / Codex Rule — Respect Owning Docs

Exact:

session TTL
rate limit
staleness
upload size
USDT network

belongs to its owning spec.

Do not create conflicting value here.

346. AI / Codex Rule — Snapshot Business Config

When a mutable rule affects active historical behavior:

version
snapshot
assign

rather than reading current global config forever.

347. AI / Codex Rule — Environment Guard

Any destructive/test-only behavior must explicitly verify:

APP_ENV=test/local

as appropriate.

348. AI / Codex Rule — No Production Mock Fallback

Provider failure:

degrade/fail closed/reconcile

Never:

switch to mock

in real production.

349. Final Environment Principle

The safe configuration path is:

deployment environment / secret manager
→ packages/config
→ typed service-specific schema
→ startup validation
→ immutable runtime config object
→ service

The safe mutable product-config path is:

SUPER_ADMIN/domain action
→ validate
→ version
→ audit
→ database
→ cache/read
→ rule snapshot where required

Never:

random process.env read
→ business behavior

Never:

secret
→ frontend bundle

Never:

production missing config
→ insecure development fallback

PropFirm V2 configuration must remain:

typed
centralized
least-privilege
environment-isolated
secret-safe
version-aware
fail-fast
testable
observable

When a value is not yet defined:

leave it TBD
define it in the owning implementation/provider document
validate it centrally once selected

## Authentication runtime configuration

The API configuration schema now centrally validates explicit CORS origins and proxy hops; distinct
Trader/Admin signing secrets and audiences; access, session, Admin idle/pre-auth/reauth, verification,
and reset TTLs; cookie security and CSRF name; Argon2id parameters; Admin active-session limit;
TOTP period/drift; rate limits; and a 32-byte Admin TOTP encryption key. Production rejects local
placeholder signing/encryption secrets and `COOKIE_SECURE=false`. JWT and TOTP key material must be
canonical base64; decoded JWT keys are at least 32 bytes, the AES-256-GCM key is exactly 32 bytes,
and obvious repeated-byte/all-zero keys are rejected. Trader/Admin signing keys and audiences must
both be distinct.

Day 24 adds `SUPPORT_JWT_SECRET`, `SUPPORT_JWT_AUDIENCE`, `SUPPORT_ACCESS_TTL_SECONDS` and
`SUPPORT_SESSION_TTL_SECONDS`. All three human-surface signing keys and audiences must be pairwise
distinct, and production rejects the local Support placeholder. `BROKER_TIME_ZONE` is an explicit
IANA timezone in production; local/test use UTC only when it is omitted.

## Day 29 Engine runtime configuration

The selected launch implementation adds only `ENGINE_INSTANCE_ID` and
`ENGINE_OWNERSHIP_MODE=SINGLE` to the existing Engine infrastructure configuration. Local/test may
use `engine-local`; production must supply an explicit non-placeholder instance identity. Any other
ownership mode is rejected because sharding, leases, standby promotion and fencing are not
implemented. Configuration is parsed once and remains immutable.
