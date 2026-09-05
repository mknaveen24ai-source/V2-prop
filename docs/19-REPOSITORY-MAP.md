19 — Repository Map

Project: PropFirm V2
Status: Canonical monorepo ownership, placement, dependency and file-boundary specification
Package Manager: pnpm
Monorepo Orchestration: Turborepo
Language: strict TypeScript
Primary Rule: Every file must have one obvious owner and one obvious architectural layer.
Architecture: Six deployable applications + six shared packages + infrastructure/docs/tests/CI.
V1 Rule: V2 is a clean repository. No V1 import, volume, module, copied service, hidden compatibility layer or fallback is allowed unless an explicit migration task authorizes it.
Related Docs: 02-ARCHITECTURE.md, 05-DATABASE-DESIGN.md, 06-API-CONTRACTS.md, 07-AUTH-SECURITY.md, 08-RBAC-PERMISSIONS.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 14-ADMIN-PORTAL.md, 15-SUPPORT-WORKSPACE.md, 16-FRONTEND-UX.md, 17-DESIGN-SYSTEM.md, 18-CODING-STANDARDS.md, 20-TESTING-STRATEGY.md, 23-DEPLOYMENT-INFRA.md, 24-ENVIRONMENT-CONFIG.md, 25-REALTIME-EVENTS.md, 31-PROVIDER-INTEGRATIONS.md, AI-INSTRUCTIONS.md

1. Purpose

This document answers:

Where does this file belong?
Which application owns this capability?
Which package may be imported?
Which layer owns this business rule?
Where do provider SDK types stop?
Where do shared contracts live?
Where do tests live?
Where do deployment files live?
Which cross-app imports are forbidden?
When should code be promoted to a shared package?

The repository must remain navigable by:

human developers
Codex
Antigravity
CI
reviewers
incident responders

without requiring tribal knowledge.

2. Canonical Root

propfirm-v2/
├── apps/
│   ├── web/
│   ├── admin/
│   ├── support/
│   ├── api/
│   ├── engine/
│   └── worker/
├── packages/
│   ├── database/
│   ├── contracts/
│   ├── shared/
│   ├── ui/
│   ├── config/
│   └── providers/
├── infra/
├── docs/
├── tests/
└── .github/

Optional repository-root files:

package.json
pnpm-workspace.yaml
pnpm-lock.yaml
turbo.json
tsconfig.base.json
eslint.config.*
prettier.config.*
.env.example
.gitignore
README.md

Do not add a new root-level application folder because a feature feels important.

3. Root Ownership

apps/
→ deployable runtimes

packages/
→ reusable libraries/contracts/infrastructure packages

infra/
→ local/cloud/deployment infrastructure

docs/
→ canonical engineering/product specifications

tests/
→ cross-application/integration/E2E/load/security/failure test suites

.github/
→ repository automation and contribution controls

4. Deployable Applications

Canonical runtime units:

apps/web
apps/admin
apps/support
apps/api
apps/engine
apps/worker

Do not collapse them into one deployable monolith.

5. Shared Packages

Canonical packages:

packages/database
packages/contracts
packages/shared
packages/ui
packages/config
packages/providers

Do not create new shared package until ownership/reuse justifies it.

6. App-to-App Import Rule

Applications must not deep-import each other's source.

Forbidden:

import { approvePayout } from "../../admin/src/features/payouts/...";
import { engineState } from "../../engine/src/state/...";

Use:

packages/contracts
packages/shared
packages/ui
packages/providers
packages/config
network/API/realtime boundary

as appropriate.

7. Package Dependency Direction

Recommended:

