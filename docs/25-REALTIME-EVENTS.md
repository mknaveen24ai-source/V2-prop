25 — Realtime Events

Project: PropFirm V2
Transport: Socket.IO
Primary Principle: Realtime is delivery, not durable truth
Contract Location: packages/contracts/realtime
Durable Recovery Model: Snapshot + ordered incremental events
Horizontal Fanout: Socket.IO Redis adapter when the realtime/API layer scales horizontally
Primary Consumers: Trader Web, Admin, Support, API/Realtime Gateway, Trading Engine integrations
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → specialized domain docs → this realtime contract

1. Purpose

The realtime subsystem exists to deliver low-latency state changes to authorized connected clients.

It supports:

market quotes
feed health
account metrics
risk state
orders
positions
executions
Challenge progress
Funded/scaling state
payout state
notifications
competition updates
Support chat
Admin operational queue signals
system/provider incidents

It does not replace:

PostgreSQL
Trading Engine authoritative state
financial ledger
transactional outbox
provider reconciliation
REST/API snapshots
domain state machines

2. Core Principle

Realtime is:

delivery

not:

durable truth

A websocket event can be:

lost
duplicated
delayed
reordered
delivered after reconnect
delivered after client state changed

Therefore clients must always be able to recover from authoritative snapshots/read APIs.

3. Realtime Architecture

Conceptual:

Authoritative Domain / Engine
→ committed state / Engine result
→ realtime publisher
→ Socket.IO gateway
→ authorized room(s)
→ connected client

For durable business changes:

DB transaction
→ durable state + outbox
→ COMMIT
→ event delivery

4. What Realtime Must Never Do

Do not use Socket.IO as the only record of:

payment confirmation
payout state
KYC decision
Challenge review
breach
scaling review
notification
Support message
competition finalization
financial transfer

5. Namespaces

Recommended namespaces:

/trading
/support
/system

These are recommended organization boundaries, not an excuse to weaken authorization.

6. /trading

May carry:

quotes
account state
risk
orders
positions
executions
Challenge/Funded/scaling updates
Trading commands if Socket.IO command transport is selected

7. /support

May carry:

support messages
typing
read state
assignment
presence
ticket status

8. /system

May carry protected:

Admin operational events
provider/feed incidents
system health changes
review-queue signals

Do not expose /system to Trader tokens.

9. Namespace Authentication

Every namespace connection authenticates:

principal
session
surface
token/session validity

10. Cross-Surface Isolation

A valid token for one surface does not grant another surface.

Examples:

Trader token
→ no Admin namespace

Support token
→ no Admin namespace

Admin token
→ no Trader account ownership bypass unless RBAC explicitly grants the read

11. Canonical Room Families

Recommended:

user:<userId>
account:<accountId>
symbol:<symbol>
admin
support:agent:<agentId>
support:ticket:<ticketId>

12. Server Authorizes Every Join

A client request such as:

join account:F0000001

is only a request.

Server resolves whether that authenticated principal may access the underlying account.

13. Never Trust Requested User ID

Forbidden:

socket.emit("join", {
  userId: "someone-else"
})

leading directly to room membership.

Server derives current principal from authenticated session.

14. User Room

user:<userId>

is suitable for user-specific updates such as:

notification.created
KYC state
Challenge review result
payout state
certificate readiness

15. User Room Join

Server joins the authenticated user to their own user room.

Do not let the browser select arbitrary userId.

16. Account Room

account:<accountId>

contains account-specific state.

17. Account Room Authorization

Before join:

authenticate
→ resolve account
→ verify account ownership/authorized role
→ verify account visibility
→ join

18. Account Room Does Not Grant Mutation

Being in:

account:<id>

does not authorize:

trade
close
modify
payout

Each command/action has its own authorization/state validation.

19. Symbol Room

symbol:<symbol>

used for quote distribution.

20. Symbol Room Authorization

Validate:

symbol exists
platform allows visibility
subscription cap/rate allows
session is authenticated

21. Symbol Room Does Not Mean Tradable

A Trader may receive a quote for a symbol that is currently:

market closed
trade disabled
feed degraded
read-only

Tradability remains server-authoritative.

22. Admin Room

admin

restricted to authenticated authorized Admin sessions.

23. Admin Room Principle

Admin room carries:

signals

not queue truth.

Admin UI still loads queue/read models from durable API.

24. Support Agent Room

Recommended:

support:agent:<agentId>

for:

assignment
queue signal
direct support notification
presence-related events

25. Support Ticket Room

support:ticket:<ticketId>

contains live ticket conversation/state.

26. Support Ticket Authorization

Only authorized:

Trader participant
assigned/authorized Support Agent
authorized SUPER_ADMIN if product permits

may receive ticket room events.

27. Room Naming

Room names are internal transport concepts.

Do not treat the room string itself as authorization evidence.

28. Room Membership Revalidation

If permissions/ownership change:

remove unauthorized socket from room

where applicable.

29. Account Selector Change

When Trader switches selected account:

leave UI-only account subscription if no longer needed
join newly authorized account
fetch fresh snapshot

Open-position monitoring required by Engine is independent of browser room membership.

30. Multi-Tab Sessions

Multiple tabs may join the same user/account/symbol rooms.

Domain actions remain idempotent via command/request IDs.

31. Disconnect Cleanup

Socket room membership/presence is ephemeral.

Disconnect cleans up:

socket references
typing state
presence counters
browser-only subscriptions

32. Durable State Survives Disconnect

Disconnect must not:

cancel position
cancel pending order
change payout
lose Support message
lose notification

33. Event Envelope

Recommended base envelope:

{
  "type": "account.updated",
  "version": 1,
  "occurredAt": "2026-08-29T10:00:00.123Z",
  "sequence": "123",
  "data": {}
}

34. Envelope Fields

Core:

type
version
occurredAt
sequence where ordered scope exists
data

35. Recommended Extended Envelope

Where useful:

{
  "type": "position.closed",
  "version": 1,
  "occurredAt": "2026-08-29T10:00:00.123Z",
  "sequence": "4831",
  "eventId": "evt_...",
  "correlationId": "cor_...",
  "commandId": "cmd_...",
  "scope": {
    "accountId": "..."
  },
  "data": {}
}

