18 — Coding Standards

Current product/risk authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). New sales have one evaluation; retained multi-phase and scalping-hold examples describe historical contracts only.

Project: PropFirm V2
Status: Canonical implementation, code-review and AI-development standard
Language: Strict TypeScript
Package Manager: pnpm
Monorepo: Turborepo
Backend: NestJS modular monolith
Trading/Risk Engine: Plain TypeScript Node.js service
Frontend: Next.js / React
Database: PostgreSQL + Drizzle, with pg / explicit SQL for critical paths
Validation: Zod
Money: Decimal.js / domain value objects
Logging: Pino
Testing: Vitest, Supertest, React Testing Library, Playwright, k6/Artillery
Primary Principle: Code must express business intent, preserve domain boundaries, make unsafe states difficult to represent, and remain easy for humans and AI agents to audit.
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → specialized domain docs → 18-CODING-STANDARDS.md → implementation
Related Docs: 02-ARCHITECTURE.md, 03-DOMAIN-MODEL.md, 05-DATABASE-DESIGN.md, 06-API-CONTRACTS.md, 07-AUTH-SECURITY.md, 08-RBAC-PERMISSIONS.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 17-DESIGN-SYSTEM.md, 19-REPOSITORY-MAP.md, 20-TESTING-STRATEGY.md, 21-ERROR-HANDLING.md, 22-OBSERVABILITY.md, 24-ENVIRONMENT-CONFIG.md, 25-REALTIME-EVENTS.md, 26-DATA-INTEGRITY.md, 27-LEDGER-FINANCIAL-MODEL.md, 31-PROVIDER-INTEGRATIONS.md, AI-INSTRUCTIONS.md

1. Purpose

This document defines how PropFirm V2 code should be:

structured
typed
named
validated
tested
logged
reviewed
committed
migrated
secured
maintained
changed by AI agents

The goal is not stylistic uniformity for its own sake.

The goal is to reduce:

financial bugs
trading/risk bugs
security bugs
hidden coupling
race conditions
unsafe retries
schema drift
provider leakage
frontend business-rule duplication
AI-generated architecture drift

2. Coding Principles

Every important implementation decision should optimize for:

correctness
clarity
explicitness
testability
determinism
auditability
security
maintainability
failure safety

3. Readability Over Cleverness

Prefer code that is obvious to the next engineer.

Avoid:

clever type tricks
deep functional pipelines
dense one-liners
magic reflection
hidden mutation
implicit side effects

when a clearer approach exists.

4. Business Intent in Code

Good:

await payoutApproval.approve({
  payoutId,
  approvedAmount,
  actor,
  reason,
});

Bad:

await db.update(payouts).set({
  status: "APPROVED",
  amount: x,
});

from arbitrary controller/helper code.

5. Explicit State Transitions

Business lifecycle changes should go through:

domain method
application use case
authorized state transition

not unrestricted updates.

6. No Hidden Business Rules

Do not embed authoritative rules in:

React component
SQL trigger
CSS
cron expression
provider adapter
frontend helper
random utility

unless the owning architecture explicitly assigns that responsibility.

7. Documentation Before Implementation

Before implementing a feature:

identify owning spec
identify relevant rule IDs
identify API contract
identify DB invariants
identify error codes
identify security/permission requirements

8. Conflict Handling

If requested implementation conflicts with authoritative docs:

stop
→ identify conflict
→ cite both rules
→ request/update authority
→ do not silently choose one

9. Strict TypeScript

Enable strictness.

Recommended base:

{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true
  }
}

10. TypeScript Option Changes

Compiler options may evolve with toolchain compatibility.

Do not weaken strictness merely to make errors disappear.

11. strict: true

Mandatory direction.

Includes:

strictNullChecks
strictFunctionTypes
strictBindCallApply
strictPropertyInitialization
noImplicitAny
useUnknownInCatchVariables

depending TypeScript defaults/version.

12. noUncheckedIndexedAccess

Preferred.

Index access should acknowledge possible absence.

Bad:

const first = items[0];
first.id;

Good:

const first = items[0];

if (!first) {
  return [];
}

return first.id;

13. exactOptionalPropertyTypes

Preferred.

Distinguish:

property absent

from:

property explicitly undefined

where APIs/domain types require it.

14. noImplicitOverride

Preferred.

Subclass override must be explicit.

15. Additional Recommended TypeScript Options

Evaluate:

{
  "noFallthroughCasesInSwitch": true,
  "noImplicitReturns": true,
  "noUnusedLocals": true,
  "noUnusedParameters": true,
  "forceConsistentCasingInFileNames": true
}

Use repo tooling consistently.

16. No Casual any

Avoid:

any

17. External Unknown Data

Correct flow:

unknown
→ runtime validation
→ normalized typed object

18. Example — Provider Payload

Bad:

const payload: any = providerResponse;
return payload.amount;

Good:

const result = ProviderPaymentSchema.safeParse(providerResponse);

if (!result.success) {
  throw new ProviderInvalidResponseError();
}

return normalizePayment(result.data);

19. Deliberate any

If genuinely necessary:

comment why
scope narrowly
review explicitly
remove when possible

20. No as any

Forbidden as a casual escape hatch.

21. Avoid Unsafe Type Assertions

Bad:

const payout = value as Payout;

unless runtime guarantees are already established.

22. Type Assertions

Use only when:

runtime guarantee exists
TypeScript cannot express it
the assertion remains local

Document why if non-obvious.

23. Prefer satisfies

Use:

const config = {
  ...
} satisfies SomeConfig;

when it preserves inference and validates shape.

24. Prefer Narrowing

Use:

typeof
in
discriminated unions
Zod
custom type guards

before assertions.

25. unknown in Catch

Treat caught values as unknown.

Example:

try {
  ...
} catch (error: unknown) {
  throw mapUnknownError(error);
}

26. Exhaustive Switches

For discriminated unions/state machines:

switch (state.kind) {
  case "ACTIVE":
    ...
    break;
  case "FAILED":
    ...
    break;
  default:
    assertNever(state);
}

27. assertNever

Recommended helper:

export function assertNever(value: never): never {
  throw new Error(`Unexpected value: ${String(value)}`);
}

Do not expose raw value to external error responses.

28. String Unions vs Enums

Prefer:

type PayoutStatus =
  | "REQUESTED"
  | "UNDER_REVIEW"
  | "APPROVED"
  | "PROCESSING"
  | "PAID"
  | "REJECTED"
  | "CANCELLED";

unless runtime enum behavior gives real benefit.

29. No Arbitrary Status String

Do not accept:

status: string

for domain lifecycle.

30. Branded IDs

Use branded/string types where helpful.

Example:

type Brand<T, TBrand extends string> = T & {
  readonly __brand: TBrand;
};

type UserId = Brand<string, "UserId">;
type TradingAccountId = Brand<string, "TradingAccountId">;
type PayoutId = Brand<string, "PayoutId">;

31. ID Separation

Do not interchange:

UserId
TradingAccountId
PayoutId
PaymentId
ChallengeId

even though all are strings at runtime.

32. Public Display IDs Are Different Types

Internal PK:

TradingAccountId

Public display:

TradingAccountDisplayId

Do not confuse them.

33. Public ID Formatting

Central service/value object.

Formats currently include:

#000000001
1S000001
2S1P000001
2S2P000001
3S1P000001
3S2P000001
3S3P000001
F0000001
2S1P000001-R1

34. No Manual ID Concatenation

Forbidden:

const id = `${model}${phase}P${seq}`;

across multiple controllers/services.

Use one formatter.

35. Internal ID Generation

Prefer opaque stable IDs:

UUIDv7 or equivalent

according to Database Design.

36. No MAX()+1

Never allocate public sequence IDs with:

SELECT MAX(display_number) + 1

Use sequence/allocator.

37. File Naming

Default:

kebab-case.ts
kebab-case.tsx

38. Type/Class Naming

Use:

PascalCase

39. Function/Variable Naming

Use:

camelCase

40. Constants

Use:

UPPER_SNAKE_CASE

for true constants.

41. Boolean Naming

Prefer:

isActive
hasOpenPositions
canRequestPayout
shouldRetry
wasReconciled

42. Avoid Negative Boolean Names

Prefer:

isEnabled

instead of:

isNotDisabled

43. Collection Naming

Plural:

orders
positions
payouts

44. Function Naming

Verb-oriented:

calculateDailyFloor
approvePayout
loadTradingAccount
reconcileProviderPayment

45. Domain Event Files

Pattern:

payout-paid.event.ts
challenge-failed.event.ts
position-opened.event.ts

46. Commands

Recommended:

place-order.command.ts
approve-payout.command.ts

where command types are useful.

47. Queries

Recommended:

get-account-summary.query.ts
list-payouts.query.ts

where query abstraction is used.

48. Use Case Naming

Prefer specific names:

ApprovePayout
RequestPayout
ConfirmPayment
CreateChallengeFromPayment
ReconcilePayoutProvider

Avoid:

PayoutService
TradingService
AdminService

for huge mixed responsibilities.

49. File Size Guidance

Preferred:

50–250 lines

50. Review Zone

250–400 lines

Ask:

is more than one responsibility present?

51. Usually Split

>400 lines

unless the file is a justified:

generated contract
schema registry
large declarative mapping

52. File Size Is Guidance

Do not split a cohesive 420-line state machine into bad micro-files solely to satisfy a number.

Responsibility matters more than line count.

53. Giant Files Are Smell

Examples:

1500-line page component
1200-line Nest service
900-line provider adapter
700-line repository

require review.

54. Module Boundaries

Dependency direction:

presentation
→ application
→ domain
← infrastructure

55. Domain Layer

Owns:

entities
value objects
domain policies
state transitions
domain errors
domain events

56. Domain Must Be Framework-Independent

Domain cannot import:

NestJS
Drizzle
pg
Redis
Socket.IO
BullMQ
Next.js
React
provider SDKs
cloud SDKs

57. Application Layer

Owns:

use cases
transaction orchestration
repository ports
provider ports
authorization context
idempotency orchestration
outbox scheduling

58. Infrastructure Layer

Owns implementations:

PostgreSQL repositories
Drizzle mappings
Redis
BullMQ
Socket.IO
provider SDK adapters
object storage
email
HTTP clients

59. Presentation Layer

Owns:

HTTP controller
Socket gateway
CLI/worker entry
frontend route/component

60. Dependency Inversion

Domain/application define required interfaces.

Infrastructure implements them.

61. No Infrastructure Import From Domain

Forbidden:

import { db } from "@propfirm/database";

inside domain entity.

62. No Nest Decorators in Domain

Forbidden:

@Injectable()
export class PayoutPolicy {}

inside pure domain package if decorator ties domain to Nest.

63. Domain Constructor

Construct domain objects from validated state/value objects.

Avoid passing raw request DTO directly.

64. Domain State Mutability

Prefer controlled private state with methods.

Example:

class Payout {
  private status: PayoutStatus;

  approve(...) {
    ...
  }
}

65. No Generic update

Avoid:

entity.update({ ...arbitraryFields });

for critical domain lifecycle.

66. Domain Methods

Prefer:

payout.approve(...)
challenge.approvePhase(...)
funded.selectMode(...)
position.partialClose(...)

67. State Machines

Explicitly model allowed transitions.

Do not rely only on:

if status != X

scattered across code.

68. State Transition Mapping

Recommended:

const ALLOWED_TRANSITIONS: Record<State, readonly State[]> = ...

or domain methods if clearer.

69. State Transition Errors

Use typed domain errors.

Never raw:

throw new Error("bad state")

for expected business behavior.

70. Value Objects

Use value objects for concepts with invariants:

Money
Percentage
BrokerTradingDay
PublicDisplayId
WalletAddress
OrderVolume
Price

where useful.

71. Avoid Primitive Obsession

Bad:

function approve(amount: string, network: string, address: string)

when concepts have complex rules.

72. Avoid Over-Engineering Value Objects

Do not create wrapper class for every trivial string.

Use where correctness improves.

73. Money

Authoritative financial arithmetic must use:

Decimal.js
or
validated Money/Decimal value object

74. Native Number Forbidden for Money

Never:

const profit = 0.1 + 0.2;

for authoritative financial amount.

75. Price Precision

Prices, P&L, fees, commissions, swaps, margin and payout amounts use Decimal-compatible representation.

76. API Money Serialization

Serialize as:

decimal string

77. Database Money

Use PostgreSQL:

NUMERIC/DECIMAL

according to DB Design.

78. Decimal Conversion

Centralize conversion:

DB numeric string
→ Decimal
→ domain
→ decimal string API

79. No Number Round Trip

Avoid:

new Decimal(Number(dbAmount))

80. Percentage

Store/calculate with explicit semantic.

Do not mix:

2
0.02
"2%"

without named conversion.

81. Percentage Helpers

Prefer:

Percentage.fromPercent("2")
Percentage.fromRatio("0.02")

or equivalent explicit API.

82. Rounding

Rounding mode must be documented by owning financial/provider rule.

Do not call:

toFixed(2)

randomly throughout code.

83. Money Comparison

Use Decimal methods:

eq
lt
lte
gt
gte

84. Inclusive Risk Boundary

Code should make:

Equity <= floor

obvious.

Example:

if (equity.lte(floor)) {
  ...
}

85. Scaling Target

Current rule uses:

Equity

not Balance.

Do not name variable:

targetBalance

for scaling target.

Use:

targetEquity

86. Dates and Time

Store durable instants in UTC.

87. Broker Trading Day

Use explicit abstraction.

Examples:

BrokerClock
BrokerTradingDay
BrokerDayBoundary

88. No Scattered new Date()

Domain/business code should not call:

new Date()
Date.now()

directly.

89. Inject Clock

Use:

clock.now()

90. Test Clock

Tests can use:

FixedClock
ScenarioClock

91. Timezone

Do not use browser/local timezone for authoritative risk day.

92. DST

Broker-time calculations must use timezone-aware library/abstraction.

Do not manually add 24 * 60 * 60 * 1000 to derive next broker day.

93. Duration

Prefer explicit duration helper/units.

Bad:

setTimeout(fn, 300000);

Good:

setTimeout(fn, duration.minutes(5));

or well-named constant.

94. Unit Naming

Include units:

timeoutMs
durationMs
ageSeconds
sizeBytes

95. Validation

External boundaries use:

Zod

96. External Boundaries

Validate:

HTTP body
query params
path params
webhook payload
Socket command payload
provider response
environment config
queue payload where crossing process boundary

97. DTO Validation Is Not Domain Validation

Zod confirms:

shape
type
basic format

Domain confirms:

business invariant
current state
permission
financial rule

98. Provider Validation

Raw provider payload:

unknown
→ provider-specific Zod schema
→ normalized internal contract

99. Config Validation

Environment config parsed once through:

packages/config

100. No Scattered process.env

Application code must not read:

process.env.SOME_KEY

outside configuration package/bootstrap boundary.

101. Validation Error Mapping

Do not expose raw Zod issue internals directly.

Map to canonical API error structure.

102. Input Normalization

Normalize:

trim
case
canonical network name
symbol code
email case policy

only where owning rule defines.

103. Validation Side Effects

Validation should be pure.

Do not:

validate request
→ mutate DB

inside schema refinement.

104. Errors

Use typed domain/application errors.

105. Error Registry

Public error codes come from:

packages/contracts/errors

or canonical shared location.

106. No String Matching

Forbidden:

if (error.message.includes("duplicate key")) {

for core control flow.

107. Database Error Mapping

Map known:

constraint
SQLSTATE
repository-specific error

to typed domain/application error in infrastructure/application boundary.

108. Provider Error Mapping

Raw SDK/provider exception:

→ normalized ProviderError
→ application outcome
→ public error code

109. Unexpected Errors

Do not wrap every error and destroy stack/cause.

Preserve:

cause
correlation
operation context

internally.

110. Error Safety

External client never receives:

stack
SQL
DB constraint text
provider secret
filesystem path
internal hostname

111. Retryability

Critical errors should classify:

NOT_RETRYABLE
RETRY_SAME_OPERATION
RETRY_AFTER
RECONCILE_FIRST
UNKNOWN

according to Error Handling.

112. Outcome Unknown

Timeout after external financial/trading side effect may be:

OUTCOME_UNKNOWN

not failure.

113. No Blind Retry

Never:

provider timed out
→ generate new operation ID
→ send again

for money-moving operation.

114. Logging

Use:

Pino

115. Structured Logs

Good:

logger.info(
  {
    payoutId,
    userId,
    correlationId,
  },
  "Payout requested",
);

116. No console.log in Production Logic

Use logger.

Allowed limited contexts:

local scripts
migration CLI bootstrap
tests

where structured logger is inappropriate.

117. Log Event Naming

Prefer stable event field:

logger.info(
  {
    event: "payout.requested",
    payoutId,
  },
  "Payout requested",
);

118. Log Redaction

Never log:

password
JWT
refresh token
cookie
Authorization
TOTP secret
recovery code
provider key
private key
KYC document
full payout wallet unnecessarily

119. Correlation

Propagate:

requestId
correlationId
clientCommandId
jobId
providerEventId
providerOperationId

where relevant.

120. No Per-Tick Info Logging

Engine should not INFO-log every market tick.

Use metrics/sampling.

121. Log Levels

Use consistently:

fatal
error
warn
info
debug
trace

according to Observability.

122. Secrets

No secrets in:

code
Git
committed tests
README
docs examples with real credentials
logs
screenshots
frontend bundle
container image

123. .env.example

Contains:

variable names
safe placeholders
comments

never real secret.

124. Secret Access

Read through typed configuration.

125. Provider Secrets

Scoped to provider adapter/service needing them.

126. Frontend Public Env

Only explicitly public variables may enter frontend bundle.

127. Repository Pattern

Repository methods express business intent.

Good:

findActiveByIdForUpdate
findOpenPositions
findPendingOrders
findPayoutForReview
saveTransition

Bad:

findAnything
updateAny
executeRawThing

128. Repository Interfaces

Application/domain port should not expose Drizzle types.

129. Repository Return Types

Return:

domain object
application read model
typed persistence record

depending purpose.

Do not leak raw ORM object throughout system.

130. Read vs Write Repositories

Separate when complexity benefits:

read model/query repository
write/domain repository

131. Transaction Context

Repository methods should accept/use application-owned transaction context where critical.

132. Transaction Boundary

Application use case owns transaction boundary.

133. No Random Nested Transactions

Forbidden:

controller starts txn
repository starts txn
helper starts txn
provider helper starts txn

without intentional transaction model.

134. Transaction Scope

Keep transactions:

short
deterministic
DB-focused

135. No Slow Provider Call Inside DB Transaction

Avoid:

BEGIN
→ lock payout
→ call blockchain provider for 15 seconds
→ COMMIT

Use durable provider operation/outbox pattern.

136. Row Locks

Use explicit:

SELECT ... FOR UPDATE

or Drizzle equivalent for critical races.

137. Lock Ordering

Use consistent lock ordering to reduce deadlocks.

138. Deadlock Retry

Only bounded retry for safe transactional operations.

139. Idempotency

Every critical financial mutation must answer:

What happens on retry?

140. Generic Idempotency

HTTP mutation may use:

Idempotency-Key

according to API contract.

141. Trading Command Idempotency

Use:

clientCommandId

142. Provider Operation Identity

Outbound provider call uses stable:

providerOperationId

or equivalent.

143. Same Key Same Payload

Return previous logical result where safe.

144. Same Key Different Payload

Return:

IDEMPOTENCY_KEY_CONFLICT

145. Idempotency Fingerprint

Canonicalized request fingerprint.

Never store raw sensitive payload merely for comparison when safe hash suffices.

146. Idempotency Concurrency

Unique constraint + transaction/lock protects parallel duplicates.

147. Controllers

Controllers should:

authenticate/receive context
parse
validate DTO
call use case
map response

148. Controller Must Not Own Business Rule

Forbidden:

if (account.equity <= account.startingBalance * 0.98) {
  ...
}

inside controller.

149. Thin Controller

A controller may orchestrate framework concerns:

cookies
headers
status
request ID

but not domain lifecycle.

150. NestJS Providers

Use Nest injection in infrastructure/application composition.

Keep domain classes framework-free.

151. Giant Service Rule

Avoid giant:

TradingService
AdminService
UserService
PayoutService

containing unrelated operations.

152. Split Services Into

use cases
policies
repositories
provider adapters
read services

153. Use Case Granularity

Prefer one meaningful operation per class/function.

Examples:

RequestPayout
ApprovePayout
RejectPayout
MarkPayoutPaid

154. Shared Helpers

A helper must represent reusable technical/domain concept.

Do not create:

utils.ts
helpers.ts
common.ts

as dumping grounds.

155. Utility Naming

Prefer:

decimal.ts
broker-time.ts
pagination.ts
safe-json.ts

over generic utility file.

156. Provider Adapters

Raw provider SDK types stop at adapter.

157. Provider Normalization

Flow:

raw provider response
→ validate
→ normalize
→ internal provider contract
→ application/domain

158. No Provider Type in Domain

Forbidden:

import type { MetaTraderTick } from "mt5-sdk";
import type { PlisioOperationDto } from "@propfirm/providers/internal";

inside Engine or API domain interface.

Plisio integration rule:
raw Plisio payload stops at adapter (`packages/providers/src/payments/plisio/`)
unknown → validate (Zod schema) → normalize (internal PaymentProvider contract)
no provider types in domain
no `PLISIO_API_KEY` or credential-bearing URLs in logs/frontend/errors

159. Provider Interface Location

Shared provider ports/contracts belong in:

packages/providers

or architecture-defined internal contract location.

160. Mock Provider

Mock provider implements same interface.

No special bypass in domain.

161. Provider Error Categories

Map to canonical normalized provider categories.

Do not propagate vendor message string as business code.

162. Provider Feature Detection

Do not assume all providers support same capabilities.

Use explicit capability/config where needed.

163. Market Data Adapter

Normalize:

symbol
bid
ask
providerTimestamp
receivedTimestamp
providerSequence?

164. Trading Engine Hot Path

Engine consumes normalized data.

No provider SDK objects in hot-state structs.

165. No PostgreSQL Per Tick

Normal tick evaluation must not query PostgreSQL.

166. Engine Hot State

In-memory structures should be:

typed
bounded
index-driven
account-owned
reconstructible

167. Engine Ownership

One authoritative Engine owner per account.

Code must not assume multiple active owners are safe without fencing.

168. Engine Serialization

Commands for one TradingAccount must be serialized or otherwise concurrency-safe.

169. Engine Async Boundaries

Avoid uncontrolled concurrent mutation of same account hot state.

170. Engine Loop

Do not block hot tick loop with:

provider HTTP call
email
large DB query
file IO
logging flush

171. Engine Calculation Functions

Prefer pure functions for:

mark P&L
margin
risk floors
trigger crossing
slippage

when possible.

172. Engine State Mutation

Centralize and make transition explicit.

173. Engine Invariants

Examples:

position volume > 0 while OPEN
pending order not both CANCELLED and FILLED
open Challenge positions <= 10
one authoritative owner

Assert internally.

174. Invariant Failure

Do not continue blindly.

Lock/reconcile affected account where required.

175. Risk Engine

Risk formulas should be:

pure or mostly pure
Decimal-based
rule-version-aware
clock-aware
deterministic

176. Day-1 Risk

Current Challenge rule:

DailyReference = StartingBalance
DailyFloor = StartingBalance × 0.98

before trading activation.

Variable naming must reflect this.

177. Daily Reset

Use:

EOD closed balance (new one-step mode)

at broker midnight.

Do not duplicate formula across frontend/worker/controller.

178. Max Drawdown

Challenge tracks:

highest recorded Balance

Do not name it:

highestEquity

179. Scalping

Current rule is:

completion dilution gate

not first-warning/second-failure.

Do not create code names:

scalpingViolationCount
secondScalpingBreach

180. News Rule

News rule does have:

first warning
second failure

Keep rule concepts distinct.

181. Scaling

Current target:

Equity >= baseline × 1.02

182. Scaling Operation

Code should make sequence explicit:

claim target
cancel pending
close open
lock
settle
overshoot adjustment
qualifying payout

183. Scaling Overshoot

Use explicit ledger event:

SCALING_OVERSHOOT_RESET

No silent balance assignment.

184. Scaling Payout Counter

Increment only on:

PAID

qualifying payout.

185. Frontend Authority

Frontend does not own financial/risk truth.

186. Frontend Must Not Recalculate

Do not authoritatively calculate:

Daily Loss floor
Max Drawdown floor
Challenge pass eligibility
Funded payout eligibility
scaling approval
KYC gate

in browser.

187. Display-Only Estimates

Allowed when explicitly labeled:

Estimated margin
Estimated risk
Estimated profit

188. Server State

Use consistent server-state pattern/library selected by frontend architecture.

189. Local UI State

Keep local ephemeral state near component.

190. No Global Store for Everything

Do not put every form field/socket message into one global state store.

191. React Components

Prefer:

small
focused
composable
accessible
typed

192. Hooks

Use hooks for reusable UI behavior.

Do not put business-domain authority into hook.

193. Effects

Use useEffect only for true external synchronization.

Avoid effects for derived data that can be computed directly.

194. Memoization

Use:

useMemo
useCallback
React.memo

only where correctness/stability/performance requires.

Do not blanket memoize.

195. Component Props

Typed explicitly.

Avoid massive prop bags.

196. Component Boundaries

Split:

data/container concern
presentation concern
complex interaction concern

when useful.

197. Page Size

Avoid 1,500-line route/page components.

198. Forms

Use one consistent form pattern.

Zod/shared schemas where appropriate.

199. Form Validation

Frontend validation improves UX.

Server still validates authoritatively.

200. Error Handling UI

Map stable server code to user-safe copy.

Do not parse error.message text.

201. Loading State

Every async UI has deliberate:

loading
empty
error
success
stale/reconnect when relevant

202. Accessibility

Components should use:

semantic HTML
keyboard access
labels
focus management
ARIA only when necessary

203. No Div-Button

Use:

<button>

not clickable div where button semantics apply.

204. CSS

Use:

Tailwind
design tokens

205. No Random Hex

If semantic token exists, use it.

Bad:

<div className="text-[#18FF7A]" />

Good:

<div className="text-profit" />

if token exists.

206. Design Tokens

Centralize:

color
spacing
radius
typography
z-index
motion

according to Design System.

207. Dark/Light Mode

Component must work in both unless intentionally surface-specific.

208. No Magic Z-Index

Use token/scale.

209. Motion

Respect reduced motion.

Avoid animation affecting authoritative state.

210. No Fake Product Data

Do not hardcode fake:

payout totals
trader count
win rate
testimonials
leaderboard

as real.

211. Icons

Use approved icon library:

Lucide

unless Design System changes.

212. Charts

Trading chart:

TradingView Lightweight Charts

according to project design.

Analytical charts:

Recharts

where selected.

213. Frontend IDs

Use human display ID where UX requires.

Use internal ID only for API routing/internal state.

214. URLs

Do not leak sensitive IDs/data unnecessarily.

Opaque internal IDs are acceptable when API uses them.

215. Realtime Events

Schemas live in:

packages/contracts/realtime

or canonical contract location.

216. Realtime Versioning

Event names/version changes deliberate.

217. Realtime Delivery

Realtime event is delivery, not durable truth.

218. Realtime Client Recovery

Sequence gap:

snapshot
→ resume

219. No Client Replay Authority

Client state cannot override server after reconnect.

220. Socket Room Authorization

Server validates every room join.

Never trust:

requested userId
requested accountId

from client.

221. API Contracts

Shared request/response schemas belong in:

packages/contracts

222. API Serialization

Use:

camelCase JSON
ISO timestamps
decimal strings
stable error codes

223. No ORM Entity as API DTO

Do not return database row directly from controller.

224. DTO Mapping

Map:

domain/read model
→ API DTO

225. Sensitive DTO Review

Explicitly review:

KYC
wallet
auth/session
fraud
Admin audit
provider

response fields.

226. Pagination

Use shared cursor pagination utilities/contracts.

227. Filter Allowlist

Admin filter syntax must map to allowed fields/operators.

Never concatenate raw client field to SQL.

228. Sorting

Use allowlisted columns.

229. Optimistic Concurrency

Use:

version
If-Match

or documented equivalent where needed.

230. Resource Version

Increment on meaningful mutation according to persistence design.

231. Database Access

Primary:

Drizzle

232. Critical SQL

Use:

pg
explicit SQL

when needed for:

row locking
complex atomic updates
SKIP LOCKED
performance-critical queries
database-specific constraints

233. No ORM Dogma

Choose safest/clearest DB approach.

234. No Raw SQL String Interpolation

Forbidden:

sql.raw(`SELECT ... ${userInput}`)

unless input is trusted generated identifier and properly controlled.

235. Parameterize SQL

Use bound parameters.

236. SQL Review

Critical SQL should explain:

lock behavior
index expectation
concurrency assumption

when non-obvious.

237. Query Naming

Repositories should expose logical operation names for observability.

238. N+1 Queries

Avoid.

Measure critical list/dashboard paths.

239. Pagination Required

Do not load unbounded tables into memory for Admin/Support.

240. Batch Size

Explicit and configurable where background processing.

241. Database Numeric

Keep as strings/Decimal until domain conversion.

242. Database Timestamp

Use timestamptz for UTC instants as DB Design specifies.

243. JSONB

Use for:

provider metadata
versioned evidence
flexible bounded config

not as excuse to avoid schema.

244. Foreign Keys

Prefer real constraints for durable relations.

245. Unique Constraints

Use DB to enforce race-sensitive invariants.

246. Application + DB Defense

Critical invariant may exist in:

application validation
+
database constraint

both.

247. Migrations

Migration + application change reviewed together.

248. Never Edit Deployed Migration

Once migration applied to shared environment:

create new migration

249. Migration Naming

Use:

timestamp/sequence + descriptive name

according to migration tool.

250. Expand/Contract

For production-compatible changes:

expand
backfill
switch
contract

251. Destructive Migration

Do not drop/rename required field in same rollout unless rollback compatibility is proven.

252. Migration Data Backfill

Backfill should be:

restartable
idempotent
bounded
observable

253. Migration Transactions

Use carefully.

Some index operations require non-transactional/concurrent mode.

254. Migration Safety Comment

Risky migration should document:

locking risk
estimated table impact
rollback/forward-fix

255. Transactions and Outbox

Critical mutation:

business state
+
outbox

commit together where event delivery is needed.

256. No Publish Before Commit

Do not emit:

payout.paid
challenge.passed

before durable transaction commits.

257. Worker Jobs

Jobs must be:

idempotent
bounded
retry-aware
observable

258. Worker Job Names

Specific:

reconcile-payout-provider
send-notification-email
generate-payout-certificate

259. Queue Separation

Critical finance work must not share starvation path with expensive analytics.

260. Job Payload

Keep payload:

small
versioned when durable
contains IDs, not giant objects

261. Job Rehydration

Worker loads authoritative current state from DB.

Do not trust stale job payload as truth.

262. Worker Retry

Classify:

permanent
transient
unknown external outcome

263. Unknown Financial Outcome

Route to reconciliation.

Never blind retry.

264. Background Error

A job failure should not rollback already committed unrelated business transaction.

265. HTTP Clients

Use one configured client wrapper per provider/integration family.

266. HTTP Timeouts

Every outbound request has explicit timeout.

267. HTTP Retry

Only safe operations retry automatically.

268. HTTP Headers

Never log secret headers.

269. Provider Idempotency

Use provider-supported idempotency where available.

Still keep local durable operation identity.

270. Configuration

All config through:

packages/config

271. Configuration Immutability

Parsed runtime config treated as immutable.

272. Mutable Product Rules

Do not keep authoritative mutable product config only in env.

Use DB/versioned snapshots.

273. Feature Flags

Typed, centralized.

274. Feature Flags Cannot Rewrite Financial Formula

Do not use:

NEW_DAILY_LOSS_FORMULA=true

to silently change locked rule.

275. Constants vs Config

Hardcode only genuine invariant/constants.

Use config for deployment/provider tuning.

Use DB for mutable business config.

276. Magic Numbers

Avoid unexplained:

if (count > 10)

outside owning policy.

Prefer:

if (count >= challengeRules.maxOpenPositions)

or value object/policy.

277. Business Constants

If product rule is locked but versioned:

rule snapshot

should supply value rather than global constant for active account.

278. Domain Rule Snapshots

Active accounts use assigned rule/config snapshot.

Future Admin edits must not silently mutate history.

279. Security Coding

Default:

deny
least privilege
validate input
encode output
fail closed for critical mutation

280. Authorization

Server-side for every protected operation.

Frontend hiding button is not security.

281. Resource Ownership

Check resource ownership at query/use-case boundary.

282. IDOR

Never load by:

id only

when user ownership must also be constrained.

283. Sensitive Resource Query

Prefer:

findByIdForUser(id, userId)

or equivalent scope-aware repository.

284. Passwords

Use:

Argon2id

according to Auth Security.

285. JWT

Use canonical signing/verification library/config.

Never custom JWT crypto.

286. JWT Algorithm

Explicit allowlist.

Never trust token header algorithm dynamically.

287. Cookies

Secure attributes configured centrally.

288. CSRF

Cookie-authenticated mutation must follow Auth Security CSRF policy.

289. CORS

Explicit origins.

No credentialed wildcard.

290. Rate Limits

Centralized policy/limiter.

Do not implement ad hoc counters in controllers.

291. Admin TOTP

Mandatory for Admin login.

Do not bypass in dev code that can reach production.

292. Admin Critical Re-Auth

Use shared re-auth guard/use case.

293. Support Permissions

Support surface must never inherit Admin authority through shared UI/API shortcut.

294. File Upload Security

Validate:

authorization
content type
size
storage path
scan/validation policy

according to owning doc.

295. Object Keys

Opaque.

No user-provided path traversal.

296. Secrets in Exceptions

Never include secret value in exception message.

297. Security Headers

Configure at edge/app centrally.

298. Crypto

Do not implement homemade cryptography.

Use established library/platform primitive.

299. Encryption

KYC/PII encryption handled through centralized security/storage service.

300. Audit

Critical Admin/security action writes durable audit.

301. Logs Are Not Audit

Pino line is not sufficient evidence for financial Admin action.

302. Audit Fields

Include:

actor
action
target
reason
before/after or evidence reference
request/correlation ID
time

as defined.

303. Corrections

Immutable financial/execution records corrected through compensating records.

304. No Silent Financial Rewrite

Forbidden:

UPDATE ledger_entries SET amount = ...

as routine correction.

305. Ledger

Ledger entries append-only according to Financial Model.

306. Balance

Balance mutation flows through financial posting/application logic.

Do not UPDATE trading_accounts SET balance = ... casually.

307. Payment Confirmation

Idempotent.

One confirmed payment creates one Challenge.

308. Payout

One active request/account.

Destination immutable after submit.

Admin cannot increase amount.

309. Provider Unknown

Persist/reconcile.

No blind second transfer.

310. Tests

Test names describe behavior.

Examples:

breaches when equity equals daily-loss floor
rejects 11th open challenge position
does not move funded static floor after payout
Historical scalping contract only: keeps challenge active when scalping contribution exceeds 20 percent at target

311. Test Structure

Use:

arrange
act
assert

clearly.

312. Test What Matters

Do not assert internal private method calls when outcome/invariant is real requirement.

313. Unit Tests

Pure:

Money
risk formulas
state machines
eligibility
value objects

314. Integration Tests

Real:

PostgreSQL
Redis
transactions
row locks
BullMQ
Socket.IO adapter

where behavior depends on them.

315. E2E

Use for integrated critical journeys.

Do not rely solely on E2E for formula boundaries.

316. Concurrency

Use real parallel operations.

Do not simulate race sequentially.

317. Regression Test

Bug fix should include failing regression test first/with fix where practical.

318. Boundary Test

Every <, <=, >, >= business threshold gets equality test.

319. No Obsolete Rule Tests

Do not write tests for stale rules just because old code behaves that way.

320. Comments

Explain:

why
invariant
race
provider quirk
security reason

not obvious syntax.

321. Good Comment

// Provider may replay the same webhook; the unique provider event ID
// prevents duplicate Challenge creation and affiliate credit.

322. Bad Comment

// Increment i by 1
i++;

323. Comments Can Rot

Prefer expressive code first.

324. Business Rule Comment

Reference rule ID where useful:

// RISK-CH-DL-002: Day-1 reference is StartingBalance.

325. TODO

Persistent TODO must include:

owner/context
issue/decision reference

326. Critical TODO

Forbidden:

// TODO fix later

in:

payout
ledger
risk
payment
auth
Engine
KYC privacy

critical path.

327. Unresolved Product Rule

Use explicit:

TODO(PRODUCT-DECISION): ...

and fail/hold safely.

Do not invent implementation.

328. Dependency Addition

Before adding package ask:

What capability is needed?
Is there already a dependency for it?
Is it maintained?
What is its license?
What is bundle/runtime cost?
Does it introduce native build requirements?
Does it affect security?
Does it affect architecture?
Does it require ADR?

329. Dependency Pinning

Use lockfile.

Avoid unreviewed floating ranges for critical dependencies.

330. Package Ownership

Add dependency to package/app that needs it.

Do not put everything in root.

331. Frontend Dependency

Evaluate:

bundle size
tree shaking
SSR compatibility
browser support
accessibility

332. Backend Dependency

Evaluate:

maintenance
performance
security
Node compatibility
ESM/CJS behavior

333. Native Dependency

Avoid unless benefit justifies deployment complexity.

334. License

Do not introduce license incompatible with product distribution/use.

335. Git

Small coherent commits.

336. Commit Prefixes

Suggested:

feat
fix
refactor
test
docs
chore
perf
security

337. Commit Scope

Optional:

feat(engine):
fix(payout):
docs(risk):

if team adopts consistently.

338. Commit Message

Describe outcome.

Good:

fix(engine): serialize challenge position opens

Bad:

changes

339. No Mixed Formatting + Business Change

Do not combine massive formatter rewrite with payout logic modification.

340. One Commit vs Many

Split when reviewers benefit.

Do not artificially split one atomic migration/change into unusable pieces.

341. Branches

Recommended:

main
feature/*
fix/*
docs/*

342. Main Protection

Never develop directly on protected main.

343. Feature Branch

One coherent task/workstream.

344. Branch Naming

Examples:

feature/payout-request
feature/engine-limit-orders
fix/daily-reset-idempotency
docs/coding-standards

345. CI Before Merge

Required.

346. Pull Request Size

Prefer reviewable PRs.

If large architectural feature, split by safe dependency slices.

347. PR Description

Include:

what changed
why
docs/rule IDs
migration?
API contract?
security impact?
tests
screenshots for UI
known risks/TBDs

348. PR Review

Reviewer asks:

Is behavior correct?
Does code match docs?
Any race?
Any retry issue?
Any secret/PII leak?
Any duplicated business rule?
Any migration risk?
Any observability/error gap?

349. AI-Generated PR

Same standards.

Do not waive review because AI wrote it.

350. Lint

Use:

ESLint

351. Format

Use:

Prettier

352. CI Blocks

format
lint
typecheck

failure blocks merge.

353. No Local Style Wars

Formatter owns whitespace/style.

Do not spend review time on manually formatted preferences.

354. ESLint Rules

Prefer rules enforcing:

no floating promises
safe async
no explicit any
consistent type imports
unused variables
React hooks
security-sensitive patterns

as compatible.

355. Type Imports

Use:

import type { PayoutId } from "...";

when import is type-only.

356. Import Order

Formatter/lint plugin may enforce consistent grouping.

Do not hand-maintain complex arbitrary order.

357. Imports

Prefer:

package aliases
public module exports

358. No Private Deep Imports

Forbidden:

import { foo } from "@propfirm/payments/src/infrastructure/private/foo";

from another module.

359. Public Module Boundary

Each package/module exposes intentional public API.

360. Barrels

Use sparingly.

361. Giant Barrels

Avoid:

index.ts exporting entire package tree

causing cycles and accidental public API.

362. Circular Dependencies

Treat as design smell.

Use dependency inversion/shared contract where appropriate.

363. Shared Package

Do not turn:

packages/shared

into dumping ground.

364. Shared Code Rule

Promote to shared only when:

truly cross-domain
stable
generic

365. Domain-Specific Helper

Stay inside owning domain.

366. Repository Map

Physical placement must follow:

19-REPOSITORY-MAP.md

367. Monorepo Package Dependency

Maintain acyclic intentional dependency graph.

368. Turborepo

Tasks should declare:

inputs
outputs
dependencies
cacheability

appropriately.

369. No Cache for Unsafe Task

Do not cache:

production deploy
DB migration
secret-dependent side effect

as ordinary build output.

370. pnpm

Use workspace protocol where appropriate.

Example:

"@propfirm/contracts": "workspace:*"

371. Lockfile

pnpm-lock.yaml committed.

372. One Package Manager

Do not add:

npm lockfile
yarn lockfile
bun lockfile

to V2 repo unless migration decision.

373. Scripts

Root scripts standardized.

Examples:

pnpm dev
pnpm build
pnpm typecheck
pnpm lint
pnpm test
pnpm test:e2e

374. Node Version

Pin supported Node version in repo/tooling.

Current architecture targets Node 20-compatible behavior unless project runtime decision changes.

375. Local Tooling

Use:

corepack
pnpm version pin

where adopted.

376. Generated Code

Generated files clearly marked.

Do not hand-edit generated:

OpenAPI clients
schema output
migration snapshots

unless tooling defines otherwise.

377. Generated Code Review

Review source/contract producing generated code.

378. OpenAPI

Generated from canonical API definitions/framework schemas.

Contract changes require tests/docs.

379. Zod and OpenAPI

Avoid maintaining divergent manual schemas for same endpoint when shared tooling can reuse source safely.

380. Database Schema

Drizzle schema is implementation representation.

Database Design remains architectural reference.

381. Naming Database Tables

Use consistent:

snake_case
plural or chosen project convention

according to DB Design.

Do not mix conventions.

382. Column Naming

Use consistent DB convention.

Map to camelCase application fields.

383. Status Storage

Store explicit canonical string states.

384. Raw JSON

Validate before treating JSONB as typed business structure.

385. Serialization

No JSON.stringify(Decimal) assumptions.

Use explicit serializer.

386. BigInt

If used, serialize deliberately.

Never let JSON throw unexpectedly.

387. Null vs Undefined

Define API semantics.

Usually:

undefined = omitted in TS
null = explicit empty value in API/DB where allowed

Do not interchange casually.

388. Optional Fields

Use ? only when truly optional.

389. Partial Types

Avoid broad:

Partial<Payout>

for critical mutation.

Create specific command type.

390. Pick/Omit

Fine for read-only structural reuse, but avoid accidentally coupling API DTO to persistence entity.

391. Generic Functions

Use when they improve type safety/duplication.

Do not create generic abstraction before two or more meaningful use cases exist.

392. Abstract Base Classes

Prefer composition/interfaces over deep inheritance.

393. Inheritance

Use when true is-a relationship with stable shared behavior.

394. Composition

Default.

395. Dependency Injection

Use Nest DI in API/application composition.

Engine can use explicit constructors/factories.

396. Service Locator

Avoid global service locator.

397. Singletons

Only for intentional process-wide technical resources:

logger
config
DB pool
Redis client

not mutable domain state across accounts.

398. Global Mutable State

Avoid.

Engine hot state belongs to explicit Engine owner/store.

399. Immutability

Prefer immutable inputs/DTOs/config.

Use readonly where useful.

400. Mutation

Domain entity mutation is okay when encapsulated and tested.

401. Pure Functions

Prefer for calculations.

402. Side Effect Isolation

Keep:

DB
network
clock
random
filesystem

at boundaries.

403. Async

All Promises awaited/returned deliberately.

404. No Floating Promise

Forbidden:

sendNotification();

unless intentionally fire-and-forget with explicit safe wrapper.

405. Fire-and-Forget

For durable business follow-up, use:

outbox/queue

not unawaited Promise.

406. Promise.all

Use only when operations are safe to run concurrently.

407. Promise.allSettled

Useful for independent best-effort operations.

Do not hide critical failure.

408. Async Loop

Avoid accidental sequential slow loops when safe batching exists.

Do not parallelize if order/lock/provider limit requires serialization.

409. Concurrency Limit

Use bounded concurrency for provider/batch jobs.

410. AbortSignal

Use where outbound HTTP/long operation supports cancellation.

411. Timeout

Every external call bounded.

412. Resource Cleanup

Use finally / framework hooks for:

DB transaction
file handle
socket
temporary file
test fixture

413. Node Process Signals

Services handle:

SIGTERM
SIGINT

for graceful shutdown.

414. API Shutdown

Drain:

HTTP
Socket
DB
Redis

according to Deployment.

415. Worker Shutdown

Stop claiming jobs before exit.

416. Engine Shutdown

Stop accepting commands, persist/reconcile safely.

417. Health

Implement:

/live
/ready
/version

for backend services.

418. Health Semantics

Liveness != readiness.

419. Engine Readiness

Requires reconciliation/feed prerequisites.

420. Observability

Critical paths include:

logs
metrics
correlation
health
alerts

as appropriate.

421. Metrics

Avoid high-cardinality labels:

userId
accountId
requestId
wallet

422. Request IDs

Generate/propagate from edge.

423. Operation IDs

Preserve through:

API
worker
provider
Engine
audit

424. Performance

Do not optimize blindly.

Measure.

425. Profiling

Before complex optimization:

profile
benchmark
load test

426. Engine Performance

Hot path requirements outweigh stylistic abstractions.

Avoid allocations/copies in per-tick loops if profiling shows impact.

427. Frontend Performance

Measure:

bundle
render
network
chart updates

428. Database Performance

Measure query plans/indexes.

429. Caching

Cache only with:

clear source of truth
TTL/invalidation policy
safe stale behavior

430. Redis Cache

Never financial truth.

431. Memoization

Do not memoize domain result across mutable state without explicit invalidation.

432. Security Code Review

Critical areas require explicit second review:

auth
payout
ledger
risk
payment webhook
Admin balance adjustment
KYC access
provider unknown outcome
emergency controls
Engine ownership

433. Financial Code Review

Review asks:

Decimal?
idempotent?
concurrency-safe?
transaction boundary?
ledger evidence?
provider uncertainty?
rollback/recovery?

434. Trading Code Review

Review asks:

bid/ask side?
feed freshness?
account ownership?
command idempotency?
crossing?
race?
persistence?

435. Risk Code Review

Review asks:

inclusive boundary?
correct reference?
broker time?
floating Equity?
rule snapshot?
duplicate breach?

436. Auth Review

Review asks:

enumeration?
session rotation?
revocation?
CSRF?
rate limit?
2FA?
secret leakage?

437. Frontend Review

Review asks:

authoritative server state?
responsive?
accessible?
error/reconnect?
no fake data?
no duplicated business formula?

438. Migration Review

Review asks:

backward compatible?
locking?
backfill?
rollback?
existing data?
constraint?

439. Provider Review

Review asks:

validation?
normalized error?
timeout?
retry?
UNKNOWN?
idempotency?
secret redaction?

440. Pull Request Required Tests

At minimum relevant:

unit
integration
contract
E2E
concurrency

depending change.

441. Definition of Done

A code change is not done until applicable items below pass.

442. DoD — Build

typecheck passes
lint passes
format passes
build passes

443. DoD — Tests

relevant tests added/updated
regression test for bug
boundary test for formula
concurrency test for race-sensitive invariant

444. DoD — Security

no secret
permission reviewed
PII exposure reviewed
rate-limit/auth impact reviewed

445. DoD — Database

If schema changes:

migration
migration test
DB doc update
rollback/expand-contract review

446. DoD — API

If contract changes:

API-CONTRACTS update
OpenAPI update
shared contracts
frontend consumers
contract tests
error codes

447. DoD — Business Rule

If behavior changes:

authoritative doc
specialized doc
tests
CHANGELOG

448. DoD — Observability

Critical path includes:

logs
metrics
correlation
alert/runbook impact

as appropriate.

449. DoD — Error Handling

Expected failures map to stable error codes.

Unexpected errors sanitized.

450. DoD — Retry

Critical mutation answers:

What if the caller retries?
What if process crashes after commit?
What if provider outcome is unknown?

451. DoD — Frontend

No authoritative business logic duplicated into UI.

452. DoD — Documentation

Docs updated when implementation behavior/architecture changes.

453. DoD — Review

Critical code receives required second review.

454. DoD — Cleanup

No:

debug logs
temporary bypass
unowned TODO
commented-out production code
dead feature flag
unused migration

455. Refactoring

Refactor should preserve behavior unless explicitly changing rule.

456. Refactor Tests

Existing tests must remain green.

Add characterization test before risky refactor if behavior is not well covered.

457. No Opportunistic Rule Change

Do not "clean up" financial formula while refactoring unless separate reviewed change.

458. Dead Code

Remove when confidently unused.

459. Feature Removal

Remove:

code
route
contract
tests
flag
docs
migration only if safe

as appropriate.

460. Deprecation

Public API/status/error change should have compatibility/deprecation plan.

461. Backward Compatibility

Rolling deployment may require old/new version coexistence.

Code accordingly.

462. API Version

Current prefix:

/api/v1

Do not introduce /v2 casually.

463. Event Version

Realtime/domain integration event version intentional.

464. Schema Version

Provider/event payload versions explicit where durable.

465. Config Revision

Critical runtime config should expose revision for diagnostics.

466. Rule Version

Financial/risk/trading behavior references assigned rule snapshot/version.

467. Documentation Comments in Code

Do not paste whole markdown specification into source.

Reference rule/section.

468. ADR

Create ADR for material architecture change:

new database
Kubernetes
Engine sharding
provider switch affecting architecture
event bus
auth trust model

469. No Premature ADR

Small implementation choice does not need ADR.

470. AI / Codex Operating Standard

AI must read:

AI-INSTRUCTIONS.md
relevant owning docs
affected contracts/schema

before modifying code.

471. AI Scope Discipline

AI should modify only files needed for task.

472. AI No V1 Reuse

Do not inspect/copy/reuse V1 unless explicitly requested.

473. AI No Hidden Rule

If no rule exists:

report TBD

Do not invent.

474. AI Must Preserve Locked Decisions

Examples:

scalping dilution gate
Day-1 StartingBalance
scaling target Equity
one active payout
Admin TOTP
self-referral allowed

475. AI Must Not Weaken Tests

Do not:

delete failing test
skip critical test
loosen assertion
change expected value to current buggy output

to make CI green.

476. AI Must Explain Conflict

Before implementation if conflict:

file
section/rule
requested behavior
conflicting canonical behavior

477. AI Must Not Mass-Refactor

For focused feature, do not rewrite unrelated files/styles.

478. AI Must Preserve Public Contracts

Do not rename:

API field
error code
event
DB column
public display format

unless task explicitly includes contract migration.

479. AI Must Consider Concurrency

For any mutation:

What if two requests happen together?

480. AI Must Consider Retry

For any external/financial mutation:

What if request repeats?

481. AI Must Consider Failure

For multi-step operation:

What if process crashes between steps?

482. AI Must Consider Security

For new endpoint:

authentication?
authorization?
ownership?
rate limit?
CSRF?
audit?

483. AI Must Consider Observability

For critical path:

request/correlation ID
log
metric
alert

as needed.

484. AI Code Output

Prefer implementation-ready code.

No pseudo-code left in production file unless explicitly intended design placeholder.

485. AI TODO Rule

Never leave critical TODO without owner/decision reference.

486. AI Commit Rule

One coherent change.

Do not combine:

feature
+
formatter rewrite
+
random package upgrades

487. AI Migration Rule

Never edit deployed migration.

Create new migration.

488. AI Error Rule

Use canonical error registry.

No ad hoc error string.

489. AI Money Rule

Use Decimal/value objects.

Never Number for authoritative amount.

490. AI Time Rule

Use injected clock/broker abstraction.

No scattered Date.now() for domain.

491. AI Provider Rule

Raw provider SDK type stops at adapter.

492. AI Frontend Rule

Do not calculate authoritative risk/payout eligibility.

493. AI Scalping Rule

Do not implement:

warning then failure

for scalping.

Current:

completion dilution gate

494. AI Scaling Rule

Target:

Equity

not Balance.

495. AI Payout Rule

Destination immutable after submission.

Admin may reduce, not increase.

496. AI Affiliate Rule

Lifetime qualifying purchase tiers:
1–50    = 10%
51–200  = 15%
201–500 = 25%
501+    = 35%

Self-referral allowed.
Admin override is a FULL REPLACEMENT RATE (e.g. tier 15%, override 22% -> effective 22%, NOT 15%+22%).
Commission recognized on payment CONFIRMED + challenge CREATED.
Refund uses immutable compensating reversal.

497. AI Funded Reset Rule

NON_SCALING
→ reset after breach with 1.5% fee

SCALING
→ no reset

498. AI Admin Rule

Only:
SUPER_ADMIN
launch Admin role.
Do NOT create RISK_ADMIN, FINANCE_ADMIN, or SUPPORT_ADMIN.

498A. AI Certificate Rule
Number format: CERT-00000001, CERT-00000002...
Public verification is DISABLED at launch (no public page, API, public_hash, or QR).
Regenerate: reason + audit required; NO fresh reauth.
Revoke: reason + confirmation + fresh Admin password + fresh TOTP + audit required.

498B. AI Email Rule
EmailProvider = Resend (ResendEmailProvider).
Raw provider payloads stop at adapter boundary (unknown -> validate -> normalize -> internal contract).
No user notification preference center at launch. Operational suppression only.

499. AI Support Rule

Support is separate surface.

Do not grant Admin financial powers.

500. AI Realtime Rule

Realtime is delivery, not truth.

501. AI Redis Rule

Redis is not durable financial truth.

502. AI DB Rule

PostgreSQL is durable truth.

503. AI Engine Rule

No DB per tick.

504. AI Engine Ownership Rule

Do not run multiple active Engine owners on same account without fencing.

505. AI Production Rule

Do not introduce Kubernetes requirement.

506. AI Secret Rule

Never put secret in frontend/env example/log.

507. AI Test Rule

For business threshold, add:

below
equal
above

tests.

508. AI Documentation Rule

If behavior changes, update owning docs.

509. Examples — Good Domain Code

export class ChallengeRiskPolicy {
  constructor(
    private readonly dailyLossRate: Decimal,
    private readonly maxDrawdownRate: Decimal,
  ) {}

  calculateDailyFloor(reference: Decimal): Decimal {
    return reference.mul(new Decimal(1).minus(this.dailyLossRate));
  }

  isDailyLossBreached(
    equity: Decimal,
    reference: Decimal,
  ): boolean {
    return equity.lte(this.calculateDailyFloor(reference));
  }
}

510. Example — Bad Domain Code

if (Number(account.equity) <= Number(account.startingBalance) * 0.98) {
  account.status = "FAILED";
}

Problems:

Number precision
wrong reference after Day 1
direct status mutation
business rule inline
no rule snapshot
no evidence

511. Example — Good Controller

@Post(":id/request")
async requestPayout(
  @Param("id") payoutAccountId: string,
  @Body() body: RequestPayoutDto,
  @CurrentUser() user: AuthenticatedTrader,
) {
  return this.requestPayout.execute({
    userId: user.id,
    accountId: parseTradingAccountId(payoutAccountId),
    amount: body.amount,
    asset: body.asset,
    network: body.network,
    address: body.address,
  });
}

512. Example — Bad Controller

@Post(":id/request")
async payout(@Req() req: any) {
  const account = await db.query.accounts.findFirst(...);

  if (account.balance - account.startingBalance < 50) {
    throw new Error("not enough");
  }

  await db.update(accounts).set({ locked: true });
  ...
}

513. Example — Good Provider Adapter

export class SomePayoutProviderAdapter implements PayoutProvider {
  async submit(
    operation: SubmitPayoutOperation,
  ): Promise<SubmitPayoutResult> {
    const response = await this.client.send(...);

    const parsed = ProviderResponseSchema.safeParse(response);

    if (!parsed.success) {
      throw new ProviderInvalidResponseError({
        provider: "some-provider",
      });
    }

    return normalizeSubmitPayout(parsed.data);
  }
}

514. Example — Provider Timeout

Bad:

try {
  await provider.send(payout);
} catch {
  await provider.send(payout);
}

Good:

persist provider operation ID
submit
timeout
mark outcome UNKNOWN
reconcile by same operation/reference
only retry if proven safe

515. Example — Good Repository API

interface PayoutRepository {
  findByIdForUpdate(
    tx: TransactionContext,
    payoutId: PayoutId,
  ): Promise<Payout | null>;

  save(
    tx: TransactionContext,
    payout: Payout,
  ): Promise<void>;
}

516. Example — Bad Repository API

interface Repository {
  get(table: string, id: string): Promise<any>;
  update(table: string, data: any): Promise<void>;
}

517. Example — Good Transaction Use Case

await this.transactionManager.run(async (tx) => {
  const payout = await this.payoutRepository.findByIdForUpdate(
    tx,
    command.payoutId,
  );

  if (!payout) {
    throw new PayoutNotFoundError();
  }

  payout.approve(command);

  await this.payoutRepository.save(tx, payout);
  await this.outbox.add(tx, payout.pullEvents());
});

518. Example — Bad Transaction

await db.transaction(async (tx) => {
  await provider.sendMoney();
  await tx.update(...);
});

Long external call while DB transaction open.

519. Example — Good Frontend Estimate

<Metric
  label="Estimated Margin"
  value={estimate}
  hint="Estimate only. Final margin is calculated by the trading server."
/>

520. Example — Bad Frontend Authority

const isChallengePassed =
  profit >= startingBalance * 0.15 &&
  dailyLoss < startingBalance * 0.02;

521. Example — Good Error Handling

if (openPositions >= ruleSnapshot.maxOpenPositions) {
  throw new OpenPositionLimitReachedError({
    currentOpenPositions: openPositions,
    maximumOpenPositions: ruleSnapshot.maxOpenPositions,
  });
}

522. Example — Bad Error Handling

throw new Error("too many");

523. Example — Good Clock

const now = this.clock.now();
const brokerDay = this.brokerCalendar.toTradingDay(now);

524. Example — Bad Clock

const today = new Date().toLocaleDateString();

for risk state.

525. Example — Good Log

logger.info(
  {
    event: "challenge.phase_reviewed",
    challengeId,
    phaseId,
    decision,
    actorId,
    correlationId,
  },
  "Challenge phase review completed",
);

526. Example — Bad Log

console.log("KYC", user, document, token);

527. Example — Good TODO

// TODO(PRODUCT-DECISION:SCALE-SHORTFALL):
// Define settlement accounting when Equity crosses +2% but forced
// market close realizes less than the target after spread/fees.

528. Example — Bad TODO

// TODO fix scaling

529. Code Review Checklist — General

Reviewer verifies:

clear responsibility
strict types
no any escape
correct module dependency
small/reviewable file
good naming
no hidden side effect
tests
docs

530. Code Review Checklist — Domain

invariants inside domain/policy
typed state
no framework dependency
Decimal
Clock
rule snapshot
explicit transition
typed error

531. Code Review Checklist — API

auth
authorization
Zod
stable DTO
stable error
pagination
idempotency
correlation
no ORM leak

532. Code Review Checklist — Database

constraint
index
transaction
lock
concurrency
numeric precision
migration
rollback

533. Code Review Checklist — Engine

no DB per tick
ownership
serialization
bid/ask
feed freshness
crossing
Decimal
hot-path cost
recovery

534. Code Review Checklist — Financial

ledger
idempotency
provider UNKNOWN
no double debit
no direct balance overwrite
audit

535. Code Review Checklist — Security

auth
permission
ownership
rate limit
CSRF
CORS
secret
PII
audit
re-auth

536. Code Review Checklist — Frontend

no authoritative rule duplication
shared contract
loading/error/reconnect
responsive
accessible
design tokens
no fake data

537. Code Review Checklist — Worker

idempotent
retry classification
provider operation ID
bounded attempts
reconciliation
queue isolation
observability

538. Code Review Checklist — Provider

validate unknown
normalize
timeout
retry
UNKNOWN
idempotency
redaction
mock parity

539. Code Review Checklist — Migration

forward compatibility
locking
backfill
existing rows
constraint
rollback/forward fix
restore impact

540. Security-Sensitive Paths

Require explicit review:

authentication
Admin TOTP
session rotation
payout
refund
ledger
payment webhook
KYC document access
risk
Engine ownership
Admin adjustment
platform mode
emergency close
provider credentials

541. Financial-Sensitive Paths

Require explicit tests for:

retry
duplicate
concurrency
crash before commit
crash after commit
provider timeout
reconciliation

542. Trading-Sensitive Paths

Require:

exact price side
gap
stale feed
command duplicate
position race
restart

543. Coding Standard Exceptions

A rule may be intentionally violated only when:

there is a clear technical reason
the exception is scoped
reviewers understand it
tests protect it
architecture is not silently changed

544. Exception Documentation

For meaningful exception include:

comment
PR explanation
ADR if architecture-level

545. No Style Exception for Convenience

"TypeScript complained" is not sufficient reason for any.

546. No Domain Exception for Deadline Pressure

Do not move risk formula into frontend because backend task is incomplete.

547. No Security Exception for Development Speed

Do not disable auth/CSRF/2FA in production-capable code path without safe environment guard.

548. No Financial Exception for Provider Simplicity

Do not treat timeout as failure just because provider SDK does.

549. Lint Suppression

Inline suppression must:

scope narrowly
explain why

Avoid file-wide disable.

550. TypeScript Suppression

Avoid:

@ts-ignore

Prefer:

@ts-expect-error

only when intentionally testing/handling known compiler behavior.

551. @ts-expect-error

Comment why.

Compiler should fail if error disappears.

552. ESLint Disable

Example:

// eslint-disable-next-line @typescript-eslint/no-explicit-any
// Provider SDK exposes an untyped callback; value is validated immediately below.

553. No Permanent Critical Suppression

Critical financial/security code should not accumulate suppressions.

554. Debug Code

Before merge remove:

console.log
temporary bypass
hardcoded user ID
hardcoded provider response
force status
fake success

555. Feature Mock

Mock provider is explicit configuration, not hidden fallback.

556. Production Mock Guard

Production must fail startup/config validation rather than silently use mock provider for critical real integration when forbidden.

557. Fallback Behavior

Every fallback must be documented.

Do not silently:

use stale price
skip KYC
approve payout
default network

558. Defensive Programming

Validate impossible external states.

Do not over-defensively re-check immutable internal state every line.

559. Assertions

Use assertions for programmer invariants.

Use domain errors for expected user/business failures.

560. Assertion Failure

Logs/alerts as internal defect.

561. Runtime Schema Boundaries

Zod schemas should live near contract/provider boundary.

Avoid defining ten duplicates.

562. Shared Contract Ownership

A shared schema should have one owning package.

563. Circular Contract Dependency

If package cycles arise, extract stable shared contract rather than deep-import.

564. API Error Codes

Use canonical Error Handling registry.

565. Realtime Event Names

Use canonical Realtime Events registry.

566. Domain Event Names

Stable and descriptive.

567. Audit Action Names

Stable and machine-queryable.

568. Metric Names

Follow Observability conventions.

569. Queue Names

Follow Deployment/Worker conventions.

570. Environment Names

Canonical:

local
test
staging
production

571. No prod vs production Drift

Config values should use one canonical vocabulary.

572. Runtime Modes

Use domain/system mode enum.

Do not derive authoritative mode from frontend env flag.

573. Status Names

Use canonical states exactly.

Example Payout:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
PAID
REJECTED
CANCELLED

574. Status Renaming

Requires:

docs
DB migration if persisted
API compatibility
tests
events
frontend

575. Constants Naming

Rule snapshot field:

dailyLossRate
maxDrawdownRate
scalpingProfitContributionLimit

better than:

limit1
value2

576. Units in Domain

Use explicit:

Decimal amount
Percentage rate
Milliseconds duration

577. Network Names

Normalize crypto network identifier through provider/payment contract.

Do not compare free-form user strings throughout code.

578. Symbol Names

Normalize through Market Data symbol mapping.

579. Currency

Use explicit currency/asset type.

Do not assume all amounts USD when ledger can include other asset metadata.

580. Big Lists

Use pagination/streaming/batching.

581. In-Memory Loops

Do not load millions of executions to calculate dashboard result per request.

Use read models/aggregates.

582. Reports/Exports

Run async if large.

583. Frontend Data Fetch

Avoid waterfall where parallel independent queries safe.

584. Cache Keys

Central prefix/version.

No collision between environments.

585. Redis Keys

Recommended structured names:

propfirm:v2:<env>:<domain>:...

or config-defined equivalent.

Do not embed sensitive data.

586. Redis TTL

Explicit when key should expire.

587. Durable Job State

Critical business workflow remains reconstructible from PostgreSQL.

588. Read Models

May denormalize for UI.

Authoritative writes still go through domain/application.

589. Materialized Views

Refresh strategy explicit.

Do not treat stale view as trading/risk truth.

590. SQL Views

Use for read convenience where helpful.

591. Admin Queries

Avoid using write-domain entity hydration for huge analytical tables.

Use optimized read models.

592. Support Queries

Return only fields Support permission allows.

593. KYC Queries

Use least privilege.

594. Fraud Queries

Do not surface internal linkage graph to unauthorized roles.

595. Error Copy

Server default message safe.

Frontend may map by stable code.

596. No Sensitive Error Details

Do not put:

other user ID
wallet owner
fraud reason
SQL constraint

in error details.

597. Error Recovery Action

Admin critical error may include typed next-safe action.

598. Reconciliation Code

Prefer dedicated use cases:

ReconcilePayout
ReconcilePayment
ReconcileEngineAccount

599. No Generic "Fix State"

Forbidden:

admin force set status

as recovery shortcut.

600. Administrative Corrections

Use domain-specific compensating operation.

601. Emergency Operations

Durable state machine.

Caller disconnect does not cancel.

602. Emergency Operation Code

Idempotent and restart-safe.

603. Deployment-Aware Code

Graceful startup/shutdown.

604. Startup

Validate:

config
required dependencies
schema compatibility
provider selection

for service.

605. Fail Fast

Invalid required config → startup failure.

606. Degraded Dependency

Optional dependency may mark degraded, not kill unrelated service.

607. Readiness

Do not mark READY before safe.

608. Version Metadata

Expose safe:

version
git SHA
build time
config revision

according to Observability.

609. Feature Branch Workflow

Recommended:

task
→ feature branch
→ implementation
→ tests
→ second review
→ fix
→ diff review
→ commit
→ merge

610. Multi-AI Workflow

When multiple AI agents contribute:

one agent implements
second agent audits
human/ChatGPT resolves conflicts

611. No Simultaneous Uncoordinated Same-File Edit

Avoid two agents editing same critical file in parallel without planned merge.

612. AI Handoff

Include:

scope
files changed
rules used
tests run
known risks
TBDs

613. Review Diff

Human should inspect:

schema
financial math
risk condition
auth
provider retry
deleted tests

before merge.

614. Documentation File Names

Keep numbered architecture docs stable.

615. Code Comment Language

English for shared codebase.

616. User-Facing Copy

Can be localized later; source keys stable.

617. No Emoji in Product UI

Design System rule.

Comments/commit messages should remain professional and searchable.

618. Accessibility Code Review

Do not waive accessibility for Admin/Support because "internal".

619. Responsive Code Review

No desktop-only assumptions for Trader portal.

620. Browser-Only API

Do not rely on browser behavior for security invariant.

621. Client Time

Client clock is display hint only.

Server/broker clock authoritative.

622. Client Price

Client-rendered quote not execution authority.

Engine quote authority.

623. Client Balance

Displayed balance not mutable client truth.

624. Client Command

Client sends intent, server validates.

625. Public Types

Keep package public API intentionally small.

626. Internal Types

Do not export by default.

627. DTO Naming

Examples:

RequestPayoutRequest
RequestPayoutResponse
TradingAccountSnapshotDto

Use project convention consistently.

628. Command vs DTO

DTO = transport.

Command = application intent.

Do not use transport DTO as domain entity.

629. Entity vs Record

Persistence record != domain entity.

630. Read Model

Purpose-built shape for UI/query.

631. Mapper

Explicit mapper between layers where complexity exists.

632. Mapper Tests

Critical conversions test:

Decimal
timestamp
status
sensitive field omission

633. Domain Events

Created after successful state transition in memory.

Persist/publish with transaction/outbox according to design.

634. Event Payload

Minimal required data.

Avoid huge entity snapshot.

635. Event PII

Minimize.

636. Event Version

Version external/realtime/integration events intentionally.

637. Internal Domain Event

May evolve more freely inside same deployment boundary but still test.

638. Error Cause

Preserve internal cause, strip public.

639. Provider Raw Payload Storage

If required for evidence, store securely with redaction/encryption policy.

Do not log full payload.

640. Support Attachments

Object storage only.

No binary blobs in primary DB unless explicitly designed.

641. KYC Documents

Private object storage.

Database stores metadata/reference.

642. Certificates

Generated artifact storage via object storage.

643. File Names

Do not put PII in storage object key.

644. Request Body Limits

Configured centrally.

Exact size from owning config/KYC docs.

645. JSON Parsing

Bound input size.

646. Regex

Avoid catastrophic backtracking.

647. User Search

Normalize/parameterize.

648. HTML

Escape user content by default.

649. Markdown/Rich Text

Sanitize if supported.

650. Support Message Rendering

No unsafe HTML injection.

651. Admin Reason

Treat as untrusted text.

652. CSV Export

Prevent CSV formula injection for user-supplied cells.

653. Download Headers

Use safe filename.

654. Cache-Control

Sensitive authenticated responses:

private/no-store

where required.

655. KYC Cache

Never public cache.

656. Auth Response Cache

No-store.

657. Error Response Cache

Security-sensitive errors no-store where appropriate.

658. Testing Production-Specific Code

Production guards/config must have tests.

659. NODE_ENV

Do not use as substitute for full:

APP_ENV

when environment semantics matter.

660. Local Default

Safe mock providers/local services only.

661. Test Default

Deterministic.

662. Staging Default

Provider sandbox.

663. Production Default

No unsafe mock fallback.

664. Lint Comment

Every suppression reviewed.

665. Naming TODOs

Use searchable prefix.

Examples:

TODO(PRODUCT-DECISION)
TODO(SECURITY)
TODO(PERF)

666. FIXME

Treat as issue requiring owner.

Do not normalize permanent FIXME.

667. Deprecated Code

Annotate:

/** @deprecated Use ... */

with migration path.

668. Deprecated API

Keep compatibility window.

669. Removed Code

Delete dead implementation, do not comment it out.

Git preserves history.

670. Copy-Paste Logic

Three similar blocks may indicate shared policy.

But do not abstract two lines just to avoid duplication if abstraction obscures domain differences.

671. Duplication Rule

Prefer:

duplicated trivial syntax

over:

wrong shared abstraction

672. Business Rule Duplication

Unlike trivial code, authoritative business rule should have one owning implementation.

673. Decimal Helper Duplication

Centralize.

674. Broker Time Duplication

Centralize.

675. Public ID Duplication

Centralize.

676. Error Registry Duplication

Centralize.

677. Realtime Contract Duplication

Centralize.

678. Security Policy Duplication

Centralize guards/policies.

679. Admin/Support UI Components

Share presentational components where permissions/behavior remain explicit.

Do not accidentally share privileged data hooks.

680. packages/ui

Presentational primitives only.

Do not put payout authorization/business logic inside UI package.

681. packages/shared

Pure cross-cutting helpers/value primitives.

682. packages/contracts

Types/schemas only.

No DB/provider implementation.

683. packages/database

Schema/migrations/repository infrastructure.

No frontend imports.

684. packages/providers

Provider interfaces/adapters.

No React.

685. packages/config

Typed config parsing/validation.

686. apps/api

Nest composition + application/domain modules.

687. apps/engine

Plain TS Engine.

No dependency on API/Nest runtime.

688. apps/worker

Background application processes/jobs.

689. apps/web

Public + Trader frontend.

690. apps/admin

SUPER_ADMIN frontend.

691. apps/support

Support frontend.

692. Cross-App Import

Apps should not import each other's private source.

Use packages/contracts/ui/shared.

693. Cross-Service HTTP

Only where architecture requires.

Do not call API from Engine for durable core state if direct port/repository architecture says otherwise.

694. Service Boundary

When introducing new network boundary, require architecture review.

695. Microservices

Do not split module into service because file is large.

696. Performance-Sensitive Collections

Use:

Map
Set
indexed arrays
symbol indexes
account indexes

where appropriate.

697. Avoid O(N) Global Tick Scan

Market tick should process relevant:

symbol
positions
pending triggers
accounts

through indexes.

698. Algorithmic Complexity

Document non-obvious hot-path complexity.

699. Allocation

Avoid excessive object creation in tick path if profiling shows issue.

700. Serialization Hot Path

Do not JSON serialize giant account state every tick.

701. Browser Quote Coalescing

Engine can process all valid ticks; UI delivery can coalesce.

702. Throttle Responsibility

Do not throttle authoritative risk evaluation because browser is throttled.

703. Readability in Hot Path

Performance optimization must remain documented/tested.

704. Benchmark

Micro-benchmark only for hot pure functions.

705. Load Test

Real system performance through k6/Artillery/Engine harness.

706. Capacity Claim

Do not claim:

1000 concurrent
25k positions

until measured.

707. Profiling Artifacts

Keep scripts/results when useful for regression.

708. Code Ownership

Critical modules should have clear reviewer/owner.

709. Review Rotation

Second-AI/human audit for critical modules.

710. Incident Fix

After incident:

reproduce
regression test
fix
review
deploy
postmortem

711. Hotfix

Do not skip:

typecheck
critical regression test
security review

unless impossible emergency, then follow-up immediately.

712. Release Notes

Behavior-changing code reflected in CHANGELOG.

713. Documentation Sync

Code and docs must not diverge.

714. Final Coding Principles

PropFirm V2 code should make the correct path obvious:

validated input
→ typed application command
→ authorized use case
→ domain invariant
→ transaction
→ durable state
→ outbox/provider operation
→ normalized response/event
→ observable outcome

Financial/trading code should make unsafe behavior difficult:

Decimal, not Number
typed ID, not raw string
Clock, not Date.now()
domain transition, not generic update
idempotent operation, not blind retry
provider adapter, not SDK leakage
row lock/constraint, not race hope
audit, not transient log
server authority, not frontend calculation

715. Final AI/Codex Enforcement

When AI generates or edits V2 code, it must check:

1. Which authoritative doc owns this behavior?
2. Which rule/state/error IDs apply?
3. Which layer should contain it?
4. Does it use strict types?
5. Does it use Decimal for money?
6. Does it use Clock for time?
7. Is validation at boundary?
8. Is domain invariant inside domain/application?
9. Is mutation transactional?
10. Is retry/idempotency defined?
11. Is concurrency safe?
12. Is provider uncertainty handled?
13. Is authorization server-side?
14. Is sensitive data protected?
15. Are logs/metrics safe?
16. Are tests added?
17. Are docs/contracts/migrations updated?
18. Does the change preserve V2 architecture?

If any critical answer is unknown:

stop
→ report the missing decision
→ do not invent the behavior

716. Acceptance Criteria

CODING-STANDARDS.md is implemented successfully when:

TypeScript strictness is enforced repo-wide;

casual any and unsafe assertions are blocked/reviewed;

domain packages do not depend on framework/infrastructure;

file/module responsibilities remain reviewable;

IDs, Money and time use central typed abstractions;

public ID formatting is centralized;

Zod validates external boundaries;

domain invariants remain server-side;

typed errors replace string matching;

Pino structured logging and redaction are used;

secrets never enter code/logs/frontend;

repositories express business intent;

application owns transactions;

critical mutations are idempotent/concurrency-safe;

provider SDK types stop at adapter boundary;

frontend does not duplicate authoritative business rules;

Tailwind/design tokens replace random visual values;

migrations are immutable after deployment;

main is protected and CI-required;

critical security/financial/risk changes receive explicit review;

AI agents read docs, preserve locked rules and stop on conflicts;

Definition of Done includes tests, docs, migrations, observability and deliberate error handling.

717. Explicit Non-Goals

This document does not require:

microservices
Kubernetes
a service mesh
GraphQL
100% code coverage
one class per file
one interface per file
DDD ceremony everywhere
repository abstraction for trivial immutable read
clever functional programming
custom crypto
frontend-calculated financial truth

718. Explicit TBDs

Remain implementation/toolchain decisions:

exact ESLint rule set
exact Prettier options
exact Node version pin once repo bootstrap is finalized
exact server-state frontend library/pattern
exact form library
exact mutation-testing adoption
exact property-testing library
exact public module export style
exact import-order plugin
exact source-map publication policy
exact PR size limits
exact code-owner mapping
exact CI coverage thresholds

These decisions may be made during repository implementation without changing the architectural rules in this document.

719. Final Rule

When choosing between:

shorter code

and:

clearer, safer, more auditable code

choose the second.

When choosing between:

fast implementation

and:

correct financial/trading behavior

choose correctness.

When a specification is unclear:

do not guess

When a provider outcome is uncertain:

do not repeat blindly

When a business rule is authoritative:

implement it once
test it directly
reuse it everywhere