apps/*
  ↓
packages/contracts
packages/shared
packages/ui
packages/config
packages/providers
packages/database

but each app may only import packages appropriate to its runtime.

Frontend apps must not import:

packages/database
server provider SDK adapters
server-only secrets/config

8. Domain Dependency Direction

Inside substantial backend capabilities:

presentation
→ application
→ domain

infrastructure
→ application/domain ports

Domain does not depend on infrastructure.

9. File Ownership Test

Before creating a file ask:

Which runtime uses it?
Which capability owns it?
Which layer owns it?
Is it actually shared?
Does it cross a process boundary?
Does it contain business logic or technical integration?

If those answers are unclear, reconsider the design before creating utils.ts.

10. apps/web Purpose

apps/web owns:

public marketing
Trader authentication UI
Trader portal
Trading terminal UI
Trader dashboards
Trader-facing KYC
Trader payouts
Trader competitions
Trader support
Trader settings
certificates
notification bell

It does not own authoritative trading/risk/financial calculations.

11. apps/web Canonical Shape

apps/web/
├── src/
│   ├── app/
│   │   ├── (public)/
│   │   ├── (auth)/
│   │   └── (trader)/
│   ├── features/
│   │   ├── dashboard/
│   │   ├── terminal/
│   │   ├── accounts/
│   │   ├── challenges/
│   │   ├── analytics/
│   │   ├── trades/
│   │   ├── competitions/
│   │   ├── kyc/
│   │   ├── payouts/
│   │   ├── certificates/
│   │   ├── support/
│   │   └── settings/
│   ├── components/
│   ├── hooks/
│   ├── lib/
│   ├── providers/
│   └── styles/
├── public/
├── tests/
└── package.json

hooks/ and providers/ are optional organization aids, not permission to place domain logic there.

12. apps/web/src/app

Owns Next.js routing/layout boundaries.

Examples:

(public)/
(auth)/
(trader)/

Do not put large feature implementations directly in route files.

13. Public Route Group

Potential:

(public)/
├── page.tsx
├── rules/
├── competitions/
├── transparency/
├── verify/
└── legal/

Only create routes defined by Product/Frontend docs.

14. Auth Route Group

Potential:

(auth)/
├── login/
├── register/
├── verify-email/
├── forgot-password/
└── reset-password/

Authentication authority remains API/Auth Security.

15. Trader Route Group

Maps to canonical Trader portal:

Dashboard
Trading Terminal
Accounts
Challenge Progress
Analytics
Trade History
Competitions
KYC
Payouts
Certificates
Support
Settings

No standalone Trading Journal.

No standalone Notifications page unless product changes.

16. apps/web/src/features/dashboard

Owns:

dashboard page composition
account summary cards
performance summary
recent activity
challenge/funded snapshot presentation

Does not calculate authoritative risk.

17. apps/web/src/features/terminal

Owns:

watchlist UI
chart UI
order ticket UI
positions UI
pending orders UI
trade history UI
realtime presentation
command submission UX
reconnect/snapshot UX

18. Terminal Forbidden Logic

Do not implement authoritative:

fill price
margin
risk breach
Challenge pass
position count enforcement
news restriction enforcement
scaling target

inside terminal.

19. Terminal Feature Shape

Recommended:

features/terminal/
├── api/
├── components/
├── hooks/
├── models/
├── realtime/
├── state/
├── utils/
└── index.ts

utils/ here contains presentation helpers only.

20. Terminal State

Allowed:

selected symbol
ticket form
panel size
tab selection
local optimistic pending indicator
latest server snapshot

Not allowed:

browser-authoritative Balance
browser-authoritative risk floor
browser-authoritative order book truth

21. apps/web/src/features/accounts

Owns:

account list
account selector
account details presentation
Funded mode presentation

22. apps/web/src/features/challenges

Owns:

Challenge progress
phase state
Daily Loss presentation
Max DD presentation
consistency display
scalping completion display
review status
reset UI

Server provides authoritative values.

23. apps/web/src/features/analytics

Owns analytical UI only.

No direct DB access.

24. apps/web/src/features/trades

Owns:

trade history
execution details
filters
pagination

25. apps/web/src/features/competitions

Owns:

competition catalog
registration UX
leaderboard display
prize/result display

Must distinguish real/test data only as API provides.

26. apps/web/src/features/kyc

Owns:

KYC form
upload UX
submission status
resubmission UX

Never expose object-storage credentials.

27. apps/web/src/features/payouts

Owns:

eligibility display
request form
wallet/network capture
status timeline
certificate link

No payout eligibility authority.

28. apps/web/src/features/certificates

Owns:

certificate list
download/view UX
verification navigation

29. apps/web/src/features/support

Owns Trader:

ticket list
ticket detail
message composer
attachments
support status

No internal Support notes.

30. apps/web/src/features/settings

Owns:

profile UI
security/session UI
theme/preferences

Authentication/session mutations remain API-owned.

31. apps/web/src/components

App-local reusable presentation components.

Examples:

trader-shell
account-selector
metric-card
route-loading

If reusable by Admin/Support too, consider packages/ui.

32. apps/web/src/lib

Technical application helpers only.

Examples:

api-client
auth-client
route helpers
query client
browser storage adapter

Forbidden:

business-rules.ts
risk-engine.ts
payout-eligibility.ts

33. apps/admin Purpose

Dedicated SUPER_ADMIN frontend.

No other Admin role is assumed at launch.

34. apps/admin Canonical Shape

apps/admin/
├── src/
│   ├── app/
│   ├── features/
│   │   ├── dashboard/
│   │   ├── command-center/
│   │   ├── activity/
│   │   ├── users/
│   │   ├── accounts/
│   │   ├── trades/
│   │   ├── market-exposure/
│   │   ├── risk/
│   │   ├── challenges/
│   │   ├── kyc/
│   │   ├── payments/
│   │   ├── refunds/
│   │   ├── payouts/
│   │   ├── scaling-reviews/
│   │   ├── finance/
│   │   ├── ledger/
│   │   ├── affiliates/
│   │   ├── coupons/
│   │   ├── competitions/
│   │   ├── analytics/
│   │   ├── support/
│   │   ├── certificates/
│   │   ├── fraud/
│   │   ├── transparency/
│   │   ├── providers/
│   │   ├── audit/
│   │   ├── system/
│   │   └── settings/
│   ├── components/
│   ├── hooks/
│   ├── lib/
│   └── providers/
└── package.json

Some adjacent features may share pages if Admin Portal ultimately combines them; directory ownership should remain explicit.

35. Admin dashboard

Analytical operational overview.

36. Admin command-center

Immediate operational actions/queues.

Do not turn it into generic "do anything" interface.

37. Admin activity

Owns cross-entity operational activity/timeline views.

Not durable audit authority.

38. Admin users

Owns:

user search
profile
status
account links
security summary

39. Admin accounts

Owns:

Challenge/Funded account views
account state
account events
adjustment entry points

40. Admin trades

Owns:

orders
positions
executions
trade evidence

41. Admin market-exposure

Owns:

aggregate exposure
symbol exposure
market/feed context

Read-only unless explicit Admin action exists elsewhere.

42. Admin risk

Owns:

breach evidence
risk state
warnings
reconciliation flags

43. Admin challenges

Owns:

review queues
phase review
reset administration
challenge product/admin views

44. Admin kyc

Owns manual KYC review.

45. Admin payments

Owns:

challenge payment records
confirmation
mismatch review
provider status

46. Admin refunds

Owns refund review/status if exposed separately.

47. Admin payouts

Owns payout review and state.

48. Admin scaling-reviews

Owns:

2/2 review queue
Approve
Hold
Reject → Continue/Fail

49. Admin finance

Owns high-level financial operational views.

50. Admin ledger

Owns:

ledger read models
transaction drilldown
balance adjustment evidence
reconciliation

No direct arbitrary ledger edit.

51. Admin affiliates

Owns affiliate:

profiles
codes
tiers/override
commissions
payout operations

52. Admin coupons

Owns coupon administration.

53. Admin competitions

Owns competition configuration/operations.

54. Admin analytics

Owns deeper platform analytics.

55. Admin support

May show Support operational oversight links/context.

It must not merge Support Agent permissions into Admin app architecture unintentionally.

56. Admin certificates

Owns certificate administration.

57. Admin fraud

Owns fraud cases/signals/identity-link review.

Signals are not automatic guilt.

58. Admin transparency

Owns configured transparency read models/public aggregate controls.

No fake metrics.

59. Admin providers

Owns safe provider health/config surfaces.

Never expose secrets.

60. Admin audit

Read/search durable audit.

61. Admin system

Owns:

platform mode
emergency controls
system health
critical operational controls

according to Admin/Auth/Incident docs.

62. Admin settings

Admin-safe configuration UI.

Mutable business configuration must be versioned/audited where required.

63. Admin App Forbidden Patterns

Do not place:

provider secret
DB client
ledger mutation SQL
Engine ownership code
KYC raw bucket credential

in frontend.

64. apps/support Purpose

Dedicated Support Agent frontend.

Separate identity, permissions and deployment.

65. apps/support Canonical Shape

apps/support/
├── src/
│   ├── app/
│   ├── features/
│   │   ├── workspace/
│   │   ├── queues/
│   │   ├── tickets/
│   │   ├── live-chat/
│   │   ├── customer-context/
│   │   ├── disputes/
│   │   ├── escalations/
│   │   ├── analytics/
│   │   ├── agents/
│   │   ├── canned-replies/
│   │   └── settings/
│   ├── components/
│   ├── hooks/
│   ├── lib/
│   └── providers/
└── package.json

66. Support workspace

Three-pane primary workspace:

queue/ticket list
conversation
customer context

67. Support queues

Owns:

queue filters
saved views
aging
SLA visibility

68. Support tickets

Owns:

ticket lifecycle
claim
release
transfer
assign
resolve
reopen

69. Support live-chat

Owns live support conversation UI.

70. Support customer-context

Owns safe read-only customer/account context.

Permissions are API-enforced.

71. Support disputes

Owns:

Trading dispute evidence display
Payout dispute context
Payment context
Challenge context

No ability to rewrite Engine/financial truth.

72. Support escalations

Owns:

escalation handoff
reason
target team/workflow
status

73. Support analytics

Owns Support operational analytics.

74. Support agents

Agent/team workload/presence UI.

75. Support canned-replies

Owns canned reply UX.

No AI auto-send.

76. Support Forbidden Patterns

Do not create:

admin-balance-adjustment.tsx
approve-payout.tsx
approve-challenge-phase.tsx
system-mode-toggle.tsx

in Support.

77. apps/api Purpose

NestJS modular monolith.

Owns application-facing server APIs and non-Engine domain workflows.

78. apps/api Canonical Capability Map

apps/api/src/
├── app/
├── auth/
├── users/
├── sessions/
├── accounts/
├── products/
├── challenges/
├── trading/
├── risk/
├── funded/
├── scaling/
├── payments/
├── refunds/
├── payouts/
├── ledger/
├── kyc/
├── affiliates/
├── coupons/
├── competitions/
├── certificates/
├── notifications/
├── support/
├── transparency/
├── fraud/
├── audit/
├── admin/
├── providers/
├── realtime/
├── system/
└── health/

79. API app

Composition root and cross-module bootstrap.

Potential:

app.module.ts
bootstrap.ts
global filters/interceptors
request context

Do not put business workflows here.

80. API auth

Owns:

login
registration authentication path
password verification
JWT issuance
2FA challenge orchestration
reauth
CSRF/security boundary helpers

81. API users

Owns user profile/lifecycle application behavior.

82. API sessions

Owns:

Trader session lifecycle
Admin session lifecycle
Support session lifecycle
refresh rotation/revocation
logout
logout-all

Implementation may be auth submodule if smaller, but responsibility must stay explicit.

83. API accounts

Owns general TradingAccount read/access orchestration.

Authoritative live trading mutations go to Engine boundary.

84. API products

Owns Challenge product catalog/read/admin configuration.

85. API challenges

Owns:

Challenge purchase activation
phase lifecycle
eligibility/review orchestration
reset lifecycle

Risk calculations themselves are shared/Engine-owned as specified.

86. API trading

Owns:

trading HTTP/Socket command boundary
TradingAccount authorization
command DTO mapping
Engine command forwarding
trade history/read models

It does not fill trades locally.

87. API risk

Owns:

risk read APIs
risk evidence retrieval
Admin/Support risk views
rule snapshot application orchestration

Live tick evaluation belongs in Engine.

88. API funded

Owns Funded lifecycle outside hot trading loop.

89. API scaling

Owns:

scaling review/application workflows
payout count read model
Admin scaling decision
baseline-generation lifecycle

Live target crossing belongs Engine.

90. API payments

Owns:

challenge payment intent
provider webhook normalization orchestration
confirmation
mismatch review

Provider SDK belongs adapter/package.

91. API refunds

Owns refund domain/application orchestration if separated.

92. API payouts

Owns:

eligibility request boundary
payout request
Admin review
state lifecycle
provider-operation orchestration

Provider transfer execution may run Worker.

93. API ledger

Owns:

financial posting application service
ledger reads
adjustment/correction workflows
reconciliation endpoints

94. API kyc

Owns:

KYC case/submission workflow
authorized upload issuance
Admin review
Funded KYC gate

95. API affiliates

Owns:

affiliate profiles
codes
attribution
commissions
commission reversal
affiliate payout application flow

96. API coupons

Owns coupon validation/redemption/admin orchestration.

97. API competitions

Owns:

competition config/lifecycle
registration
entries
ranking/finalization application behavior
prize workflow

Trading execution still Engine-owned.

98. API certificates

Owns certificate metadata/read/admin application flow.

Worker generates artifacts.

99. API notifications

Owns durable in-app notification state/API.

100. API support

Owns Support tickets/messages/assignments/SLA/customer-context APIs.

101. API transparency

Owns real durable public aggregates/read models.

102. API fraud

Owns:

fraud case lifecycle
signals
link queries
Admin review

No automatic guilt outside rules.

103. API audit

Owns durable audit read/search APIs and audit writing interfaces.

104. API admin

Owns Admin-surface composition/guards/read modules that genuinely span capabilities.

Do not turn admin/ into giant duplicate business layer.

105. API providers

Owns integration application coordination that is API-specific.

Raw SDK adapters should generally live under packages/providers or capability infrastructure if strictly local.

106. API realtime

Owns Socket.IO gateway, authorization and durable-state delivery mapping.

107. API system

Owns:

platform modes
emergency operation APIs
system settings application workflow

108. API health

Owns:

/live
/ready
/version
dependency health aggregation

No business rules.

109. API Module Standard Shape

For substantial capability:

payouts/
├── presentation/
│   ├── controllers/
│   ├── dto/
│   ├── presenters/
│   └── guards/
├── application/
│   ├── commands/
│   ├── queries/
│   ├── use-cases/
│   ├── services/
│   └── ports/
├── domain/
│   ├── entities/
│   ├── value-objects/
│   ├── policies/
│   ├── events/
│   ├── errors/
│   └── repositories/
├── infrastructure/
│   ├── persistence/
│   ├── providers/
│   ├── mappers/
│   └── read-models/
└── payout.module.ts

110. Small Module Rule

Small modules may collapse unnecessary folders.

Example:

health/
├── health.controller.ts
├── health.service.ts
└── health.module.ts

Do not create empty DDD folders for ceremony.

111. API Presentation Layer

May contain:

controllers
DTO schemas
presenters
Nest guards/decorators
Socket gateways

112. API Application Layer

May contain:

use cases
commands
queries
ports
transaction orchestration
authorization/use-case checks

113. API Domain Layer

May contain:

entities
value objects
policies
state transitions
domain events
domain errors
repository ports

No Nest/Drizzle/Redis/provider SDK.

114. API Infrastructure Layer

May contain:

Drizzle repositories
pg SQL
provider adapter implementations
Redis implementation
read models
mappers

115. Capability Public Boundary

Each substantial module should expose only intentional public types/use cases.

Do not import:

payouts/infrastructure/persistence/internal-row-mapper

from another capability.

116. Cross-Capability Call

Prefer:

application port
public use case
domain event/outbox
shared contract

depending synchronization need.

117. Avoid Circular Module Dependency

If:

payments ↔ affiliates ↔ challenges

forms cycle, use explicit application event/orchestration rather than forwardRef() everywhere.

118. forwardRef() Rule

Nest forwardRef() is a warning sign.

A rare bootstrap cycle may be tolerated, but business capability cycle should be redesigned.

119. API Shared Framework Code

Cross-module technical concerns may live:

apps/api/src/app/

or narrow:

apps/api/src/common/

only if carefully scoped.

Do not create generic common/services.

120. API Forbidden Paths

Forbidden examples:

apps/api/src/services/all-service.ts
apps/api/src/utils/business-rules.ts
apps/api/src/helpers/database.ts
apps/api/src/admin/admin-everything.service.ts
apps/api/src/trading/execution-engine.ts

121. apps/engine Purpose

Owns authoritative live:

market processing
trade execution
open/pending state
P&L/equity
risk evaluation
breach processing
scaling-target detection
reconciliation

122. Engine Canonical Shape

apps/engine/
├── src/
│   ├── app/
│   ├── market-data/
│   ├── execution/
│   ├── orders/
│   ├── positions/
│   ├── pricing/
│   ├── pnl/
│   ├── accounts/
│   ├── risk/
│   ├── scaling/
│   ├── state/
│   ├── ownership/
│   ├── reconciliation/
│   ├── realtime/
│   ├── persistence/
│   ├── providers/
│   └── health/
├── tests/
└── package.json

123. Engine Is Plain TypeScript

Do not make Engine depend on NestJS application runtime.

Explicit constructors/factories/ports are preferred.

124. Engine app

Composition/bootstrap only.

Examples:

engine-app.ts
engine-bootstrap.ts
shutdown.ts

No giant all-in-one Engine logic.

125. Engine market-data

Owns:

provider subscriptions
normalized tick intake
quote validation
sequencing
feed health
symbol quote state
staleness

126. Engine market-data Suggested Shape

market-data/
├── domain/
├── application/
├── adapters/
├── quote-store/
├── subscriptions/
└── health/

May collapse if smaller.

127. Engine execution

Owns:

command validation
executable price
spread markup
slippage
commission
swap hooks
fill generation
crossing semantics

128. Engine orders

Owns:

Market/Limit/Stop order state
pending order lifecycle
trigger indexes
cancellation

129. Engine positions

Owns:

position state
partial close
full close
SL/TP state
position count

130. Engine pricing

Owns pure:

bid/ask selection
effective quote
price adjustments
rounding/tick size

131. Engine pnl

Owns:

floating P&L
realized P&L
Equity
margin-related derived values where Engine-owned

132. Engine accounts

Owns hot TradingAccount runtime model.

133. Engine risk

Owns live:

Daily Loss
Challenge trailing DD
Funded static DD
news action enforcement/evidence
consistency/scalping aggregate updates where hot-path-owned
warnings
breach claim
risk evidence

134. Engine Risk Scalping Naming

Do not create:

scalping-violation-counter.ts
scalping-second-breach.ts

Current scalping is completion dilution gate.

135. Engine scaling

Owns live:

Equity target detection
target claim
lock
cancel pending
close open
settlement operation handoff

Durable review workflow remains API/application.

136. Engine state

Owns process-local hot stores/indexes.

Examples:

account-store
position-index
pending-trigger-index
symbol-account-index

137. Engine ownership

Initial implementation may be minimal because one Engine is authoritative.

Future:

lease
epoch
fencing
shard ownership

belongs here after ADR.

138. Engine reconciliation

Owns:

startup hydration
runtime/durable comparison
orphan detection
post-crash continuation
provider-state comparison

139. Engine realtime

Owns Engine-side event output/stream adapters if Engine emits to gateway/bus.

Browser Socket.IO surface authorization remains API realtime.

140. Engine persistence

Owns Engine-specific persistence adapters/repositories.

It may import packages/database.

141. Engine providers

Owns Engine-specific adapter composition/wrappers.

Shared provider contracts/adapters generally live packages/providers.

142. Engine health

Owns Engine:

/live
/ready
/version
readiness reasons

143. No DB Per Tick

Do not place repository call inside:

onTick
updateQuote
markPositionsForSymbol
evaluateRiskForTick

normal hot path.

144. No Global Tick Scan

Do not implement:

for every tick
→ scan every account
→ scan every position

Use indexes.

145. Engine File Size

Never:

apps/engine/src/engine.ts

as all-in-one 2,000-line engine.

146. Engine Concurrency Boundary

Per-account mutation should be serialized/owned.

Place serializers/command queues in:

accounts/
execution/
state/

with one clear owner.

147. Engine Provider Boundary

Raw BiQuote/SignalR, optional MT5/DWX and commercial-feed types stop before core Engine domain.

148. apps/worker Purpose

Owns asynchronous/background execution.

149. Worker Canonical Shape

apps/worker/
├── src/
│   ├── app/
│   ├── queues/
│   │   ├── critical-finance/
│   │   ├── email/
│   │   ├── notifications/
│   │   ├── certificates/
│   │   ├── payments/
│   │   ├── refunds/
│   │   ├── payouts/
│   │   ├── reconciliation/
│   │   ├── analytics/
│   │   ├── transparency/
│   │   ├── news-calendar/
│   │   ├── retention/
│   │   └── maintenance/
│   ├── outbox/
│   ├── scheduler/
│   ├── providers/
│   ├── reconciliation/
│   └── health/
└── package.json

Queue names may consolidate physically; responsibility remains explicit.

150. Worker critical-finance

Use for critical real-money/background operations where queue separation is useful.

Examples:

payout provider submit
refund provider submit
financial reconciliation

151. Worker email

Email delivery jobs.

152. Worker notifications

In-app/realtime/email orchestration jobs where appropriate.

153. Worker certificates

Certificate rendering/generation/storage.

154. Worker payments

Payment provider polling/reconciliation.

155. Worker refunds

Refund provider operations/reconciliation.

156. Worker payouts

Payout provider send/reconciliation.

157. Worker reconciliation

Cross-domain scheduled reconciliation.

158. Worker analytics

Heavy async analytics/read model refresh.

Must not starve critical finance.

159. Worker transparency

Public real aggregate refresh.

160. Worker news-calendar

Economic calendar synchronization.

161. Worker retention

Retention/anonymization/cleanup jobs.

162. Worker maintenance

Low-priority operational maintenance only.

163. Worker outbox

Transactional outbox publisher/dispatcher.

164. Worker scheduler

Schedule registration only.

Do not embed entire business workflow in cron callback.

165. Worker Business Rule

Worker orchestrates:

load state
call application/domain use case
record result

It must not duplicate Challenge/Payout/Risk formulas.

166. Worker Job Payload

Prefer:

IDs
operation IDs
event version
minimal immutable metadata

not giant stale entity snapshots.

167. packages/contracts Purpose

Cross-process/shared transport contracts.

No database or provider implementation.

168. Contracts Canonical Shape

packages/contracts/
├── src/
│   ├── api/
│   ├── realtime/
│   ├── events/
│   ├── errors/
│   ├── ids/
│   ├── states/
│   └── schemas/
├── package.json
└── tsconfig.json

169. Contracts api

Owns shared API request/response DTO schemas/types.

170. Contracts realtime

Owns Socket event names/envelopes/schemas.

171. Contracts events

Owns integration event contracts crossing module/process boundaries.

172. Contracts errors

Owns canonical public error-code registry/schema.

173. Contracts ids

Owns public/shared ID wire types where useful.

Internal branded domain IDs may live packages/shared if not transport-specific.

174. Contracts states

Owns canonical wire state unions if used across clients.

175. Contracts schemas

Shared generic schemas only.

Do not create one unowned junk schema folder.

176. Contracts Forbidden Imports

Must not import:

Drizzle
pg
Redis
BullMQ
Socket.IO server internals
provider SDK
React
Next.js server secret/config

177. Contract Direction

Both producer and consumer depend on contract.

Contract must not depend on either implementation.

178. Contract DTO vs Domain Entity

Do not use API DTO as domain entity.

179. packages/database Purpose

Owns PostgreSQL schema/migrations/client/low-level persistence infrastructure.

180. Database Canonical Shape

packages/database/
├── src/
│   ├── schema/
│   │   ├── identity/
│   │   ├── commerce/
│   │   ├── challenges/
│   │   ├── trading/
│   │   ├── risk/
│   │   ├── funded/
│   │   ├── finance/
│   │   ├── compliance/
│   │   ├── support/
│   │   ├── competitions/
│   │   └── operations/
│   ├── migrations/
│   ├── client/
│   ├── transactions/
│   ├── locks/
│   ├── queries/
│   └── test-utils/
└── package.json

Physical schema grouping may consolidate; capability ownership must remain discoverable.

181. Database identity

Potential tables:

users
profiles
Trader/Admin/Support sessions
credentials/security events

182. Database commerce

Potential:

challenge orders
payments
coupons
affiliates

183. Database challenges

Potential:

products
phase templates
challenges
phases
attempts
reviews

184. Database trading

Potential:

trading_accounts
orders
positions
executions
account_events

185. Database risk

Potential:

daily_risk_state
drawdown_state
risk_breaches
news_rule_events
scalping aggregates
consistency aggregates

186. Database funded

Potential:

funded instances
resets
scaling generations/cycles/reviews

187. Database finance

Potential:

payouts
refunds
ledger
balance adjustments
provider transfers

188. Database compliance

Potential:

KYC
fraud
identity signals
country restrictions

189. Database support

Potential:

tickets
messages
assignments
SLAs
canned replies
escalations

190. Database competitions

Potential:

competitions
entries
rank snapshots
prizes

191. Database operations

Potential:

audit
outbox
idempotency
configuration
platform modes
reconciliation

192. Database migrations

Immutable deployed migration history.

193. Database client

Owns:

pool creation
Drizzle client
connection lifecycle

194. Database transactions

Owns transaction helper/manager abstractions.

195. Database locks

Owns reusable low-level lock primitives.

No business-specific god lock helper.

196. Database queries

Optional optimized reusable persistence/read queries.

Keep domain ownership visible.

197. Database test-utils

Only test infrastructure:

test DB create/reset
fixtures integration helper
transaction harness

Must refuse production.

198. Database Package Forbidden

No:

React
Next pages
provider SDK
business UI
email sending
Socket broadcasting

199. Repository Implementations

Can live:

apps/api/<capability>/infrastructure/persistence
apps/engine/persistence

while packages/database owns schema/client/shared DB primitives.

Do not force all domain repositories into packages/database.

200. packages/providers Purpose

Provider interfaces and adapter implementations.

201. Providers Canonical Shape

packages/providers/
├── src/
│   ├── market-data/
│   │   ├── market-data-provider.ts
│   │   ├── normalized-tick.ts
│   │   ├── symbol-registry.ts
│   │   ├── mock/
│   │   ├── biquote/              # adapter, SignalR transport and BiQuote-only symbol mapping
│   │   ├── commercial/ [future]
│   │   └── mt5-dwx/ [optional future]
│   ├── payments/
│   ├── payouts/
│   ├── email/
│   │   ├── email-provider.ts
│   │   ├── mock/
│   │   └── resend/
│   │       ├── resend-email-provider.ts
│   │       ├── resend-client.ts
│   │       └── resend-schemas.ts
│   ├── storage/
│   ├── sms/
│   └── economic-calendar/
└── package.json

202. Market Data Providers

Local/test:

MockMarketDataProvider

Selected live:

BiQuoteMarketDataProvider

The shared MarketDataProvider contract and canonical launch registry use canonical V2 symbols only.
Concrete adapters own provider-native mappings; MockMarketDataProvider has no BiQuote alias knowledge.

Future/optional:

CommercialFeedProvider
Mt5DwxMarketDataProvider

203. Payment Provider

Challenge purchase/payment rail adapters.

Selected: BtcpayServerPaymentProvider (production config PENDING)

Location:

packages/providers/src/payments/
├── payment-provider.ts
├── mock/
└── btcpay-server/
    ├── btcpay-server-payment-provider.ts
    ├── btcpay-client.ts
    ├── btcpay-schemas.ts
    ├── btcpay-mapper.ts
    ├── btcpay-errors.ts
    ├── btcpay-webhook-verifier.ts
    ├── btcpay-types.ts
    └── __tests__/

Payment application business flow: apps/api/src/payments/
Worker reconciliation: apps/worker/src/queues/payments/

Forbidden:
  apps/api/src/btcpay/       (do not create provider shortcuts in application)
  apps/web/src/lib/btcpay.ts (do not leak provider into frontend)

204. Payout Provider

Funded/Affiliate payout rail adapters.

Do not conflate payment and payout interfaces merely because both use crypto.

205. Permanent Manual KYC Ownership

KYC verification is not a provider package/category. `apps/api/kyc/` owns the future authenticated
application/domain workflow and `packages/database/src/schema/compliance/` owns the four-table Day
11 persistence contract. Do not create a KYC provider interface, adapter, SDK, webhook, polling or
provider configuration. `packages/providers/storage/` remains valid for private KYC document
objects.

206. Email Provider

Email adapter.

207. Storage Provider

Object storage adapter.

208. SMS Provider

Deferred/optional.

Do not build unused provider surface by default.

209. Economic Calendar Provider

News event/calendar source.

Separate from market-data provider unless a provider intentionally implements both interfaces.

210. Provider Adapter Internal Shape

Recommended:

payments/provider-x/
├── client.ts
├── schemas.ts
├── mapper.ts
├── errors.ts
├── provider.ts
└── fixtures/

211. Provider Raw Type Boundary

Raw SDK types stay inside adapter folder.

212. Provider Schema

Validate raw unknown response before normalization.

213. Provider Mock

Mock implements same interface.

214. Provider Contract Tests

May live:

packages/providers/src/<domain>/__tests__/

and cross-provider conformance under root tests.

215. packages/shared Purpose

Focused pure cross-cutting primitives.

216. Shared Canonical Shape

packages/shared/
├── src/
│   ├── decimal/
│   ├── money/
│   ├── percentage/
│   ├── time/
│   ├── ids/
│   ├── results/
│   ├── invariants/
│   ├── pagination/
│   └── safe-json/
└── package.json

Only create directories actually needed.

217. Shared decimal

Decimal construction/serialization utilities.

218. Shared money

Money value object/primitives.

219. Shared percentage

Explicit percent/ratio handling.

220. Shared time

Clock
BrokerClock
BrokerTradingDay
duration helpers

221. Shared ids

branded IDs
public ID formatting primitives
UUID generation abstraction

as appropriate.

222. Shared results

Generic Result/error utility only if used broadly.

223. Shared invariants

Generic invariant/assert helper only.

Do not put business Challenge invariants here.

224. Shared pagination

Reusable cursor helpers if truly cross-surface/server.

225. No misc.ts

Forbidden:

packages/shared/src/misc.ts
packages/shared/src/utils.ts
packages/shared/src/helpers.ts

as dumping grounds.

226. Shared Promotion Rule

Promote code to packages/shared only if:

at least two independent owners need exact same primitive
primitive is stable
primitive is not capability-specific
dependency graph improves

227. Do Not Share Too Early

Duplicated 5-line UI helper is not automatically shared package material.

228. packages/ui Purpose

Cross-app presentational UI primitives.

229. UI Canonical Shape

packages/ui/
├── src/
│   ├── tokens/
│   ├── primitives/
│   ├── layout/
│   ├── data-display/
│   ├── feedback/
│   ├── forms/
│   ├── charts/
│   └── trading/
└── package.json

230. UI tokens

Design-system tokens/interfaces.

231. UI primitives

Restyled:

button
input
dialog
drawer
tooltip
tabs

built on shadcn/Radix where selected.

232. UI layout

Shared shells/layout primitives only if truly reusable.

Do not share Trader/Admin navigation logic accidentally.

233. UI data-display

table primitives
metric display
status badge
empty state

234. UI feedback

toast
alert
skeleton
error block

235. UI forms

Presentation/form primitives.

No business validation authority.

236. UI charts

Shared Recharts wrappers/design tokens.

237. UI trading

Reusable visual trading primitives only.

No Engine calculations.

238. UI Forbidden

No:

API authorization
DB access
payout eligibility
Challenge pass calculation
JWT parsing authority
provider SDK

239. packages/config Purpose

Typed environment/config parsing.

240. Config Canonical Shape

packages/config/
├── src/
│   ├── env/
│   ├── common/
│   ├── web/
│   ├── admin/
│   ├── support/
│   ├── api/
│   ├── engine/
│   ├── worker/
│   ├── providers/
│   └── frontend/
└── package.json

frontend/ may be split into web/admin/support-specific public schemas.

241. Config env

Core parser/classification helpers.

242. Config common

Shared server-safe non-secret schema pieces.

243. Config Per-Service

Each runtime imports only required configuration.

244. Config providers

Conditional provider credential schemas.

245. Config Frontend Rule

Only explicitly public values exported to browser.

246. No Raw process.env

Outside config/bootstrap boundary.

247. Product Configuration

Mutable business configuration does not belong as hardcoded source file under config.

Examples:

Challenge catalog
coupon config
competition config
symbol allowlist
affiliate threshold

live in DB/admin-managed versioned config.

248. infra Purpose

Deployment/infrastructure only.

No business rules.

249. Infra Canonical Shape

infra/
├── docker/
├── nginx/
├── gcp/
├── scripts/
├── monitoring/
├── local/
└── runbooks-support/

Only create subfolders needed.

Operational incident runbooks themselves remain in docs/33-INCIDENT-RUNBOOKS.md.

250. infra/docker

Owns:

Dockerfiles if centralized
Compose files
image helper scripts

App-local Dockerfiles may remain app root if deployment tooling prefers.

251. infra/nginx

Reverse proxy configuration where Nginx used.

252. infra/gcp

GCP deployment definitions/scripts.

Do not lock Kubernetes/GKE unless ADR chooses it.

253. infra/scripts

Infrastructure/bootstrap scripts.

Not product business scripts.

254. infra/monitoring

Dashboard/alert/metrics config as code where supported.

255. Infra Forbidden

Never place:

risk formula
Challenge rules
payout calculation
affiliate tier logic

inside shell/Terraform/deployment config.

256. tests Purpose

Cross-package/system verification.

257. Root Tests Canonical Shape

tests/
├── contract/
├── integration/
├── e2e/
│   ├── trader/
│   ├── admin/
│   └── support/
├── engine/
├── failure/
├── migration/
├── load/
├── security/
├── fixtures/
├── factories/
└── scenarios/

Unit tests may live near source.

258. tests/contract

Cross-service/API/provider/realtime contract tests.

259. tests/integration

Multi-package real DB/Redis/application integration.

260. tests/e2e/trader

Playwright Trader/public flows.

261. tests/e2e/admin

Admin Playwright.

262. tests/e2e/support

Support Playwright.

263. tests/engine

Repository-level Engine scenarios if not kept app-local.

264. tests/failure

Failure injection:

DB
Redis
providers
Engine crash
worker crash
network uncertainty

265. tests/migration

Schema upgrade/backfill/compatibility tests.

266. tests/load

k6/Artillery/Engine load harness.

267. tests/security

Cross-surface:

IDOR
JWT
CSRF
CORS
rate limit
file access
role escalation

268. tests/fixtures

Sanitized fixtures.

No production PII/secrets.

269. tests/factories

Cross-domain test builders when genuinely reused.

270. tests/scenarios

Deterministic Engine/Risk/provider scenario fixtures.

271. Unit Test Placement

Prefer near source:

money.test.ts
risk-policy.test.ts
payout.test.ts

272. App Integration Tests

May live inside app:

apps/api/test/
apps/engine/tests/
apps/worker/test/

if tightly coupled to runtime.

Root tests/ is for cross-app/system ownership.

273. No Test Business Fork

Test helpers must not reimplement formulas with a second hidden rule engine.

Use independent oracle carefully for correctness, but keep expected formula explicit.

274. docs Purpose

Canonical V2 specifications.

275. Docs Canonical Root

docs/
├── 00-PROJECT-OVERVIEW.md
├── 01-PRODUCT-REQUIREMENTS.md
├── 02-ARCHITECTURE.md
├── 03-DOMAIN-MODEL.md
├── 04-BUSINESS-RULES.md
├── 05-DATABASE-DESIGN.md
├── 06-API-CONTRACTS.md
├── 07-AUTH-SECURITY.md
├── 08-RBAC-PERMISSIONS.md
├── 09-TRADING-ENGINE.md
├── 10-RISK-ENGINE.md
├── 11-CHALLENGE-RULES.md
├── 12-PAYMENTS-PAYOUTS.md
├── 13-KYC-COMPLIANCE.md
├── 14-ADMIN-PORTAL.md
├── 15-SUPPORT-WORKSPACE.md
├── 16-FRONTEND-UX.md
├── 17-DESIGN-SYSTEM.md
├── 18-CODING-STANDARDS.md
├── 19-REPOSITORY-MAP.md
├── 20-TESTING-STRATEGY.md
├── 21-ERROR-HANDLING.md
├── 22-OBSERVABILITY.md
├── 23-DEPLOYMENT-INFRA.md
├── 24-ENVIRONMENT-CONFIG.md
├── 25-REALTIME-EVENTS.md
├── 26-DATA-INTEGRITY.md
├── 27-LEDGER-FINANCIAL-MODEL.md
├── 28-MARKET-DATA.md
├── 29-COMPETITIONS.md
├── 30-NOTIFICATIONS.md
├── 31-PROVIDER-INTEGRATIONS.md
├── 32-PERFORMANCE-SCALING.md
├── 33-INCIDENT-RUNBOOKS.md
├── 34-ADR/
├── 35-CERTIFICATES.md
├── 36-AFFILIATES.md
├── 37-COUPONS.md
└── 38-TRANSPARENCY.md

Repository may also contain:

AI-INSTRUCTIONS.md
BUSINESS-MODEL.md
CHANGELOG.md
ROADMAP.md

either under docs/ or root according to project bootstrap decision. Pick one convention and keep it stable.

276. ADR Shape

docs/34-ADR/
├── README.md
├── 0001-<decision>.md
├── 0002-<decision>.md
└── ...

277. ADR Required For

Material architecture changes such as:

Kubernetes
new primary DB
Engine sharding/fencing
new event bus
auth trust-model change
major provider architecture change
multi-region

278. .github Purpose

Repository automation and contribution policy.

279. GitHub Canonical Shape

.github/
├── workflows/
│   ├── ci.yml
│   ├── e2e.yml
│   ├── security.yml
│   ├── load.yml
│   └── deploy.yml
├── pull_request_template.md
└── CODEOWNERS

Load workflow may be manual/scheduled rather than every PR.

280. ci.yml

Recommended:

install
format
lint
typecheck
unit
integration subset
contract
build

281. e2e.yml

Playwright critical flows.

282. security.yml

Dependency/static/security checks.

Can be folded into ci.yml if simpler.

283. load.yml

Controlled performance test.

Never accidental production load.

284. deploy.yml

Staging deploy + controlled production promotion.

285. CODEOWNERS

Critical path ownership.

At small-team stage may map broad areas, but file should make review expectations explicit.

286. Root package.json

Owns workspace scripts only.

Do not put application business dependency in root merely for convenience.

287. pnpm-workspace.yaml

Includes:

apps/*
packages/*

and any intentionally shared tool workspace.

288. turbo.json

Owns task dependency/cache graph.

289. Base TypeScript Config

Root:

tsconfig.base.json

contains shared strict options.

Each package extends it.

290. Lint/Format Config

Root-shared:

eslint.config.*
prettier.config.*

unless package-specific override justified.

291. No Duplicate Tool Config Drift

Do not create six unrelated ESLint configurations.

292. Package package.json

Each app/package declares only dependencies it owns.

293. Workspace Imports

Use:

workspace:*

where project convention chooses.

294. Package Public Exports

Each shared package should expose intentional exports in:

package.json exports

or controlled root index.

295. No Deep Private Imports

Forbidden:

import { internal } from "@propfirm/providers/src/payouts/provider-x/client";

outside owning package.

296. Import Boundary Matrix

apps/web may import:

contracts
shared browser-safe pieces
ui
frontend/public config

Not:

database
server provider adapters
server config secrets
Engine source

297. apps/admin Import Matrix

Same frontend restrictions.

298. apps/support Import Matrix

Same frontend restrictions.

299. apps/api Import Matrix

May import:

contracts
shared
config
database
providers

No frontend app source.

300. apps/engine Import Matrix

May import:

contracts where process/event contracts needed
shared
config
database
providers

No Next/Nest runtime dependency by default.

301. apps/worker Import Matrix

May import:

contracts
shared
config
database
providers

and selected application modules only if architectural packaging makes them reusable without importing Nest/bootstrap internals.

302. Application Logic Reuse With Worker

If Worker needs same business use case as API, avoid importing an initialized Nest app.

Options:

extract pure application/domain package/module
instantiate shared use case dependencies
invoke through durable command/API boundary

Choose one intentionally.

303. API/Engine Boundary

Do not import Engine process-local hot state into API.

Communication uses:

typed command/query boundary
durable state
internal transport

according to architecture.

304. Engine/Worker Boundary

Worker does not directly mutate Engine memory.

Use durable state/command/reconciliation interfaces.

305. Frontend/Database Boundary

No frontend direct PostgreSQL.

306. Frontend/Provider Boundary

No frontend direct payment/payout/MT5 provider secret call unless provider intentionally exposes public client-side capability and Security approves.

307. Provider/Domain Boundary

Provider adapter normalizes before domain.

308. Shared/Domain Boundary

Do not move domain-specific policy to packages/shared just to share between API/Engine.

If truly same domain logic must run in both, create an architecture-owned domain package only through explicit decision rather than misusing shared.

309. New Package Rule

A seventh package may be justified if:

clear bounded responsibility
two or more consumers
cannot belong safely to existing package
dependency direction improves
architecture docs updated

Examples could eventually include:

packages/domain
packages/testing

but they are not part of the locked initial structure unless deliberately added.

310. No Premature packages/domain

Current initial architecture does not require a single giant global domain package.

Capability-local domain is preferred until reuse proves otherwise.

311. No Generic packages/core

Avoid unbounded:

packages/core
packages/common
packages/utils

without precise purpose.

312. Cross-Cutting Primitive Rule

If exactly same primitive is needed in:

API
Engine
Worker

and is framework-independent, packages/shared is appropriate.

Examples:

Decimal
Clock
IDs
Result

313. Cross-Process Contract Rule

If data crosses process/browser boundary, packages/contracts is appropriate.

Examples:

API DTO
realtime event
error code
integration event

314. Persistence Rule

If code is PostgreSQL-specific, it belongs:

packages/database
or capability infrastructure using database package

not packages/shared.

315. Provider Rule

If code depends on external provider SDK/API, it belongs under:

packages/providers
or capability infrastructure/provider adapter

not domain.

316. UI Rule

If code renders UI and is reusable across frontend apps, consider packages/ui.

317. Config Rule

If code parses deployment/runtime environment, packages/config.

318. Business Rule Rule

If code decides product behavior, it belongs in owning domain/application/Engine policy.

Not:

packages/ui
infra
config
frontend lib
provider adapter

319. Naming Conventions

Files:

kebab-case.ts
kebab-case.tsx

320. Test File Naming

Recommended:

*.test.ts
*.test.tsx
*.spec.ts

Choose consistent convention by test layer.

321. Module File

Nest module:

payout.module.ts

322. Controller File

payout.controller.ts
admin-payout.controller.ts

323. Use Case File

request-payout.use-case.ts
approve-payout.use-case.ts

or class naming convention chosen by Coding Standards.

324. Policy File

payout-eligibility.policy.ts
daily-loss.policy.ts

325. Repository Interface

payout.repository.ts

under domain/application port.

326. Repository Implementation

drizzle-payout.repository.ts

under infrastructure.

327. Mapper

payout.mapper.ts

328. DTO

request-payout.dto.ts

329. Event

payout-paid.event.ts

330. Error

payout-not-eligible.error.ts

if per-class errors are used.

331. Provider Adapter

coin-provider.adapter.ts

or provider-specific naming.

332. Queue Processor

payout-reconciliation.processor.ts

333. Scheduler

economic-calendar.scheduler.ts

334. No Ambiguous Names

Avoid:

manager.ts
handler.ts
service.ts
helper.ts
utils.ts
common.ts

without domain/action qualifier.

335. index.ts

Use only for intentional public exports.

336. No Giant Barrels

Do not export every internal file from every directory.

337. Circular Dependency Prevention

Use:

ports
events
contract package
application orchestration

rather than bidirectional deep imports.

338. Feature Ownership Example — Payout Request

Files likely belong:

apps/web/features/payouts/
→ form/status UX

apps/api/payouts/
→ request application/domain

packages/database/
→ payout schema

packages/providers/payouts/
→ provider adapter

apps/worker/queues/payouts/
→ async provider operation

packages/contracts/api/payouts/
→ DTO

packages/contracts/errors/
→ stable codes

tests/
→ concurrency/E2E/provider failure

339. Feature Ownership Example — Market Tick

packages/providers/market-data/
→ provider normalization

apps/engine/market-data/
→ feed state/current quote

apps/engine/pricing/
→ executable side

apps/engine/pnl/
→ P&L

apps/engine/risk/
→ risk evaluation

apps/api/realtime/
→ authorized browser delivery

apps/web/features/terminal/realtime/
→ render

340. Feature Ownership Example — Challenge Daily Reset

apps/engine/risk/
→ live/current risk state logic

packages/shared/time/
→ broker-day primitive

packages/database/schema/risk/
→ durable daily state

apps/worker/
→ missed/scheduled reconciliation if architecture needs

apps/api/risk/
→ read/Admin evidence API

apps/web/features/challenges/
→ display

341. Feature Ownership Example — Payment Confirmation

packages/providers/payments/
→ webhook normalization

apps/api/payments/
→ confirmation transaction

apps/api/challenges/
→ Challenge creation application path

apps/api/affiliates/
→ commission application path

packages/database/
→ payment/provider-event/idempotency schema

apps/worker/queues/payments/
→ polling/reconciliation

packages/contracts/
→ API/provider event contracts

342. Feature Ownership Example — Payout Provider Unknown

packages/providers/payouts/
→ UNKNOWN normalization

apps/worker/queues/payouts/
→ reconciliation

apps/api/payouts/
→ durable state/read/admin flow

packages/database/finance/
→ provider operation

apps/admin/features/payouts/
→ display next safe action

tests/failure/
→ timeout/reconcile/no-resend

343. Feature Ownership Example — KYC

apps/web/features/kyc/
→ Trader upload UI

apps/admin/features/kyc/
→ review UI

apps/api/kyc/
→ workflow/permission

packages/providers/storage/
→ object storage

packages/database/compliance/
→ metadata/case

tests/security/
→ access isolation

344. Feature Ownership Example — Support Trading Dispute

apps/support/features/disputes/
→ Support UI

apps/api/support/
→ ticket/context API

apps/api/trading/
→ execution evidence read

apps/api/risk/
→ risk evidence read

apps/engine/
→ original execution/risk evidence production

packages/database/
→ durable evidence

345. Feature Ownership Example — Scaling Target

apps/engine/scaling/
→ Equity target detection and lock/close sequence

apps/api/scaling/
→ durable review/application

apps/api/payouts/
→ qualifying payout

packages/database/funded/
→ cycles/generations/reviews

apps/admin/features/scaling-reviews/
→ Admin decision

apps/web/features/accounts/challenges/
→ Trader progress presentation

346. Feature Ownership Example — Emergency Close

apps/admin/features/system/
→ request UI

apps/api/system/
→ authorization/reauth/durable operation

packages/database/operations/
→ operation state/audit

apps/engine/
→ account close execution

apps/worker/
→ recovery/retry only if architecture assigns

packages/contracts/
→ operation status/errors

347. Feature Ownership Example — Notification

apps/api/notifications/
→ durable notification

apps/worker/queues/notifications/
→ delivery orchestration

packages/providers/email/
→ email provider

apps/api/realtime/
→ realtime emission

apps/web/
→ notification bell

348. Feature Ownership Example — Competition

apps/web/features/competitions/
apps/admin/features/competitions/
apps/api/competitions/
packages/database/competitions/
apps/engine/
→ competition trading only if using Engine account/risk profile
apps/worker/
→ finalization/prize/reconciliation if async

349. Source-of-Truth Placement

Durable business truth:

PostgreSQL

Implementation lives through:

packages/database
+ owning application/domain

350. Hot Truth Placement

Live Engine hot state:

apps/engine/state

reconstructible from durable/provider state.

351. Ephemeral Coordination

Redis-related implementations belong:

apps/api/infrastructure
apps/worker
apps/engine coordination

or shared infrastructure wrapper if justified.

Redis is not financial truth.

352. Socket.IO Placement

API/browser gateway:

apps/api/realtime

Client Socket handling:

apps/*/features/.../realtime