Optional fields are included only when semantically useful.

36. type

Stable machine-readable event name.

Format:

domain.action

Examples:

market.quote
position.closed
payout.paid

37. Event Naming

Use:

lowercase
dot-separated
stable
semantic

Avoid:

update1
socketThing
new-data
misc

38. version

Payload contract version.

39. Version Is Intentional

Increment version when payload semantics become incompatible.

Do not bump merely because internal code changed.

40. Additive Changes

Optional additive fields may remain same event version when backward compatible and contract policy permits.

41. Breaking Changes

Breaking example:

field renamed
field meaning changes
Decimal string becomes integer basis points
status enum semantics change

requires version/contract migration.

42. Old Version Support

Exact compatibility window is not yet locked.

Clients/server deployment should be coordinated to avoid incompatible live sessions.

43. occurredAt

Represents authoritative domain/Engine event occurrence time.

It is not browser receipt time.

44. Server Sent Time

If operational latency measurement needs it, optionally add:

emittedAt

separately.

45. Provider Timestamp

Market quote event may carry:

providerTimestamp

inside data.

Do not overload envelope occurredAt.

46. sequence

Used for ordered/recoverable scopes where needed.

It is not necessarily one global platform sequence.

47. Sequence String

Prefer serialization as string when sequence may exceed JavaScript safe integer.

48. eventId

Optional stable event identity for dedupe/diagnostics.

Do not confuse with sequence.

49. correlationId

Links:

request
command
Engine operation
event
logs

50. commandId

Include for trading command-derived events where useful.

51. Event Payload Privacy

Payload contains only the minimum authorized data needed by that room.

52. No Secrets in Events

Never include:

password
refresh token
JWT
TOTP secret
provider API key
KYC document
wallet private key

53. No Broad Full Wallet

Payout events should not broadcast full payout destination unnecessarily.

54. No Trader TXID

Trader realtime payout events must not include blockchain TXID.

55. Decimal Serialization

Prices/money should follow shared contract precision rules.

Prefer decimal strings where authoritative precision matters.

56. Unknown Fields

Clients should safely ignore compatible unknown fields.

57. Invalid Event Payload

Development/tests should fail schema validation.

Production publisher should log/report contract violation and avoid sending malformed critical event.

58. Shared Realtime Contracts

Schemas live in:

packages/contracts/realtime

59. Contract Ownership

Do not independently redefine payload types in:

apps/web
apps/admin
apps/support
apps/api
apps/engine

60. Schema Validation

Use Zod or the project's selected shared schema system at process boundaries.

61. Event Registry

Maintain a centralized registry:

event name
version
room/scope
durability
producer
consumers
schema
ordering scope
snapshot recovery path

62. Event Durability Class

Recommended classification:

EPHEMERAL
DURABLE_DERIVED
LIVE_STATE

63. EPHEMERAL

Examples:

support.typing
support.presence

Can be lost safely.

64. DURABLE_DERIVED

Event reports already durable domain state.

Examples:

payout.paid
notification.created
challenge.failed

If lost, API/snapshot recovers truth.

65. LIVE_STATE

Examples:

market.quote
risk.updated
account.updated

Latest authoritative snapshot/state is more important than replaying every intermediate event.

66. Market Quote Event

Canonical:

market.quote

67. Market Quote Payload

Recommended:

{
  "symbol": "EURUSD",
  "bid": "1.10001",
  "ask": "1.10011",
  "providerTimestamp": "2026-08-29T10:00:00.100Z",
  "serverTimestamp": "2026-08-29T10:00:00.110Z",
  "feedState": "HEALTHY"
}

68. Quote Source

Quote comes from normalized market-data pipeline.

Browser never provides authoritative quote.

69. Quote Subscription

Browser receives only actively subscribed authorized symbols.

70. No All-Symbol Broadcast

Forbidden:

every provider tick
→ every connected socket

71. Quote Throttling

Engine may process every valid tick.

Recommended browser delivery:

4–10 updates/sec
per actively changing subscribed symbol

72. Quote Throttling Is Presentation Only

Never reduce Engine processing because UI is throttled.

73. Quote Coalescing

Within a short UI broadcast window:

keep latest accepted quote

and omit intermediate UI-only frames.

74. No Engine Trigger Coalescing

Do not coalesce away authoritative ticks before Engine where doing so can change:

pending trigger
SL/TP
risk breach
scaling Equity target

75. Quote Sequence

Use normalized/per-symbol sequence where available for client ordering.

76. Out-of-Order Browser Quote

Client should ignore older quote sequence/time for current display.

77. Quote Gap

If quote sequence gap matters:

refresh quote snapshot

Do not replay client-computed intermediate prices.

78. Feed Status Event

Canonical:

market.feed-status

79. Feed Status Payload

May contain safe:

symbol?
state
changedAt
message/code

Detailed provider internals remain Admin-only where sensitive.

80. Feed States

Current Market Data spec recommends:

CONNECTING
HEALTHY
DEGRADED
STALE
DISCONNECTED

81. Trader Feed Status

Trader-facing status may simplify to customer-safe labels.

82. Admin Feed Status

Admin may receive richer:

provider
affected symbols
state
incident reference
reconnect status

83. Feed Event Frequency

Emit meaningful state transitions.

Do not spam feed-status every quote.

84. Account Snapshot

Canonical:

account.snapshot

85. Account Snapshot Purpose

Provides one coherent recoverable account view after:

initial account open
account switch
reconnect
sequence gap
manual refresh

86. Snapshot Fields

Depending account purpose:

account identity
purpose
status
Balance
Equity
floating P&L
margin
available/free margin
risk summary
Challenge/Funded/scaling summary
open positions
pending orders
feed state
sequence/version

Only authorized fields.

87. Snapshot Is Coherent

Snapshot should represent a coherent server/Engine state point.

Avoid mixing:

Balance from time A
positions from time B
risk from time C

without version relationship.

88. Snapshot Sequence

Include:

snapshotSequence

or equivalent so client knows from which point incremental events apply.

89. Snapshot Size

Bound snapshots.