Shared schemas:

packages/contracts/realtime

353. BullMQ Placement

Queue processors:

apps/worker

Shared queue contract/name may live:

packages/contracts/events

or narrow shared server package if needed.

354. Object Storage Placement

Adapter:

packages/providers/storage

Usage:

apps/api/kyc
apps/api/support
apps/worker/certificates
apps/worker/exports

355. Selected Market-Data Placement

Shared BiQuote adapter:

packages/providers/src/market-data/biquote

This directory owns BiQuote-specific two-way symbol aliases and transport calls. The provider-neutral
launch registry remains in `packages/providers/src/market-data/symbol-registry.ts`; Engine integration
must not import or reproduce BiQuote aliases.

Engine integration/composition:

apps/engine/src/modules/market-data

Deployment:

Engine outbound HTTPS/SignalR to biquote.io. An optional future MT5/DWX adapter would use an isolated
host under infrastructure ownership.

Separate external host not inside repo app runtime.

356. Mock Market Data Placement

packages/providers/market-data/mock

Scenario fixtures:

tests/scenarios
apps/engine/tests/scenarios

357. Economic Calendar Placement

Provider:

packages/providers/economic-calendar

Sync worker:

apps/worker/queues/news-calendar

Domain rule relevance:

apps/engine/risk

358. Public ID Formatting Placement

Core formatter:

packages/shared/ids

DB sequence allocator:

packages/database

Display:

frontends via API DTO

359. Money Placement

Core primitive:

packages/shared/money
packages/shared/decimal

Domain-specific accounting:

apps/api/ledger
apps/engine/pnl

360. Broker Time Placement

packages/shared/time

Risk/business application:

apps/engine/risk
apps/api/challenges
apps/worker scheduler where needed

361. Error Placement

Canonical public registry:

packages/contracts/errors

Domain error classes:

owning capability/domain/errors

Transport mapping:

presentation/global error mapper

362. Audit Placement

Durable schema:

packages/database/operations

Application:

apps/api/audit

Read UI:

apps/admin/features/audit

363. Observability Placement

App instrumentation:

each runtime

shared logger helpers:

packages/shared/logging

only if truly cross-runtime and server-safe.

Infra dashboards/alerts:

infra/monitoring

364. Logging Shared Package

If frontend/server logging needs differ, do not force one package with server secrets.

May instead use:

packages/shared/logging/server
packages/shared/logging/browser

only after actual need.

365. Health Placement

Each backend runtime:

apps/api/health
apps/engine/health
apps/worker/health

Frontend hosting health belongs deployment platform.

366. Secrets Placement

No source file stores secrets.

Schemas:

packages/config

Runtime values:

secret manager/environment injection

367. .env.example

Repository root or service-local templates.

Names/placeholders only.

368. Generated Files

Keep generated output in explicit:

generated/
dist/
.next/
coverage/
playwright-report/

ignored/managed appropriately.

369. No Generated Source Mix

Do not hand-edit generated API clients inside handwritten capability folder without clear generated boundary.

370. Build Output

App/package output:

dist/
.next/

not committed unless deployment tooling explicitly needs artifact.

371. Test Artifacts

Use:

test-results/
playwright-report/
coverage/

ignored from Git unless intentional fixture/report.

372. Temporary Files

Use:

tmp/

or OS temp.

Never treat container/local temp as durable storage.

373. Static Assets

Frontend:

apps/web/public
apps/admin/public
apps/support/public

Shared design assets only if licensing/usage truly common.

374. No Font Files Shared to Users

Repository may reference approved web/system fonts according to Design System; artifact/tooling concerns remain separate.

375. Feature Folder Internal Pattern — Frontend

Recommended:

feature/
├── api/
├── components/
├── hooks/
├── models/
├── schemas/
├── state/
├── utils/
└── index.ts

Collapse as needed.

376. Frontend api

Client wrappers for feature endpoints.

No server secrets.

377. Frontend components