Do not include unbounded full trade history.

Use paginated API for historical data.

90. Account Updated

Canonical:

account.updated

for live metric changes.

91. Account Updated Payload

May include changed fields such as:

Balance
Equity
floatingPnl
margin
freeMargin

92. Full vs Patch Account Event

Choose one documented contract:

full current small account summary

or:

typed changed-field patch

Do not mix ambiguous patch semantics.

93. Account Status Changed

account.status-changed

contains:

previousStatus?
status
reasonCode?
changedAt

only customer-safe reason where Trader receives it.

94. Account Locked

account.locked

95. Lock Reason

May expose safe semantic reason:

PAYOUT
SCALING
RISK
ADMIN
SYSTEM

based on RBAC/customer-safe policy.

Do not expose internal fencing token.

96. Account Unlocked

account.unlocked

means authoritative lock state cleared.

Browser does not infer unlock because timer expired.

97. Account Failed

account.failed

only after durable/domain state has reached appropriate failure state.

98. Risk Updated

risk.updated

99. Risk Payload

May include authorized:

DailyReference
DailyFloor
DailyLossRemaining
MaxLossReference/Floor
Equity
risk status

depending Challenge/Funded account.

100. Risk Warning

risk.warning

for actual domain warning state/event.

Do not fabricate warnings from UI thresholds unless product explicitly defines them.

101. Risk Breach

risk.breach

emitted from authoritative breach operation.

102. Breach Event Ordering

A breach-related client sequence may conceptually be:

risk.breach
→ account.locked
→ position.closed ...
→ account.status-changed / account.failed

Exact event ordering must follow committed/Engine domain sequence.

103. Duplicate Breach Delivery

Client must tolerate duplicate event delivery.

Domain breach remains idempotent.

104. Trading Event Family

Canonical baseline:

order.accepted
order.rejected
order.updated
order.cancelled
order.triggered

position.opened
position.updated
position.closed

execution.recorded

105. Order Accepted

Means Engine/domain accepted the order command into the applicable order state.

It must not be emitted from optimistic browser state.

106. Order Rejected

Contains:

commandId
accountId
error code
customer-safe message

107. Order Updated

Used for actual authoritative order state/property change.

108. Order Cancelled

Emitted when cancellation wins and is authoritative.

109. Cancel vs Trigger Race

Client accepts whichever authoritative ordered state arrives.

It must not merge:

cancelled
+
filled

into impossible local state.

110. Order Triggered

Pending order has met trigger condition and entered execution path.

111. Position Opened

Contains authorized:

positionId
symbol
side
volume
entry price
SL/TP
openedAt

and other contract fields.

112. Position Updated

Examples:

SL/TP changed
remaining volume changed
floating metrics changed if event model uses it

113. Position Closed

Contains final/partial semantics explicitly.

If partial close leaves position open:

position.updated
+
execution.recorded

may be more appropriate than position.closed.

114. Execution Recorded

Represents immutable execution evidence.

115. Execution Payload

May include:

executionId
orderId
positionId
symbol
side
quantity
price
timestamp
executionType
commandId

according to Trading Engine contract.

116. Trade Command Correlation

Use:

commandId
correlationId

to relate:

client action
ack
order event
execution event
position event

117. Client Trading Commands

If Socket.IO command path is selected, baseline command names:

trade.place-order
trade.cancel-order
trade.modify-position
trade.close-position
trade.partial-close
trade.close-all

118. Socket Trading Command Is Optional

The current architecture does not require Socket.IO to be the only trading-command transport.

Whichever transport is selected must preserve the same:

authentication
authorization
command identity
Engine authority
timeout semantics
idempotency

119. Command Envelope

Recommended:

{
  "commandId": "cmd_...",
  "accountId": "acc_...",
  "payload": {}
}

120. Recommended Command Metadata

Server may attach/derive:

authenticated principal
sessionId
surface
correlationId
authorized accountId
receivedAt

Browser cannot override trusted identity fields.

121. Command ID

Must uniquely identify one logical Trader command within defined scope.

122. Command Retry

If client does not know outcome:

retry same commandId

not a new ID.

123. New Command ID

Means a new logical action.

124. Command Ack

Baseline:

{
  "commandId": "cmd_...",
  "accepted": true,
  "result": {},
  "error": null
}

125. Ack Meaning

accepted must have precise semantics.

Do not use it ambiguously for both:

gateway received

and:

Engine authoritatively accepted

126. Recommended Ack States

If exact result may be uncertain, prefer explicit conceptual result:

ACCEPTED
REJECTED
UNKNOWN

rather than falsely returning accepted: false.

127. Engine Timeout

If API/realtime gateway times out waiting for Engine, distinguish:

definitely rejected
definitely accepted
outcome unknown

128. Unknown Command Outcome

Client must:

query/reconcile command/account state
or retry same commandId

Do not submit a new logical order blindly.

129. Ack Is Not Durable History

After reconnect, account/order snapshot is authoritative.

130. Command Validation

Before Engine execution:

authenticated
authorized account
payload schema valid
account state valid
command ID valid

131. Engine Revalidates Live State

Even if gateway authorizes user/account, Engine validates:

feed
account lock
margin
position limit
order state
risk/trading state

132. Frontend Optimistic Trading State

Avoid showing position as definitely opened before Engine result.

Use:

submitting/pending UI

then authoritative event/ack.

133. Duplicate Order Event

Client reducers must be idempotent by stable order/execution/position identity.

134. Challenge Event Family

Baseline:

challenge.progress
challenge.review-pending
challenge.phase-approved
challenge.phase-held
challenge.failed
challenge.expired

135. Challenge Progress

Contains server-calculated progress only.

136. Challenge Progress Payload

May include:

phase
target
current net profit
consistency status
scalping completion status
time remaining
risk summary

according to Challenge UX/contracts.

137. No Premature Pass

Do not emit a Trader-facing "passed" result simply because numerical target is reached.

Required Admin review remains authoritative.

138. Review Pending

challenge.review-pending

after Challenge becomes:

PENDING_ADMIN_REVIEW

139. Phase Approved

challenge.phase-approved

only after SUPER_ADMIN approval.