Feature-specific presentation.

378. Frontend hooks

Feature-specific UI/query hooks.

379. Frontend models

UI-only view models.

Do not duplicate server domain entity unnecessarily.

380. Frontend schemas

Client-side UX validation where useful.

Authoritative validation remains server.

381. Frontend state

Local/global feature presentation state.

382. Frontend utils

Feature presentation helpers only.

383. Feature Public Index

Exports intentional public feature components/hooks.

Avoid exporting internals.

384. API Module Internal Pattern — Commands

Use when command concept improves clarity.

Do not require command class for trivial one-line read.

385. API Queries

Read-only application queries/read models.

386. API Ports

Examples:

PayoutRepository
PayoutProvider
Clock
TransactionManager

387. Domain Repositories

Repository interfaces may live:

domain/repositories

if aggregate-specific.

Technical ports may live:

application/ports

388. Infrastructure Mapper

Converts:

DB row ↔ domain
provider normalized ↔ application

389. Read Models

Complex Admin/Support lists may use infrastructure/query read model without aggregate hydration.

390. No Repository God Object

Forbidden:

DatabaseRepository.findAnything(...)

391. Feature-to-Database Import

Domain does not import database package.

Infrastructure does.

392. Feature-to-Provider Import

Domain/application port defines need.

Infrastructure/adapters import provider implementation.

393. Dependency Injection Composition

Nest module/composition root wires:

port
→ implementation

394. Engine Composition

Plain constructors/factories wire dependencies.

395. Worker Composition

Worker bootstrap wires processors/use cases/providers.

396. Root Tests May Import Public APIs

Avoid testing private implementation through deep import unless unit test resides with source.

397. CODEOWNERS Suggested Areas

Potential:

/apps/engine/
/apps/api/payouts/
/apps/api/ledger/
/apps/api/auth/
/packages/database/
/packages/providers/
/docs/

Actual usernames/teams TBD.

398. Branch Ownership

Branch name does not change file ownership rules.

399. Documentation Synchronization

If repository structure materially changes:

19-REPOSITORY-MAP.md
02-ARCHITECTURE.md
18-CODING-STANDARDS.md
AI-INSTRUCTIONS.md

may need update.

400. No Silent New Root Folder

Before adding:

services/
backend/
frontend/
core/
common/
server/

at root, stop and review architecture.

401. Forbidden Pattern — Global API Service

apps/api/src/services/all-service.ts

402. Forbidden Pattern — Shared Dumping Ground

packages/shared/src/utils.ts
packages/shared/src/misc.ts
packages/shared/src/helpers.ts

403. Forbidden Pattern — Giant Engine

apps/engine/src/engine.ts

containing market data, execution, risk, persistence and realtime.

404. Forbidden Pattern — Frontend Business Rules

apps/web/src/lib/business-rules.ts

405. Forbidden Pattern — ORM DTO

controller returns Drizzle row directly

406. Forbidden Pattern — App Cross Import

apps/admin imports apps/api/src/...

407. Forbidden Pattern — Engine Nest Module

apps/engine depends on apps/api Nest module

408. Forbidden Pattern — Provider SDK in Domain

apps/api/payouts/domain imports provider SDK

409. Forbidden Pattern — DB in Frontend

apps/web imports packages/database

410. Forbidden Pattern — Direct Provider in API Controller

controller talks to BiQuote/SignalR or DWX/MT5 directly

411. Forbidden Pattern — Business Rule in Worker Callback

cron job recalculates Challenge target with local formula

412. Forbidden Pattern — Redis as Ledger

No durable financial state solely under:

Redis key

413. Forbidden Pattern — Duplicate Contract

Do not define same:

PayoutStatus
ErrorCode
Realtime event

separately in each app.

414. Forbidden Pattern — V1 Import

No:

../Prop/
legacy/
v1/
old-backend/

dependencies.

415. Legacy Migration Folder

If an explicit future migration from V1 is approved, isolate migration tooling in an explicit temporary path such as:

tools/migration/

with ADR/task.

Do not pollute runtime code.

416. New Tooling Folder

A root:

tools/

may be added only for non-runtime developer/migration/codegen tools when justified.

It is not part of initial locked map by default.

417. Scripts Placement

Runtime-specific script:

app/package scripts/

Infra script:

infra/scripts/

Repo developer script:

tools/

if approved.

418. Seed Data Placement

Test/local seed:

packages/database/test-utils
tests/fixtures

Production catalog migration/config seeding belongs database/application migration process.

419. No Fake Production Seed

Do not seed fake transparency/payout/testimonial data into production.

420. Mock Provider Configuration

Implementation:

packages/providers/.../mock

Selection:

packages/config

Never hidden fallback.

421. Feature Flag Placement

Definitions/config parsing:

packages/config

Feature usage:

owning app/capability

No financial-formula flag.

422. Rule Snapshot Placement

Schema:

packages/database

Domain interpretation:

owning application/Engine domain

API DTO:

packages/contracts

if exposed.

423. Business Rule IDs

Canonical definitions live docs/business rules.

Code references may use narrow constants/types in owning domain if useful.

Do not copy full rule catalog into frontend.

424. Public State Enums

If browser/server shared:

packages/contracts/states

Domain may wrap with richer behavior.

425. Internal Engine States

If purely Engine-internal:

apps/engine

not contracts.

426. Provider Internal State

If adapter-only:

packages/providers/<provider>

not contracts.

427. Database State Names

Persist canonical business states.

Do not create DB-only aliases that diverge from contracts without mapper/reason.

428. Support Permission Types

Shared API contract:

packages/contracts

Server enforcement:

apps/api/support/auth/RBAC

Frontend display only:

apps/support

429. Admin Permission Types

Launch Admin is SUPER_ADMIN.

Do not build role folder hierarchy for nonexistent Admin roles.

430. Auth Surface Separation

Potential code ownership:

apps/api/auth/trader
apps/api/auth/admin
apps/api/auth/support

or separate use cases under one auth capability.

Do not collapse security trust domains in one generic "role login" controller if it weakens separation.

431. Session Persistence

Schema:

packages/database/schema/identity

Application:

apps/api/sessions

432. TOTP

Application/security implementation:

apps/api/auth/admin

crypto primitive may be shared server-side if justified.

Never frontend-authoritative.

433. Rate Limiting

Policy:

apps/api/auth/security

Redis adapter:

infrastructure

Config:

packages/config/api

434. CSRF/CORS

API security boundary:

apps/api/app/security
apps/api/auth/security

depending organization.

No feature-specific ad hoc implementation.

435. Idempotency

Shared infrastructure:

apps/api/app/idempotency
or
packages/database/operations

Endpoint/use-case policies remain capability-owned.

436. Transactional Outbox

Schema:

packages/database/operations

write helper:

database/application infrastructure

publisher:

apps/worker/outbox

437. Reconciliation Records

Schema:

packages/database/operations

domain-specific reconcilers:

apps/engine/reconciliation
apps/worker/reconciliation
apps/api/<domain>/application

438. Audit Writer

Shared server-side audit port/implementation may be used by API capabilities.

Do not put audit write logic in frontend.

439. Security Events

Application:

apps/api/auth/security

Persistence:

packages/database/identity/operations

440. Data Exports

API request/metadata:

apps/api/<domain>

background generation:

apps/worker

storage:

packages/providers/storage

441. Certificate Generation

Metadata/API:

apps/api/certificates

generation:

apps/worker/queues/certificates

442. Notifications

Durable DB/API:

apps/api/notifications

delivery:

worker
realtime
email provider

443. Realtime Presence

Ephemeral implementation:

apps/api/realtime
Redis

Not database truth unless explicitly persisted.

444. Trading Execution Evidence

Creation:

apps/engine/execution

Persistence:

packages/database/trading

Read APIs:

apps/api/trading

UIs:

web/admin/support

445. Risk Evidence

Creation:

apps/engine/risk

Persistence:

packages/database/risk

Read:

apps/api/risk

446. Market Data Diagnostics

Provider raw/normalized adapter:

packages/providers/market-data

Engine current health:

apps/engine/market-data

Admin/read API:

apps/api/providers/risk/trading

based on use case.

447. Symbol Specs

Provider contract/cache:

packages/providers/market-data
apps/engine/market-data

Durable overrides:

packages/database
apps/api/products/providers

448. Economic Calendar Event Storage

Schema:

packages/database/operations/risk

Sync:

worker/news-calendar

Use:

Engine risk

449. Country Restrictions

Config/domain:

apps/api/compliance/system
packages/database/config

Frontend consumes server result.

Exact ownership can be decided during module implementation; do not put in shared utils.

450. Repository Evolution Rule

This map is a starting canonical structure, not an excuse to create every directory on day one.

Create folders when code exists.

451. Empty Folder Rule

Do not commit empty architecture theater folders unless needed for scaffolding/tooling.

452. Small Capability Rule

A 3-file module may be:

feature/
├── feature.controller.ts
├── feature.service.ts
└── feature.module.ts

until complexity justifies layering.

But business-critical capability should still preserve conceptual boundaries.

453. Expansion Rule

When module grows:

split by responsibility
not by arbitrary file count

454. Refactor Trigger

Consider split when:

file >400 lines
multiple reasons to change
mixed domain/infrastructure
mixed read/write
mixed provider/business concerns

455. Package Extraction Trigger

Consider shared package extraction when:

same pure primitive copied
two+ app consumers
cyclic app dependency pressure
clear stable public API

456. New Runtime Trigger