140. Phase Held

challenge.phase-held

after actual hold decision.

141. Challenge Failed

challenge.failed

only after authoritative failure.

142. Challenge Expired

challenge.expired

after authoritative expiry.

143. Challenge Event Recovery

Reconnect reloads Challenge/account snapshot.

No requirement to replay every progress event.

144. Scaling Event Family

Baseline:

scaling.progress
scaling.target-reached
scaling.account-locked
scaling.payout-count-updated
scaling.review-pending
scaling.approved
scaling.held
scaling.rejected-continue
scaling.rejected-breach

145. Scaling Progress

Contains:

current approved baseline
target Equity
current Equity
cycle
qualifying payout count
level

as authorized.

146. Target Reached

scaling.target-reached

only from authoritative target claim.

147. Target Reached Is Not Payout Paid

Do not infer:

target reached
=
Trader paid

148. Scaling Account Locked

scaling.account-locked

after authoritative lock.

149. Payout Count Updated

Only when qualifying payout PAID increments count.

150. Scaling Review Pending

Emitted when:

2/2 paid qualifying payouts
→ SCALING_REVIEW

151. Scaling Approved

Only after Admin approval.

152. Scaling Held

Only after authoritative hold.

153. Rejected Continue

scaling.rejected-continue

means Admin selected continue behavior under current rules.

154. Rejected Breach

scaling.rejected-breach

means terminal rejection/failure path if that is the selected Admin outcome.

155. Scaling Event Privacy

Do not send internal firm accounting/provider payout secrets in account room.

156. Payout Event Family

Baseline:

payout.requested
payout.status-changed
payout.paid

157. Payout Requested

Only after durable payout request exists.

158. Payout Status Changed

Payload:

payoutId
previousStatus?
status
approvedAmount where authorized
customer-safe reason where appropriate
updatedAt

159. Payout Paid

Only after authoritative PAID transition.

160. No TXID

Trader payout event excludes blockchain transaction hash.

161. Wallet Redaction

Broad event payload should use:

masked destination

or omit destination entirely.

162. Payout Reconnect

Reload payout list/detail from durable API.

163. Notification Event Family

notification.created
notification.read
notification.read-all

164. Persist Before notification.created

Canonical:

persist notification
→ COMMIT
→ emit notification.created

165. Lost Notification Event

If socket event is lost:

notification remains in durable bell state

166. Notification Created Payload

May include:

notificationId
type
category
priority
title
body
deepLink
createdAt
readAt

customer-safe only.

167. Notification Read

Emit after server confirms read state.

168. Notification Read All

Emit after durable server operation.

Payload may include:

readAt
unreadCount = 0

or client can refresh count.

169. Notification Unread Count

Durable notification state remains source.

Realtime may update displayed count after server-confirmed mutation.

170. Support Event Family

Baseline:

support.message
support.typing
support.read
support.assignment
support.status
support.presence

171. Support Message Durability

Message is durable.

Canonical:

persist message
→ COMMIT
→ emit support.message

172. Support Typing

Typing is ephemeral.

Do not persist as conversation history.

173. Typing TTL

Exact timeout is UI/realtime configuration.

Do not hardcode product/business significance.

174. Support Read

Read state is durable if Support Workspace defines it as persisted.

Emit only after server state update.

175. Support Assignment

Assignment is durable.

Room membership should update after reassignment.

176. Support Assignment Race

Realtime event follows atomic ticket assignment.

It does not resolve assignment race itself.

177. Support Status

Emitted after durable status transition:

open
resolved
reopened
etc.

according to Support domain.

178. Support Presence

Presence is ephemeral.

179. Presence Does Not Equal Assignment

An online agent is not automatically ticket owner.

180. Internal Notes

Do not emit Support internal-note content to Trader ticket room.

Use role-specific event/room/DTO if Admin/Support live update is needed.

181. Support Message Privacy

Trader receives only messages intended for Trader.

182. Support Reconnect

Reload:

ticket
messages since cursor / recent page
assignment
status

from durable API.

183. Admin Operational Events

Admin may receive signals for:

new review item
risk breach
payout request
KYC submission
payment mismatch
scaling review
provider/feed incident
competition finalization/review
support escalation

184. Admin Event Principle

Admin websocket event is a notification that a durable queue/read model changed.

It is not the queue record.

185. Admin Reconnect

Admin dashboards should refresh:

queue counts
active incidents
review tables

after reconnect.

186. Admin Event Payload

Prefer identifiers + compact summary.

Do not broadcast full sensitive KYC/fraud/financial record to every Admin socket unnecessarily.

187. Admin Room Even With One Admin

Launch has one SUPER_ADMIN, but server still enforces Admin auth and room isolation.

188. KYC Admin Signal

Example conceptual event:

admin.kyc-submitted

or another canonical registry name.

Exact names beyond the baseline list should be finalized in the event registry before implementation.

189. Payment Mismatch Signal

Admin receives compact:

paymentId
state
createdAt

then fetches detail from API.

190. Provider Incident Signal

Admin receives:

provider
state
incidentId
affected scope

without credentials.

191. Competition Event Family

Recommended from Competition specification:

competition.started
competition.ended
competition.leaderboard.updated
competition.rank.updated
competition.entry.updated
competition.warning
competition.disqualified
competition.finalized
competition.prize-awarded

Final exact names belong in the realtime event registry.

192. Competition Started

Only after authoritative ACTIVE transition.

193. Competition Ended

After competition trading end is authoritative.

194. Leaderboard Updated

Use throttled/read-model update.

Do not emit entire huge leaderboard on every trade.

195. Rank Updated

May target:

user room
competition participant room if added

with own safe rank update.

196. Finalized

Only after official final ranking is frozen.

197. Prize Awarded

Only after real PrizeAward record exists.

Do not say winner/prize during merely LIVE rank.

198. Competition Test Participants

Public realtime must not present TEST/DEMO/SIMULATION as real participants.

199. KYC Trader Events

Recommended compact state signals:

kyc.required
kyc.submitted
kyc.under-review
kyc.resubmission-required
kyc.approved
kyc.rejected

Exact registry naming can be normalized before implementation.