Do not create new apps/* service merely because module grows.

Requires architecture/deployment reason + ADR.

457. Microservice Rule

API stays modular monolith initially.

458. Engine Separation Rule

Engine remains separate deployment.

Do not fold into API to reduce folders.

459. Support Separation Rule

Support remains separate app/surface.

460. Admin Separation Rule

Admin remains separate app/surface.

461. Web Separation Rule

Public/Trader web can share apps/web as defined.

462. Worker Separation Rule

Background jobs remain separate deployable worker.

463. Database Package Cleanliness

Database package should not become "backend common."

464. Providers Package Cleanliness

Providers package should not own business workflows.

465. Contracts Package Cleanliness

Contracts package should not own implementations.

466. UI Package Cleanliness

UI package should not own permissions/business rules.

467. Config Package Cleanliness

Config package should not own mutable active-account business rules.

468. Shared Package Cleanliness

Shared package should not own capability-specific workflows.

469. V2 Namespace

Package names recommended:

@propfirm/contracts
@propfirm/shared
@propfirm/ui
@propfirm/config
@propfirm/database
@propfirm/providers

Exact npm scope can be changed during bootstrap.

470. Internal Package Publishing

Packages are workspace-internal unless explicitly published later.

471. Frontend Server Components

Next.js server component does not grant permission to import database/provider secret packages unless architecture explicitly authorizes direct server-side backend pattern.

Current architecture uses apps/api as business API boundary.

472. No Hidden Backend in Next.js

Do not rebuild a second backend inside:

apps/web/src/app/api/

for product workflows.

A minimal proxy/BFF route may exist only if architecture explicitly chooses it.

473. API Route Ownership

Canonical product APIs:

apps/api

474. Admin API Ownership

Admin endpoints remain:

apps/api/admin or capability presentation/admin controllers

not Next.js Admin routes with DB access.

475. Support API Ownership

Support endpoints remain:

apps/api/support

476. Worker API

Worker normally consumes queue/durable state; it does not expose public HTTP except health/admin-internal control if explicitly needed.

477. Engine API

Engine exposes internal command/control/health only.

No public browser access.

478. Internal Transport Contracts

If API↔Engine uses Socket/TCP/HTTP:

packages/contracts/events/api-engine

or dedicated internal contract namespace.

Do not reuse public browser DTO blindly if semantics differ.

479. Command IDs

Shared wire type may live contracts.

Engine runtime map lives Engine.

480. Provider Operation IDs

Persistence/application types near payout/payment/provider domain.

Wire contracts only if exposed.

481. Public Display IDs

Formatting core shared.

DB sequence ownership database.

Never duplicate formatting in each UI.

482. Decimal API Serialization

Contracts specify strings.

Shared Decimal helper converts internally.

483. No Decimal Class in Browser Contract

Wire DTO uses string, not Decimal.js instance.

484. DB NUMERIC Mapping

Database package returns safe string/mapper.

Domain converts to Decimal.

485. No number Money DTO

Unless field is explicitly non-authoritative display statistic with documented type.

486. Frontend Feature Ownership Rule

If only one screen uses component, keep near feature.

487. Frontend App Shared Component Rule

If many features in same app use component, move app components/.

488. Cross-App Shared UI Rule

If Web/Admin/Support need same visual primitive, move to packages/ui.

489. Cross-App Business Component Rule

Do not share an entire Payout Admin component with Trader merely because fields look similar.

Permissions/semantics differ.

490. Tables

Generic table primitive:

packages/ui

Admin payout columns/filter schema:

apps/admin/features/payouts

491. API Client

Generic HTTP client:

frontend app lib

Generated/shared DTO:

packages/contracts

Feature endpoint wrapper:

feature/api

492. Realtime Client

Generic socket client:

frontend app lib/realtime

Feature-specific event handling:

feature/realtime

Schemas:

packages/contracts/realtime

493. Query Keys

Feature-local query keys unless shared across app.

Do not put all query keys in global misc file.

494. Route Constants

Feature/app route map can live app lib/routes.

No server authorization based on client route constant.

495. Design Tokens

Canonical tokens:

packages/ui/tokens

Design specification:

docs/17-DESIGN-SYSTEM.md

496. Tailwind Config

May be shared package/config at root depending tool setup.

Do not duplicate palette values manually per app.

497. Theme Provider

App-level provider may consume shared tokens.

498. Product Copy

Page/feature owns user-facing copy.

Stable error mappings may use centralized app error-copy registry.

499. Error Copy Registry

Potential:

apps/web/src/lib/errors
apps/admin/src/lib/errors
apps/support/src/lib/errors

because surface copy differs.

Codes remain contracts.

500. Security Boundary Review

Any file placement that causes:

frontend → database
Support → Admin financial use case
provider SDK → domain
Engine → frontend

is likely wrong.

501. Performance Boundary Review

Any file placement causing:

tick → DB
tick → HTTP API
tick → heavy logging

is wrong unless explicitly designed.

502. Data Boundary Review

Any file placement causing:

KYC raw doc in generic logs
wallet in metrics
provider secret in UI

is wrong.

503. Architecture Linting

Consider dependency-boundary lint rules:

eslint import restrictions
tsconfig project references
package exports
dependency-cruiser/madge

if useful.

No new tool required until needed.

504. Suggested Import Rules — Frontends

Disallow imports matching:

@propfirm/database
@propfirm/providers/server/*
apps/api/*
apps/engine/*
apps/worker/*

505. Suggested Import Rules — Domain

Disallow:

@nestjs/*
drizzle-orm
pg
ioredis
socket.io
bullmq
provider SDKs

506. Suggested Import Rules — Engine

Disallow:

next/*
react
apps/api

507. Suggested Import Rules — Packages

Avoid package cycles.

508. Dependency Graph CI

Optional CI check can detect forbidden imports/cycles.

509. Repository Map Is Not Build Order

Build order lives ROADMAP.md.

This file owns placement.

510. Repository Map Is Not Coding Style

Coding detail lives 18-CODING-STANDARDS.md.

511. Repository Map Is Not Architecture Replacement

System topology lives 02-ARCHITECTURE.md.

512. Repository Map Is Not API Specification

API behavior lives 06-API-CONTRACTS.md.

513. Repository Map Is Not Business Rules

Rules live 04-BUSINESS-RULES.md and specialized docs.

514. Repository Map Is Not RBAC

Permissions live 08-RBAC-PERMISSIONS.md.

This file only maps where enforcement/UI belongs.

515. No Duplicated Documentation

Do not copy whole business rules into README inside every module.

Module README may link owning docs.

516. Module README

Useful for complex modules:

purpose
public entry points
dependencies
owning docs
local test commands

Keep short and maintainable.

517. Package README

Useful for shared package public API.

518. Generated OpenAPI Placement

Recommended:

apps/api/openapi/

or build artifact path.

Generated client code placement decided by frontend tooling.

519. Schema Snapshots

Drizzle/generated DB metadata under packages/database tooling path.

520. Migration Scripts

Under:

packages/database/migrations

not random root sql/.

521. Data Repair Script

One-off production repair should live:

infra/scripts or tools/operations

with audit/runbook and expiry.

Not inside domain service permanently.

522. Dangerous Script Rule

Destructive script requires:

environment guard
dry-run if practical
logging
explicit target

523. Local Development Compose

Placement:

infra/docker

or root compose.yaml with infra-owned included configs.

Use one convention.

524. V2 Compose Isolation

Compose project:

propfirm-v2

and separate volumes/network.

525. Nginx

infra/nginx.

No application business routing logic beyond network path/proxy/security.

526. GCP

infra/gcp.

Do not put application source into infra folder.

527. Monitoring

infra/monitoring.

Metric definitions in code remain owning app.

528. Runbooks

Canonical:

docs/33-INCIDENT-RUNBOOKS.md

Supportive scripts may live infra.

529. AI-INSTRUCTIONS

Place where all agents reliably read it, preferably root or docs with root pointer.

Do not create different conflicting AI instructions per app.

530. App-Specific Agent Notes

Allowed only as subordinate instructions that cannot conflict with root authority.

531. CODEOWNERS and AI

CODEOWNERS does not replace second review for critical AI-generated changes.

532. Repository Ownership Table

Area

Primary Owner

apps/web

Trader/Public frontend

apps/admin

SUPER_ADMIN frontend

apps/support

Support Agent frontend

apps/api

Server application/API

apps/engine

Trading/Risk Engine

apps/worker

Background jobs

packages/contracts

Shared wire contracts

packages/database

PostgreSQL infrastructure

packages/providers

External adapters

packages/shared

Pure shared primitives

packages/ui

Shared visual primitives

packages/config

Typed runtime config

infra

Deployment/infrastructure

docs

Canonical specifications

tests

Cross-system verification

.github

CI/repository controls

533. Capability Ownership Table — Core

Capability

Runtime Owner

Supporting Areas

Trader UI

apps/web

packages/ui, contracts

Admin UI

apps/admin

packages/ui, contracts

Support UI

apps/support

packages/ui, contracts

Auth

apps/api/auth

DB/config/contracts

Sessions

apps/api/sessions

DB/Redis/config

Challenge lifecycle

apps/api/challenges

DB/contracts

Live trade execution

apps/engine

providers/database

Live risk

apps/engine/risk

DB/shared time

Market feed

apps/engine/market-data

providers

Payments

apps/api/payments

providers/worker/DB

Payouts

apps/api/payouts

providers/worker/DB

Ledger

apps/api/ledger

DB

KYC

apps/api/kyc

storage/DB

Support

apps/api/support

DB/realtime

Realtime gateway

apps/api/realtime

contracts/Redis

Background jobs

apps/worker

providers/DB/Redis

534. AI / Codex Rule — Locate Before Create

Before creating a new file:

1. identify runtime
2. identify capability
3. identify layer
4. search for existing owner
5. reuse existing public boundary
6. create only if necessary

535. AI Rule — No utils.ts Escape

If tempted to create:

utils.ts

name the actual responsibility.

536. AI Rule — No App Cross Import

Do not fix reuse by importing another app's private source.

537. AI Rule — No Frontend Business Authority

Never create:

apps/web/src/lib/business-rules.ts

538. AI Rule — No Giant Engine

Do not accumulate execution/risk/market/realtime/persistence in one file.

539. AI Rule — No Giant API Service

Split by use case/policy/repository/provider.

540. AI Rule — Domain Independence

No framework/provider SDK import into domain.

541. AI Rule — Worker Does Not Own Policy

Worker calls policy/use case.

542. AI Rule — Contracts Are Implementation-Free

No DB/providers in contracts.

543. AI Rule — UI Is Presentation

No authorization/business mutation authority in packages/ui.

544. AI Rule — Shared Must Be Truly Shared

Do not move feature code to shared only to avoid import issue.

545. AI Rule — Provider SDK Stops at Adapter

Normalize first.

546. AI Rule — Engine Separate

Do not merge Engine into API.

547. AI Rule — Support Separate

Do not merge Support into Admin.

548. AI Rule — No V1

Do not inspect/copy V1 unless task explicitly requests migration/reference.

549. AI Rule — No New Runtime Without ADR

A new apps/* service is an architecture change.

550. AI Rule — New Package Review

A new packages/* package requires clear ownership/reuse justification.

551. AI Rule — File Size

If file approaches >400 lines, review responsibilities.

Do not mechanically split cohesive declarative registries.

552. AI Rule — Tests Follow Ownership

Unit near source.

Cross-system tests root.

553. AI Rule — Migration Placement

All DB migrations under database package.

554. AI Rule — Deployment Placement

Deployment scripts/config under infra.

No business logic.

555. AI Rule — Docs Mirror Structure

If architecture/file ownership changes materially, update this document.

556. Repository Creation Order

Initial bootstrap:

root tooling
→ packages/contracts
→ packages/shared
→ packages/config
→ packages/database
→ packages/providers
→ apps/api
→ apps/engine
→ apps/worker
→ packages/ui
→ apps/web/admin/support
→ tests
→ infra

Detailed build sequence remains ROADMAP.md.

557. Bootstrap Minimalism

Do not pre-create hundreds of empty feature files.

Create:

top-level workspace
build configs
package manifests
minimal entry points

then grow by roadmap.

558. First Shared Primitives

Expected early:

Money
Decimal
Clock
BrokerTradingDay
IDs
Result/Error foundations
contracts

559. First DB Areas

Expected early:

identity
sessions
security events
display sequences
challenge catalog

according to Roadmap.

560. First API Capabilities

Expected early:

health
auth
users/sessions
products/challenges

then dependent modules.

561. First Engine Capabilities

Expected early:

market-data mock
state
pricing
orders/positions
execution
risk
reconciliation

562. First Worker Capabilities

Expected early:

outbox
email/dev sink
reconciliation foundations

563. Frontend Foundation

Expected early:

shared UI/tokens
app shells
auth client
API client
realtime client

then feature routes.

564. Repository Acceptance Criteria — Root

Complete when root contains only intentional:

apps
packages
infra
docs
tests
.github
tooling config

and no legacy random backend/frontend folders.

565. Acceptance — Apps

Complete when:

Web/Admin/Support are separate;

API modular monolith is separate;

Engine is separate;

Worker is separate;

apps do not deep-import one another.

566. Acceptance — Web

Complete when:

route groups are clear;

feature folders match Trader product;

terminal contains presentation only;

no risk/financial rule engine exists in browser;

shared visual primitives are reused through packages/ui.

567. Acceptance — Admin

Complete when:

Admin operational domains are feature-separated;

system/financial actions remain API-authorized;

providers/audit/scaling/refunds/ledger have obvious placement;

no secrets/DB logic enter frontend.

568. Acceptance — Support

Complete when:

workspace/tickets/context/disputes/escalations are explicit;

Support cannot import/use Admin financial code;

internal-note/privacy boundaries remain clean.

569. Acceptance — API

Complete when:

capabilities are top-level modules;

substantial modules separate presentation/application/domain/infrastructure;

domain remains framework-independent;

no giant services folder;

trading command boundary does not execute trades locally.

570. Acceptance — Engine

Complete when:

market-data/execution/orders/positions/pricing/P&L/risk/state/reconciliation have clear owners;

scaling live target has clear owner;

no DB query per tick;

one authoritative owner model remains;

no giant engine.ts.

571. Acceptance — Worker

Complete when:

queue responsibilities are separated;

outbox/scheduler/reconciliation are explicit;

critical finance not starved by analytics;

Worker imports/calls business policy rather than duplicating it.

572. Acceptance — Contracts

Complete when:

API/realtime/events/errors/states/IDs are centralized;

package has no persistence/provider implementation;

frontends/server share stable wire types.

573. Acceptance — Database

Complete when:

schema grouped by clear domain;

migrations/client/transactions/locks/test-utils are explicit;

database package does not become business-service package;

critical DB-specific persistence remains easy to locate.

574. Acceptance — Providers

Complete when:

MarketData/Payment/Payout/Email/Storage/Economic Calendar boundaries are explicit;

manual KYC remains an application/domain workflow and uses only the Storage boundary for private
documents;

raw SDK types stay inside adapter;

Mock Market Data is first-class;

market data and economic calendar are not accidentally conflated.

575. Acceptance — Shared

Complete when:

only pure primitives exist;

no misc.ts;

no capability business workflow is hidden there.

576. Acceptance — UI

Complete when:

design tokens/primitives/forms/charts are reusable;

no auth/financial/risk authority exists;

app-specific permission-heavy UI remains app-local.

577. Acceptance — Config

Complete when:

all runtime config has one typed owner;

each service imports only its config;

frontend public values are explicitly separated;

mutable product rules remain DB/versioned.

578. Acceptance — Infra

Complete when:

Docker/Nginx/GCP/scripts/monitoring are infrastructure-only;

no Kubernetes requirement appears without ADR;

no business formulas appear in infra.

579. Acceptance — Tests

Complete when:

unit tests can remain near source;

integration/E2E/load/security/failure/migration scenarios have obvious root homes;

fixtures contain no real PII/secrets.

580. Acceptance — Docs

Complete when:

numeric docs are discoverable;

ADR location is stable;

repository changes and docs do not drift.

581. Acceptance — GitHub

Complete when:

CI/E2E/deploy workflows are clear;

main protection is supported;

CODEOWNERS/PR template exist;

critical review paths are visible.

582. Acceptance — Ownership

Every new file should be explainable as:

<runtime/package>
→ <capability>
→ <layer>
→ <specific responsibility>

583. Acceptance — No V1 Dependency

Search/build graph must contain no dependency on legacy V1 unless explicit migration tooling is temporarily approved.

584. Explicit Non-Goals

Do not add by default:

apps/gateway
apps/auth
apps/payments
apps/realtime
apps/mt5
packages/core
packages/common
packages/utils
packages/domain
packages/testing
services/
backend/
frontend/
Kubernetes folders
microservice folders

without architecture decision.

585. Explicit TBDs

Can be decided during bootstrap without changing core architecture:

exact app-local test folder convention
whether module tests use __tests__ or adjacent *.test.ts
exact root vs docs location of AI-INSTRUCTIONS/ROADMAP/CHANGELOG
exact package export layout
exact import-boundary lint tool
exact generated OpenAPI output path
exact placement of shared logging helpers
exact frontend server-state library
exact form library
exact Tailwind shared-config packaging
whether root tools/ directory is later needed

586. Final Placement Decision Tree

When creating code:

Is it a deployable runtime?
→ apps

Is it a browser/Public/Trader feature?
→ apps/web

Is it SUPER_ADMIN UI?
→ apps/admin

Is it Support Agent UI?
→ apps/support

Is it HTTP/application/domain workflow?
→ apps/api

Is it live market/trade/risk state?
→ apps/engine

Is it asynchronous background work?
→ apps/worker

Is it a wire/API/realtime contract?
→ packages/contracts

Is it PostgreSQL-specific?
→ packages/database or capability infrastructure

Is it an external provider adapter?
→ packages/providers

Is it a pure reusable primitive?
→ packages/shared

Is it reusable visual UI?
→ packages/ui

Is it runtime environment parsing?
→ packages/config

Is it deployment/cloud/runtime infrastructure?
→ infra

Is it canonical specification?
→ docs

Is it cross-system verification?
→ tests

If none fit:

do not create a random folder
→ re-evaluate responsibility

587. Final Repository Principle

The repository should tell the architecture story simply:

Trader/Admin/Support interfaces
        ↓
      API
        ↓
 domain/application
        ↓
PostgreSQL / providers / queues

Market data
    ↓
  Engine
    ↓
execution + risk + hot state
    ↓
durable evidence

Worker
    ↓
background provider/reconciliation/delivery

Shared packages
    ↓
contracts + primitives + UI + config + adapters

Never:

frontend → DB

Never:

provider SDK → domain

Never:

tick → PostgreSQL

Never:

Support → Admin financial authority

Never:

shared/utils.ts → everything

Never:

V2 → V1 runtime dependency

The correct repository map makes a new task answerable before code is written:

where does it go?
who owns it?
what may it import?
what must it not know?
how is it tested?

## Day 31 Orders placement

`apps/engine/src/modules/orders/domain` owns provider-neutral order command validation and the
Day 31 state-transition policy. `application` owns serialized placement/cancellation, idempotent
replay and hot-state coordination through ports. Durable replay enters the existing per-account
serializer before market-data readiness, while new commands pass the full runtime/feed gate inside
that same queue. `infrastructure` owns the PostgreSQL implementation against the existing `orders`
table. Shared runtime hot state keeps distinct pending-order and outstanding accepted-MARKET
representations indexed by account and symbol; market-data exposes only a canonical
`requireTradableQuote(symbol)` seam, never QuoteStore, BiQuote or SignalR internals.

No public trader transport is added in Day 31. MARKET orders stop at `ACCEPTED`, LIMIT/STOP orders
stop at `PENDING`, and execution/positions remain the Day 32 module boundary.
Startup reconstructs outstanding `ACCEPTED` MARKET intent for Day 32 discovery without executing or
removing it, and its symbols participate in market-data readiness alongside positions and pending
orders.