200. KYC Event Privacy

Do not include:

ID image
selfie
document number
fraud graph
linked users
internal reviewer notes

201. Payment Trader Events

Recommended:

payment.detected
payment.confirming
payment.confirmed
payment.mismatch-review
payment.refunded

Exact names follow registry.

202. Payment Event Is Not Provider Webhook

Provider webhook is backend input.

Trader realtime event is normalized customer-safe output after state transition.

203. Funded Events

Potential:

funded.activated
funded.status-changed
funded.mode-selected
funded.failed

Only if registered by Funded domain contract.

204. Certificate & Operational Events

Realtime event specifications:
- `certificate.ready` (emitted to user room when certificate PDF/record is generated; formatted CERT-00000001)
- `certificate.revoked` (emitted to user & admin room when certificate is revoked)
- `affiliate.commission_earned` (emitted when payment confirmed + challenge created)
- `affiliate.tier_updated` (emitted when lifetime purchase threshold crosses tier boundary)
- `transparency.updated` (emitted to public transparency stream on aggregate update)
- `trade.swap_applied` (emitted to account room with explicit SWAP_CHARGE or SWAP_CREDIT and updated balance)

205. Reconnect

Canonical reconnect:

socket transport reconnects
→ authenticate session
→ validate session/surface
→ re-authorize rooms
→ fetch/receive fresh snapshots
→ record current sequence/version
→ resume incremental events

206. Do Not Replay Blind Client State

Forbidden:

client reconnects
→ sends old local positions
→ server accepts them as truth

207. Snapshot First

Prefer:

snapshot
→ sequence
→ live events

208. Race During Snapshot

Need a strategy so an event occurring during snapshot fetch is not silently lost.

209. Recommended Snapshot Boundary

Snapshot returns:

state
+
sequence/version

Then client accepts only events after that boundary.

210. Event Arrives Before Snapshot Applied

Client may buffer a bounded set or discard and resnapshot according to client architecture.

Do not apply unknown-order patches blindly.

211. Gap Detection

If:

expected sequence = 101
received = 104

client detects gap.

212. Gap Recovery

stop trusting incremental local state
→ request fresh snapshot
→ replace/reconcile
→ resume

213. No Infinite Replay Requirement

Launch design does not require a durable replay log of every Socket.IO event.

214. Durable Domain History

If client needs historical records:

API/database

not Socket replay.

215. Sequence Scope

Sequence may be:

per account
per symbol
per ticket
per user notification stream
per service/read model

depending event family.

216. No Fake Global Sequence

Do not force one global sequence across all events unless infrastructure has a real need.

217. Per-Account Sequence

Useful for:

orders
positions
account metrics
risk

218. Per-Symbol Sequence

Useful for quotes.

219. Support Sequence

Ticket message cursor/sequence may be separate from presence/typing.

220. Ephemeral Events and Sequence

Typing/presence may not require durable gap detection.

221. Out-of-Order Event

If sequence is lower than current applied:

ignore as stale

for stateful reducer, while diagnostics may record it.

222. Duplicate Event

If same event/sequence arrives twice:

client reducer remains idempotent

223. Sequence Reset

If producer/restart can reset sequence, include stream generation/epoch or use durable account sequence.

Do not silently compare incompatible generations.

224. Exact Sequence Implementation

The exact persistence/generation strategy can vary by event family.

The requirement is:

detect unsafe gaps/reordering where it matters

225. Authentication

Socket handshake requires valid authenticated session.

226. JWT/Session Validation

Validate according to Auth spec:

JWT signature
issuer
audience
surface
expiry
sid
token version
session validity
revocation state where required

227. Access JWT Storage

Realtime transport design must not require insecure localStorage JWT handling.

Follow Auth Security document.

228. Cookie Auth

If cookie-based socket auth is used:

Origin
CSRF-like connection protections where applicable
SameSite/Secure policy

must align with Auth Security.

229. Auth Payload

Do not put long-lived secrets in query string URLs.

230. Session Expiry

Long-lived socket must not stay privileged forever after underlying session expires/revokes.

231. Revalidation

Realtime layer should support:

periodic/session-event revalidation
forced disconnect

232. Logout

Logout should disconnect/revoke relevant authenticated sockets where practical.

233. Logout All

All sockets tied to revoked sessions become invalid.

234. Password Reset

Required session revocation propagates to realtime.

235. User Suspension

Suspended user sockets should be disconnected/denied according to Auth policy.

236. Admin Revocation

Admin privileged socket must not survive revoked Admin session.

237. Room Subscription Request

Request schema:

room type
resource identifier

Server resolves permission.

238. Subscription Rate Limit

Apply rate/cap to prevent subscription churn abuse.

Exact numbers remain configuration/TBD.

239. Maximum Symbol Subscriptions

Exact per-socket/user limit is not canonically locked.

Configure and load-test.

240. Failed Join

Return safe error:

UNAUTHORIZED
FORBIDDEN
INVALID_RESOURCE
SUBSCRIPTION_LIMIT

without leaking existence where security policy requires.

241. Presence Privacy

Do not expose full user online presence globally unless product explicitly needs it.

242. Support Presence Scope

Presence is scoped to Support workspace operational needs.

243. Backpressure

Protect Engine and gateway from slow clients.

244. Event Priority

Recommended conceptual priority:

P0 account/risk/trade state
P1 durable business status
P2 quotes
P3 cosmetic presence/typing

Exact implementation may differ.

245. Critical State vs Quote

Do not let quote flood starve:

risk.breach
position.closed
account.locked
payout.paid

246. Quote Coalescing Under Pressure

Increase coalescing / reduce browser quote frequency before compromising Engine.

247. Cosmetic Event Dropping

Typing/presence may be dropped first under pressure.

248. Slow Client

If outbound queue exceeds configured safety threshold:

coalesce
drop ephemeral
resnapshot requirement
disconnect slow socket

according to implementation.

249. Exact Backpressure Thresholds

Remain:

TBD

Measure through load testing.

250. No Unbounded Buffer

Never keep infinite per-socket queued events.

251. Engine Isolation

Socket write latency must never block Engine tick processing loop.

252. Gateway Isolation

Use asynchronous boundary/queue/fanout so a slow browser cannot stall:

provider ingestion
Engine execution
risk evaluation

253. Reconnect Storm

After gateway/network incident, thousands of clients may reconnect together.

Use:

jitter
connection limits
snapshot load control
subscription batching

as needed.

254. Client Reconnect Backoff

Use bounded exponential backoff with jitter.

255. Server Overload

May reject/slow new websocket connections safely.

Existing trading durability remains unaffected.

256. Redis Adapter

When API/socket layer scales horizontally:

Socket.IO Redis adapter/fanout

is recommended.

257. Redis Purpose

Redis coordinates:

cross-node room broadcast
presence
ephemeral fanout

258. Redis Is Not Realtime Truth

Redis outage may lose/degrade realtime delivery.

It must not erase:

ledger
payout
Challenge state
Support message
notification record
trade execution

259. Redis Outage

Expected effects may include:

cross-node broadcast degraded
presence inaccurate
some clients miss events

260. Redis Outage Recovery

After recovery:

clients resnapshot authoritative state

261. Single-Node Local Development

Redis adapter may be optional locally if one gateway node is used.

Contract behavior should remain same.

262. Horizontal Gateway Scaling

Each node must authorize its own socket connections.

Do not trust room membership published from an unauthenticated client.

263. Sticky Sessions

Whether Socket.IO deployment requires sticky sessions depends on transport/configuration.

Document deployment decision in Infra rather than assuming here.

264. WebSocket vs Polling Fallback

Socket.IO may use supported transports.

Exact transport policy belongs to deployment/network testing.

265. Durable Outbox → Realtime

For durable domain events:

domain transaction
→ outbox
→ worker/publisher
→ realtime

is safe where event cannot be lost between commit and publication.

266. Engine Live Events

High-frequency Engine events such as quote/account mark updates may use direct runtime event path rather than PostgreSQL outbox per tick.

267. No Outbox Per Quote

Do not insert one PostgreSQL outbox row per market tick.

268. Material Trading Event Persistence

Execution/position/order durable state is persisted according to Trading Engine.

Realtime event reports that authority.

269. Durable Event Publication Failure

If committed domain state exists but realtime publish fails:

do not roll back domain transaction

Client recovers via snapshot/API.

270. Realtime Publication Retry

Retry may cause duplicates.

Clients must tolerate duplicates.

271. Notification Publication

Notification record is durable before websocket event.

272. Support Message Publication

Message record durable before websocket event.

273. Admin Queue Publication

Queue record/read model exists independent of websocket signal.

274. No Business Logic in Socket Gateway

Gateway should not recalculate:

Challenge pass
risk breach
payout amount
rank
margin

275. Socket Gateway Responsibilities

Primarily:

authenticate
authorize
validate realtime contract
route
subscribe/unsubscribe
apply delivery policy
ack
observe

276. Trading Command Gateway

If used, it forwards an authorized typed command to Engine.

It does not simulate fill logic.

277. API ↔ Engine Contract

Server forwards trusted:

principal
session ID
authorized account ID
clientCommandId
correlation ID
payload

Engine does not trust browser identity fields.

278. Internal Transport

Exact API↔Engine command transport remains an architecture decision.

Do not equate Socket.IO browser transport with internal service transport.

279. Unknown Internal Outcome

If gateway cannot determine Engine result:

UNKNOWN

must remain distinguishable.

280. Realtime Error Envelope

Recommended:

{
  "code": "ACCOUNT_LOCKED",
  "message": "Trading is currently unavailable for this account.",
  "retryable": false,
  "correlationId": "cor_..."
}

Do not expose stack traces.

281. Stable Error Codes

Use same domain error registry as HTTP where applicable.

282. Error Privacy

Do not leak:

SQL
internal hostnames
JWT contents
provider credentials
fraud evidence

283. Validation Error

Return bounded field-level info only for user-correctable command payload.

284. Rate Limits

Apply realtime-specific limits for:

connection attempts
auth failures
room joins
symbol subscription churn
trading commands
typing events
presence updates

285. Trading Rate Limit Is Not Integrity

Rate limiting does not replace:

command idempotency
position limit
margin check
account lock

286. Shared NAT

Connection rate policy should avoid permanently penalizing legitimate shared networks.

Exact bucket config follows Auth Security.

287. Abuse

Repeated unauthorized room joins should:

reject
log/security-signal
rate-limit

288. Payload Size Limits

Set bounded max packet/payload size.

Exact values are configuration.

289. Binary Payloads

Do not send KYC files or arbitrary document blobs through realtime.

Use authorized storage/API download.

290. Compression

Socket compression may be configured based on load tests.

Avoid wasting CPU compressing tiny high-frequency quote frames if not beneficial.

291. Serialization

JSON is suitable baseline.

Do not introduce binary protocol until measured need.

292. Event Batching

Quote batching may improve fanout if carefully designed.

Do not batch unrelated critical state so one malformed item invalidates everything without recovery.

293. Observability

Realtime needs dedicated metrics.

294. Connection Metrics

Recommended:

realtime_connections
realtime_connections_total
realtime_auth_failures_total
realtime_disconnects_total

295. Room Metrics

realtime_room_joins_total
realtime_room_join_denied_total
realtime_symbol_subscriptions

296. Event Metrics

realtime_events_emitted_total
realtime_events_dropped_total
realtime_events_coalesced_total
realtime_event_delivery_errors_total

297. Backpressure Metrics

realtime_slow_clients
realtime_outbound_queue_depth
realtime_slow_client_disconnects_total

298. Quote Metrics

realtime_quote_updates_emitted_total
realtime_quote_coalesced_total
realtime_quote_fanout_latency_seconds

299. Reconnect Metrics

realtime_reconnects_total
realtime_snapshot_recovery_total
realtime_sequence_gap_total

300. Redis Metrics

realtime_redis_adapter_errors_total
realtime_cross_node_publish_failures_total

301. Metric Labels

Safe:

namespace
eventType
result
disconnectReason

Avoid high-cardinality:

userId
accountId
socketId
ticketId

in metrics.

302. Structured Logs

Useful:

socketId
principalType
user/admin/support internal ID where policy allows
namespace
roomType
eventType
commandId
correlationId
result

303. Do Not Log Every Quote

Use metrics/sampling.

304. Security Logs

Log:

auth failure
forbidden room join
abusive subscription churn
invalid command schema
surface mismatch
session revoked disconnect

305. Log Redaction

Never log raw:

JWT
cookie session secret
password
wallet private data unnecessarily
KYC PII
provider secret

306. Tracing

Critical trading command can trace:

browser command
→ gateway
→ Engine
→ durable commit
→ ack/event

307. Latency Measurement

Track separately:

command round-trip
Engine processing
event publish
quote fanout

308. Exact Latency SLO

Not canonically locked here.

Measure/load-test before committing SLA.

309. Health

Realtime health should distinguish:

process alive
Socket.IO accepting
Redis adapter healthy
Engine event source healthy

310. Public Health

Expose minimal info publicly.

Detailed realtime/Redis/Engine diagnostics remain protected.

311. Admin Realtime Health

Admin may see:

connected clients
Redis adapter state
event lag
slow clients
sequence-gap rate
reconnect rate

312. Realtime Incident

Create/associate incident when:

large reconnect storm
Redis adapter outage
gateway unavailable
severe event lag
authorization isolation failure

313. Realtime Outage Principle

Realtime outage does not automatically mean:

trading Engine down
payments lost
payouts lost
Support messages lost

Durable/system components are assessed independently.

314. Trader UX During Realtime Outage

Show safe:

Reconnecting...
Live updates unavailable

and disable/route trading actions according to actual command-channel availability.

315. Do Not Fake Connected State

If socket is disconnected, UI should not show stale values as live without indicator.

316. Stale Account UI

Show last update / reconnect state.

317. Reconnect Toast

Avoid repeated noisy toasts during brief network flaps.

Use persistent connection status where needed.

318. Offline Browser

Browser may display cached last state as:

stale/read-only

but cannot treat it as current authority.

319. Mobile Background

Mobile/browser tabs may suspend sockets.

On foreground:

revalidate connection
refresh snapshot if needed

320. Visibility Optimization

UI may reduce quote rendering for hidden tab.

Engine processing unaffected.

321. Testing — Room Authorization

Must test:

Trader own user room
Trader other user room denied
Trader own account
Trader other account denied
Trader symbol allowed
Trader Admin room denied
Support authorized ticket
Support unrelated ticket denied
Support Admin room denied
Admin room allowed

322. Testing — Namespace Isolation

Trader token on /system denied
Support token on Admin system stream denied
expired token denied
wrong surface denied

323. Testing — Session Revocation

logout
logout all
password reset
suspension
Admin revoke
refresh reuse

cause required socket loss/revalidation.

324. Testing — Event Envelope

Validate:

type
version
occurredAt
sequence
data schema
optional IDs

325. Testing — Event Version

Old client handling for compatible/additive fields and deliberate breaking-version behavior.

326. Testing — Quotes

subscribed symbol received
unsubscribed not received
4–10/sec coalescing target
Engine processes all authoritative ticks
stale/out-of-order display handling
feed status

327. Testing — Account Snapshot

authorized data only
coherent sequence
positions/pending bounded
account switch
reconnect

328. Testing — Trading Commands

valid command
invalid schema
unauthorized account
duplicate commandId
same ID different payload
Engine reject
Engine accept
Engine timeout unknown
same-ID retry

329. Testing — Order Races

cancel vs trigger
close vs SL
partial close concurrency
close-all repeat

client converges to authoritative state.

330. Testing — Challenge

progress
review pending
Admin approve
hold
failure
expiry
no premature passed event

331. Testing — Scaling

target reached
account locked
payout count only after PAID
2/2 review
approve
hold
continue
breach/fail
duplicate delivery

332. Testing — Payout

requested
status changes
paid
wallet redaction
no TXID
reconnect recovery

333. Testing — Notifications

persist before emit
lost emit
reload bell
read
read all
cross-user isolation

334. Testing — Support

message persist-before-emit
typing ephemeral
presence ephemeral
assignment
ticket claim
internal note privacy
reconnect history

335. Testing — Admin

queue signal
no queue data loss if event missed
KYC signal privacy
payment mismatch
provider incident

336. Testing — Competition

started
live leaderboard
own rank
finalized
prize
test participant isolation

337. Testing — Sequence

in-order
duplicate
gap
out-of-order
generation reset
snapshot recovery

338. Testing — Reconnect

brief disconnect
long disconnect
token expired while offline
room permissions changed
account changed
snapshot while events arrive

339. Testing — Redis Outage

single-node local delivery if applicable
cross-node degradation
durable state unaffected
recovery snapshot

340. Testing — Slow Client

outbound backlog
quote coalescing
ephemeral drop
disconnect
Engine unaffected

341. Testing — Reconnect Storm

Load thousands/target concurrency reconnecting.

Verify:

auth service
snapshot API
Redis
gateway
Engine

remain controlled.

342. Testing — Security

room IDOR
namespace privilege escalation
oversized payload
event injection
command tampering
auth token leakage
origin/CORS policy
subscription abuse

343. Testing — Contract Compatibility

CI should build:

server event producer
web consumer
admin consumer
support consumer

against shared contract package.

344. Testing — No Durable Dependency on Socket

Disable realtime entirely and verify durable:

payment
payout
Challenge review
KYC
notification
Support message
ledger

still exists/recoverable.

345. Load Testing

Test overall target:

~1,000 concurrent/logged-in users
multiple symbol subscriptions
4–10 quote UI updates/sec
active account events
Support/Admin traffic

346. Hot Symbol Load

Large percentage of clients subscribe to:

EURUSD
XAUUSD
major index

347. Fanout Efficiency

One source quote should fan out efficiently to room subscribers.

Avoid per-user duplicate provider processing.

348. Multiple Symbols Load

Test realistic watchlists + chart symbol.

349. Mixed Event Load

Test quote flood while:

breach
position close
payout
notification

events still deliver promptly.

350. Browser CPU Load

Throttle UI rendering enough to remain responsive.

Realtime network rate alone is not sufficient; React rendering must also be profiled.

351. Memory Load

No unbounded:

socket buffers
room metadata
event replay arrays
typing state

352. Acceptance Criteria — Core

Realtime is acceptable when:

Socket.IO is the transport;

realtime is not durable truth;

every room join is authorized;

Trader/Admin/Support surfaces are isolated;

shared event contracts are versioned;

reconnect uses snapshot + events.

353. Acceptance Criteria — Market Quotes

Complete when:

only subscribed symbols are delivered;

UI receives approximately 4–10 updates/sec for actively changing symbols under normal target configuration;

Engine tick/risk processing is not throttled by UI policy;

feed state is visible;

slow clients cannot block Engine.

354. Acceptance Criteria — Account/Trading

Complete when:

account snapshots are authorized and coherent;

orders/positions/executions have stable IDs;

trading events include command/correlation identity where useful;

duplicate delivery is safe;

sequence gaps trigger snapshot recovery.

355. Acceptance Criteria — Trading Commands

If Socket.IO trading commands are used, complete when:

command envelope is typed;

account ownership is server-verified;

command ID is idempotent;

Engine revalidates live state;

accepted/rejected/unknown outcomes are distinguishable;

timeout never causes blind new-ID retry.

356. Acceptance Criteria — Challenge/Risk

Complete when:

progress is server-calculated;

review pending is distinct from pass;

no passed/approved event occurs before required Admin approval;

breach/lock/failure events reflect authoritative state.

357. Acceptance Criteria — Scaling

Complete when:

target event comes from authoritative target claim;

account lock is authoritative;

payout count changes only after PAID qualifying payout;

review/approve/hold/reject outcomes are state-derived;

reconnect restores scaling snapshot.

358. Acceptance Criteria — Payout

Complete when:

payout events follow durable payout state;

full wallet is not broadly broadcast;

Trader receives no TXID;

PAID is not emitted at APPROVED/PROCESSING;

missed event is recoverable from API.

359. Acceptance Criteria — Notifications

Complete when:

notification persists before emit;

read/read-all follow durable state;

user-room isolation holds;

reconnect reloads unread/recent notifications.

360. Acceptance Criteria — Support

Complete when:

messages are durable;

typing/presence are ephemeral;

ticket room is authorized;

assignment changes room access correctly;

internal notes cannot leak to Trader;

reconnect restores message history.

361. Acceptance Criteria — Admin

Complete when:

Admin room requires Admin auth;

operational queue events are signals only;

missed events do not lose queue entries;

sensitive details are fetched through authorized API;

provider incidents are visible safely.

362. Acceptance Criteria — Authentication

Complete when:

handshake validates session/surface;

arbitrary room IDs are not trusted;

revoked sessions lose realtime access;

long-lived socket cannot bypass token/session revocation indefinitely;

subscription abuse is rate-limited.

363. Acceptance Criteria — Backpressure

Complete when:

quotes can coalesce;

cosmetic events may drop first;

critical account/trade/risk events are prioritized;

outbound buffers are bounded;

slow client can be disconnected;

Engine loop remains isolated.

364. Acceptance Criteria — Redis

Complete when:

horizontal nodes can fan out through Redis adapter;

Redis outage is observable;

durable business/financial truth remains intact;

clients recover through snapshot after degraded delivery.

365. Acceptance Criteria — Contracts

Complete when:

schemas live in packages/contracts/realtime;

producers and consumers use shared schemas;

event names/versions are registered;

contract changes trigger tests;

unsafe breaking change cannot silently deploy.

366. Explicit Non-Goals at Launch

Do not introduce without measured need/architecture approval:

Kafka
durable replay of every websocket event
event sourcing of entire platform
full raw-tick Socket.IO broadcast
one global platform event sequence
frontend-authoritative trade state
public Admin/system stream
KYC document transfer over websocket
payout TXID to Trader
unbounded reconnect replay

367. Explicit TBDs

Remain unresolved/configurable:

exact realtime backpressure thresholds
exact max subscriptions per user/socket
exact payload-size limit
exact session revalidation interval
exact Socket.IO transport/fallback policy
exact sticky-session requirement for deployment topology
exact event-version compatibility window
exact per-family sequence storage/generation mechanism
exact browser quote frequency within recommended 4–10 range
exact API↔Engine internal transport
whether trading commands use Socket.IO, HTTP, or another approved low-latency server path

368. AI / Codex Rule — Realtime Is Not Truth

Never implement:

socket event emitted
→ therefore business state is durable

369. AI / Codex Rule — Persist First Where Required

For durable domain state:

commit
→ emit

or transactional-outbox-driven publish.

370. AI / Codex Rule — No Quote Throttle in Engine

UI throttling must not alter Engine risk/execution processing.

371. AI / Codex Rule — Authorize Every Room

Never trust room/resource identifiers from browser.

372. AI / Codex Rule — No Blind Command Retry

Unknown Engine outcome:

same commandId / reconcile

not a new logical command.

373. AI / Codex Rule — Snapshot on Gap

Do not invent missing state from client history.

374. AI / Codex Rule — No Sensitive Broadcast

Do not place:

full wallet
TXID
KYC raw docs
fraud graph
provider secrets

in broad realtime events.

375. AI / Codex Rule — No Redis Durability Assumption

Redis/socket fanout failure must not corrupt durable truth.

376. AI / Codex Rule — Shared Contract Only

Do not create divergent hand-written event interfaces in each app.

377. Final Realtime Principle

The realtime model is:

Authoritative State
→ typed/versioned event
→ authorized room
→ bounded realtime delivery
→ client reducer

Recovery is:

disconnect / gap / uncertainty
→ authenticate
→ fetch authoritative snapshot
→ establish sequence
→ resume incremental events

Never:

websocket event
=
database truth

Never:

browser local state
→ reconnect
→ server truth

Never:

slow client
→ block Engine

PropFirm V2 realtime must remain:

authorized
versioned
ordered where necessary
recoverable
privacy-safe
backpressure-aware
horizontally scalable
non-authoritative for durability

When realtime delivery is uncertain:

reload authoritative state

rather than guessing what happened.