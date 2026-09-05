28 — Market Data

Project: PropFirm V2
Domain: Live quotes, symbol specifications, market sessions, subscriptions, feed health, browser distribution and historical market-data boundaries
Primary Interface: MarketDataProvider
Local/Test Implementation: MockMarketDataProvider
Selected Initial Live Implementation: BiQuoteMarketDataProvider over SignalR
Future Implementations: CommercialFeedProvider, optional Mt5DwxMarketDataProvider
Consumers: Trading Engine, Risk Engine, API read models, Realtime gateway, Admin/Support diagnostics
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → provider adapters
Related Docs: 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 25-REALTIME-EVENTS.md, 31-PROVIDER-INTEGRATIONS.md, 32-PERFORMANCE-SCALING.md

1. Purpose

The Market Data subsystem provides authoritative normalized market information to PropFirm V2.

It is responsible for:

provider connectivity
quote ingestion
quote normalization
quote validation
symbol specifications
market-session information
symbol tradability context
tick ordering
freshness/staleness detection
feed health
subscription management
browser-safe quote distribution
provider reconnect/reconciliation
historical-data boundaries
mock deterministic scenarios
operational evidence/metrics

It is not responsible for:

trade execution decisions
risk-rule decisions
challenge completion
news-calendar rules
payout logic
KYC
financial ledger
frontend-authoritative pricing

2. Core Principle

The Engine consumes:

NormalizedTick
NormalizedSymbolSpec
NormalizedMarketSession
NormalizedFeedState

Never provider-native payloads.

Provider-specific logic stays inside adapters.

3. Provider Boundary

Use:

MarketDataProvider

Implementations:

MockMarketDataProvider
BiQuoteMarketDataProvider      [selected live]
CommercialFeedProvider         [future]
Mt5DwxMarketDataProvider       [optional future]

Domain/Engine consumes normalized data only.

This preserves the existing baseline.

4. Provider Responsibilities

A provider adapter may be responsible for:

connect
disconnect
authenticate
subscribe
unsubscribe
receive raw quote
receive raw symbol spec
receive raw session state
normalize
validate provider-specific fields
map provider symbols
track provider sequence
track provider timestamps
surface provider health
reconnect

5. Provider Must Not Decide Domain Rules

Adapter must not decide:

Challenge breach
Funded breach
SL/TP consequence
scaling target
position limit
news violation
profit target
payout eligibility

It only supplies normalized market facts.

6. Provider Interface — Conceptual

A future TypeScript interface may conceptually expose:

connect()
disconnect()
getHealth()

listSymbols()
getSymbolSpec(symbol)

subscribeQuotes(symbols)
unsubscribeQuotes(symbols)

onTick(handler)
onSymbolSpec(handler)
onHealth(handler)

getCurrentQuote(symbol)
getHistoricalBars(...)      [optional/future]

Exact method names belong to code/API design.

7. Provider Capability Model

Not every provider supports every function.

Recommended capability flags:

LIVE_QUOTES
SYMBOL_SPECS
MARKET_SESSIONS
HISTORICAL_BARS
PROVIDER_SEQUENCE
EXECUTION_STATE
SWAP_DATA
COMMISSION_DATA
MARGIN_DATA

Consumers must not assume unavailable capability exists.

8. Provider Identity

Every normalized fact should be traceable to:

providerId
providerConnectionId / feedInstanceId where useful

for operational evidence and reconciliation.

9. Provider Priority

If multiple providers are introduced later, active-provider priority/failover must be explicit configuration.

Do not silently switch price source merely because another connection is available.

10. Normalized Tick

Canonical base fields:

symbol
bid
ask
providerTimestamp
receivedTimestamp
providerSequence?

Preserved from the baseline.

11. Recommended Extended Tick Metadata

Implementation may additionally carry:

providerId
feedInstanceId
normalizedSequence
rawSymbol
qualityFlags
isSnapshot
sourceLatencyMs

These are engineering metadata, not business-price changes.

12. Tick Decimal Types

bid and ask must use decimal-safe representation.

Do not parse into binary floating-point for authoritative Engine math.

13. Tick Validation — Numeric

Reject/quarantine tick if:

bid is NaN / invalid
ask is NaN / invalid

14. Tick Validation — Positive Price

For instruments where positive pricing is expected:

bid > 0
ask > 0

Provider-specific exceptional instruments must be documented rather than silently accepted.

15. Tick Validation — Spread Sanity

Normal assumption:

ask >= bid

If provider transiently violates this:

do not silently normalize by swapping values

Use adapter policy:

quarantine
drop
flag
log
degrade feed

depending severity/configuration.

Day 30 policy: an otherwise valid abnormal-spread quote is retained as authoritative evidence with
`ABNORMAL_SPREAD`, the symbol is DEGRADED and a required symbol cannot restore Engine READY until a
normal-spread fresh quote arrives. A large price jump is retained with `ABNORMAL_JUMP` as diagnostic
evidence because legitimate gaps must remain processable; jump alone does not make the quote invalid.

16. No Synthetic Spread Repair

Forbidden:

if ask < bid:
    ask = bid

unless an explicitly approved provider-normalization rule exists.

This would fabricate executable pricing.

17. Tick Timestamp Validation

Validate that:

providerTimestamp
receivedTimestamp

are parseable valid instants.

18. Received Timestamp

receivedTimestamp is assigned by PropFirm infrastructure as close as possible to ingestion.

It must not come from the browser.

19. Provider Timestamp

providerTimestamp represents provider/source market time where supplied.

Preserve original semantic precision.

20. Provider Timestamp Missing

If provider does not provide authoritative event timestamp:

receivedTimestamp

may become the only local timing evidence.

Mark capability/quality explicitly.

Do not fabricate provider timestamp.

21. Timestamp Clock

System receipt clocks should use a monotonic/controlled clock abstraction where ordering calculations require reliability.

Persist wall-clock timestamp for audit/operations.

22. Provider Sequence

Prefer provider sequence when available.

Existing rule:

provider sequence > timestamp heuristic

for provider-defined quote ordering.

23. Provider Sequence Scope

Document whether provider sequence is:

global
per symbol
per connection
per channel

Do not compare sequences across incompatible scopes.

24. Normalized Sequence

PropFirm may assign an internal monotonically increasing sequence per:

provider + symbol

after accepting a valid authoritative tick.

This supports browser/realtime gap detection.

25. Tick Identity

If provider has stable message ID/sequence:

providerId + scope + sequence

may identify logical tick.

Without it, duplicate detection is best-effort.

26. Duplicate Tick

Exact duplicate should not:

double-trigger pending order
double-trigger SL/TP
double-run risk consequences

Engine action idempotency remains the final safety boundary.

27. Tick Ordering

Preferred order:

provider sequence
→ provider timestamp
→ receipt timestamp
→ adapter-specific deterministic tie-break

only where semantically valid.

28. Late Tick

A late tick is a valid provider event older than current accepted quote according to ordering policy.

Late tick handling must not move current quote backward silently.

29. Late Tick Policy

Recommended:

classify
record metric
drop from current-quote mutation
optionally preserve diagnostic evidence

Exact tolerated lateness remains:

TBD

30. Out-of-Order Burst

If out-of-order rate spikes:

feed may become DEGRADED

according to configured health policy.

Exact threshold remains operational configuration.

31. Tick Gap

A price gap is valid if provider jumps directly from:

price A
→ price C

without observing intermediate B.

Engine must process crossing semantics.

32. Crossing Principle

Do not require:

price == trigger

for:

Limit
Stop
Stop Loss
Take Profit
Risk threshold
Scaling target where price-derived Equity crosses

33. Symbol Specs

Provider supplies where available:

symbol
digits
tick size
tick value
contract size
spread
sessions
margin properties
swap
commission-related data

Do not hardcode final values.

34. Recommended Normalized Symbol Spec

Conceptual:

symbol
providerSymbol
category
baseCurrency?
quoteCurrency?
profitCurrency?
marginCurrency?
digits
pointSize?
tickSize
tickValue
contractSize
minVolume?
maxVolume?
volumeStep?
tradeMode?
sessions?
marginModel?
marginProperties?
swapLong?
swapShort?
swapMode?
commissionModel?
commissionData?
updatedAt
providerVersion?

Only populated fields supported by provider are authoritative.

35. Symbol Canonical Name

Platform should maintain one canonical symbol identifier.

Examples:

EURUSD
XAUUSD
US30

Provider aliases may differ.

36. Symbol Mapping

Use explicit mapping:

canonical symbol
↔ provider symbol

Examples could include suffixes/prefixes, but never guess them.

37. No String-Heuristic Symbol Mapping

Avoid logic such as:

remove ".m"
remove "_pro"
take first six characters

without configured provider mapping.

38. Symbol Category

Canonical categories:

FOREX
METAL
INDEX

No crypto trading instruments.

39. Forex Category

Forex instruments use platform leverage:

1:30

subject to exact margin implementation.

40. Metals Category

Metals:

1:10

41. Indices Category

Indices:

1:10

42. Margin Algorithm Boundary

Leverage is known.

Exact margin calculation is not owned by Market Data alone.

It depends on:

provider symbol spec
contract size
margin mode
currency conversion
Trading Engine margin implementation

Do not invent missing formulas here.

43. Digits

digits is presentation/price-precision metadata.

Do not derive tick size solely from digits if provider gives explicit tick size.

44. Tick Size

tickSize is the minimum price increment as defined by provider/spec.

Use it for validation/rounding where applicable.

45. Tick Value

Provider semantics must be normalized carefully.

Tick value may depend on:

symbol
account currency
contract
price
provider margin/profit model

Do not assume a universal formula if provider supplies authoritative value/model.

46. Contract Size

Use provider/spec value.

Never hardcode:

100,000

for all Forex/CFD symbols.

47. Volume Constraints

Where provider supplies:

minVolume
maxVolume
volumeStep

normalize them.

These are provider/symbol constraints, not a PropFirm-wide max-lot rule.

48. Spread Field

Provider may expose a quoted/default spread spec.

Live executable spread remains:

ask - bid

before optional platform spread markup.

49. Spread Markup Boundary

Market Data supplies provider quote.

Trading Engine applies configured platform spread markup.

Do not mutate raw normalized provider quote invisibly.

50. Raw vs Effective Quote

Recommended conceptual separation:

RawNormalizedQuote
EffectiveExecutionQuote

Where:

RawNormalizedQuote
=
provider-normalized bid/ask

EffectiveExecutionQuote
=
raw quote + configured Engine execution adjustments

51. Market Data Evidence

For trade disputes, preserve enough information to reconstruct:

provider quote
effective quote
spread
slippage
execution configuration version

Exact retention strategy belongs to Trading/Database docs.

52. Symbol Spec Versioning

When a spec changes:

record version/effective time
update active Engine cache
preserve old execution evidence

53. Spec Update Types

Possible changes:

session
digits
tick size
contract size
margin properties
swap
commission
trade mode
volume limits

Some are more dangerous than others.

54. Critical Spec Change

A critical runtime change may require:

temporary symbol halt
reconciliation
Engine cache update
Admin alert

Exact policy depends on field/provider.

55. Spec Drift Detection

Periodically compare:

cached active spec
provider current spec

where provider supports queries.

56. Tradable Categories

Supported launch categories:

Forex
Metals
Indices

No crypto trading instruments.

57. Provider Universe

Provider may expose hundreds/thousands of symbols.

Platform does not automatically enable them.

57.1 Exact Launch Universe

The canonical trading universe contains exactly 30 enabled symbols:

Forex (20): EURUSD, GBPUSD, USDJPY, USDCHF, AUDUSD, USDCAD, NZDUSD, EURGBP, EURJPY,
GBPJPY, EURCHF, EURCAD, EURAUD, GBPAUD, GBPCAD, GBPCHF, AUDJPY, AUDCAD, CADJPY, CHFJPY.

Metals (2): XAUUSD, XAGUSD.

Indices (8): US30, US500, NAS100, GER40, UK100, JP225, FRA40, AUS200.

BiQuote provider aliases are explicit: NAS100 maps to USTEC, GER40 maps to DE30 and FRA40 maps to
FR40. The other 27 provider symbols equal their canonical names. Aliases terminate inside the
BiQuote adapter; canonical Engine state never adopts provider aliases. The provider-neutral launch
registry contains canonical symbol, asset class and enabled state only. MarketDataProvider subscribe,
unsubscribe, desired-subscription and active-subscription values are canonical. The Mock provider
therefore uses NAS100, GER40 and FRA40 directly.

58. Symbol Allowlist

Admin policy decides tradability.

Existing principle:

provider supports symbol
+
platform allows symbol
=
candidate tradable symbol

59. Denylist

Admin may disable symbol explicitly.

Deny takes precedence over broad category allow.

60. Tradability Snapshot

Engine uses active policy/spec cache.

Do not query PostgreSQL on every tick or order.

61. Symbol Policy Version

Recommended:

symbolPolicyVersion

so executions can reference the active configuration.

62. Symbol Disable — New Orders

When symbol becomes disabled:

reject new opening orders

according to Trading Engine policy.

63. Existing Positions on Disable

Do not assume automatic close.

Symbol-disable behavior for existing exposure must be explicit in Trading/System policy.

64. Provider Trade Mode

If provider reports symbol closed/disabled:

market availability must reflect it

Do not let Admin allowlist override a provider-untradable state.

65. Effective Tradability

Conceptually:

Provider Available
AND
Platform Symbol Enabled
AND
Market Session Open
AND
Feed Healthy/Fresh
AND
Platform Trading Mode Allows

then market-dependent trading may proceed.

Final decision belongs to Trading Engine.

66. MockMarketDataProvider

Required for deterministic development.

67. Mock Requirements

Mock provider must be:

deterministic
seedable where random mode exists
scriptable
fast
controllable
replayable
test-friendly

68. Mock Scenario — Monotonic Rise

Generate:

100.00
100.01
100.02
...

for deterministic target/TP/crossing tests.

69. Mock Scenario — Monotonic Fall

Generate decreasing sequence.

Useful for:

SL
drawdown
risk breach

70. Mock Scenario — Gap Up

Example:

100
→ 105

without intermediate ticks.

71. Mock Scenario — Gap Down

Example:

100
→ 95

72. Mock Scenario — Spread Widening

Hold midpoint approximately stable while increasing:

ask - bid

for spread/risk tests.

73. Mock Scenario — SL Crossing

Jump across SL without equality.

74. Mock Scenario — TP Crossing

Jump across TP.

75. Mock Scenario — Pending Trigger

Trigger:

Limit
Stop

with exact/crossed/gapped cases.

76. Mock Scenario — Stale Feed

Stop publishing accepted valid ticks while connection may remain open.

77. Mock Scenario — Disconnect

Emit provider connection loss.

78. Mock Scenario — Reconnect

Reconnect and require reconciliation before HEALTHY/READY.

79. Mock Scenario — Out-of-Order

Emit:

seq 10
seq 12
seq 11

or timestamp-equivalent scenario.

80. Mock Scenario — Duplicate Tick

Emit same logical event twice.

81. Mock Scenario — Invalid Tick

Generate controlled:

negative price
NaN
ask < bid
missing timestamp
unknown symbol

for adapter validation tests.

82. Mock Scenario — Clock Skew

Provider timestamp ahead/behind receipt time.

83. Mock Scenario — Spec Change

Change:

tick size
spread/session
volume constraints

during controlled test.

84. Mock Scenario — Hot Symbol

High-frequency ticks for one symbol.

85. Mock Scenario — Multi-Symbol Burst

Many subscribed symbols update simultaneously.

86. Mock Scenario — Weekend / Closed Session

Expose closed-session state without inventing fixed production calendar.

87. Mock Scenario — Recovery Gap

Disconnect at price A.

Reconnect at price C.

Engine must process recovered quote safely.

88. Mock Time Control

Tests should use injected clock.

Avoid real wall-clock sleeps for:

staleness
reconnect
session transition

where possible.

89. Mock Script Format

Recommended fixture concept:

{
  "symbol": "EURUSD",
  "ticks": [
    {
      "bid": "1.10000",
      "ask": "1.10010",
      "atMs": 0
    },
    {
      "bid": "1.10100",
      "ask": "1.10110",
      "atMs": 100
    }
  ]
}

Exact test format is implementation-defined.

90. Selected BiQuote Live Architecture

Selected initial live path:

BiQuote
→ SignalR
→ BiQuoteMarketDataProvider
→ NormalizedTick
→ Engine

The adapter uses `https://biquote.io/hubs/tick`, registers `ReceiveTick` once, and uses the documented
`Subscribe`, `Unsubscribe`, `GetLatestTick` and `GetSubscriptions` hub methods. Provider-native
payloads are runtime-validated before mapping; only symbol, bid, ask and ISO `timestamp` are required.
`receivedTimestamp` is generated by PropFirm at ingestion.

Engine sends canonical subscriptions only. The BiQuote adapter maps NAS100/GER40/FRA40 to
USTEC/DE30/FR40 for SignalR calls, maps `GetSubscriptions` results back to canonical provider status,
and maps `ReceiveTick` aliases to canonical NormalizedTick symbols using an explicit two-way map.

BiQuote does not document a guaranteed provider sequence, so no provider sequence is fabricated.
The QuoteStore assigns a normalized sequence scoped to provider + feed instance + canonical symbol
after acceptance. Same timestamp and same bid/ask is a duplicate; same timestamp with changed bid/ask
is accepted in receipt order; a clearly older provider timestamp cannot replace a newer quote.

91. Optional MT5 Isolation

If an optional future Mt5DwxMarketDataProvider is implemented, MT5 runs separately from:

API
frontend
normal Linux application containers

according to Deployment/Architecture.

92. Optional MT5 Host

Optional future:

dedicated trading VM/VPS

with MT5/Wine/Windows environment as required.

93. Bridge Boundary

Bridge protocol must carry enough data for:

quotes
symbol specs
connection health
provider/execution state where supported

Exact protocol is:

TBD

94. Bridge Authentication

Future bridge communication requires:

mutual/service authentication
TLS/private network
replay/request controls where relevant

Do not expose bridge openly to internet.

95. Bridge Message Version

Use explicit protocol/schema version.

Do not rely on undocumented payload shape.

96. Bridge Reconnect

On bridge reconnect:

connection restored
≠
market data READY

Need reconciliation first.

97. CommercialFeedProvider

Future commercial feed may supply richer:

quotes
specs
historical candles
session calendars

but remains behind same normalized boundary.

98. Feed/Execution Source Consistency

If execution provider and market-data provider differ in future, define explicit policy for:

pricing authority
execution quote
risk quote
dispute evidence
failover

Do not mix sources silently.

99. Single Active Quote Authority

For an Engine-owned account/symbol at a point in time, there should be one clear authoritative quote source.

100. Multi-Provider Failover

Future failover requires an ADR/business/engineering policy covering:

source priority
health threshold
switch trigger
switch-back policy
price discontinuity
sequence reset
open-position handling
pending-trigger handling
risk consequences
evidence

101. No Automatic Cross-Provider Fill

Do not fill from Provider B merely because Provider A is stale unless failover is formally activated.

102. Staleness

Track last accepted valid tick by:

provider
symbol

103. Stale Threshold

The initial operational default is 30 seconds for each asset class and is typed independently through
`MARKET_DATA_STALE_FOREX_MS`, `MARKET_DATA_STALE_METAL_MS` and `MARKET_DATA_STALE_INDEX_MS`. Exact
production tuning is operational configuration, not a permanent business-rule constant. Quote
acceptance, latest-quote freshness, per-symbol health, readiness and freshness scheduling all resolve
the same threshold from the canonical symbol's FOREX, METAL or INDEX class. Quote acceptance also uses
a configurable five-second default provider-future tolerance through
`MARKET_DATA_FUTURE_TOLERANCE_MS`.

104. Staleness Is Symbol-Aware

A provider can be connected while a particular symbol is stale.

Track:

provider connection health
+
per-symbol quote freshness

105. Staleness Inputs

Possible inputs:

time since last valid tick
market session state
provider heartbeat
provider connection state
symbol activity expectation

106. Closed Market vs Stale Feed

A symbol with no ticks because market is legitimately closed is not necessarily a feed outage.

Need session context.

107. Stale State Consequence

For price-dependent new actions:

reject

or hold according to Trading Engine policy.

Current locked rule:

no new market-dependent execution on stale feed

108. Existing Positions During Stale Feed

Preserve open positions.

Do not fake liquidate from last price.

109. Risk During Stale Feed

Do not create new price-dependent breach from invented/stale price.

110. Pending Orders During Stale Feed

Do not trigger from stale price.

111. SL/TP During Stale Feed

Do not execute SL/TP from stale/invented quote.

112. Feed Recovery

On fresh recovery quote:

validate
accept
re-mark
evaluate crossings
evaluate risk
reconcile

113. Recovery Gap

A recovered quote can legitimately jump through:

pending trigger
SL
TP
risk floor
scaling Equity target

Engine handles crossing semantics.

114. Feed Health States

Recommended:

CONNECTING
HEALTHY
DEGRADED
STALE
DISCONNECTED

Preserved from baseline.

115. CONNECTING

Transport/session is establishing.

No assumption of fresh quote availability.

116. HEALTHY

Provider connection and required symbol data meet configured freshness/quality checks.

117. DEGRADED

Feed is usable only under explicitly defined degraded criteria.

Possible reasons:

elevated latency
out-of-order spike
partial symbol outage
spec refresh failure
heartbeat issue

118. STALE

Connection may exist, but quote freshness fails required threshold for relevant symbol/provider.

119. DISCONNECTED

Provider transport/session is unavailable.

120. READY vs HEALTHY

Provider may be HEALTHY at transport layer while Engine is not yet READY after reconnect.

Recommended distinction:

provider health
+
Engine market-data readiness

121. Engine Market-Data Readiness

Conceptual:

NOT_READY
RECONCILING
READY

122. Startup Readiness

Engine should not accept market-dependent trading until required:

provider connected
symbol policies loaded
symbol specs loaded
subscriptions established
current quotes valid/fresh

123. Reconnect Readiness

On reconnect:

refresh specs where needed
validate current quotes
rebuild subscriptions
compare provider execution state if connected
reconcile Engine
→ READY

Preserved from baseline.

124. Partial Readiness

A future implementation may support per-symbol readiness.

If so:

EURUSD READY
XAUUSD STALE

must not be collapsed into misleading global HEALTHY status.

125. Feed Health UI

Trader may see simplified:

Live
Delayed/Degraded
Unavailable

Admin sees detailed provider/symbol diagnostics.

126. Support Feed Status

Support may see permission-safe:

provider health summary
symbol freshness
known incident
reconnect time

without provider credentials.

127. Admin Feed Health

Admin should see:

Provider
Connection State
Ready State
Subscribed Symbols
Fresh Symbols
Stale Symbols
Last Tick
Latency
Out-of-Order Rate
Dropped Invalid Ticks
Reconnect Count
Last Error

128. Feed Health Alerts

Alert on:

provider disconnected
critical symbol stale
large stale-symbol count
reconnect loop
invalid-tick spike
out-of-order spike
spec refresh failure
browser fanout lag

129. Market Hours

Sessions should come from provider/symbol spec where possible.

Do not invent fixed calendars in domain.

Preserved from baseline.

130. Session Model

Recommended normalized session:

symbol
sessionType
openAt
closeAt
timezone/source
providerId
effectiveDate

Exact format depends on provider.

131. Session Types

Possible:

QUOTE
TRADE

if provider distinguishes them.

Do not assume same hours.

132. Session Authority

If provider defines trading availability:

provider session/spec wins

over frontend calendar assumptions.

133. Holidays

Market holiday normalization is:

TBD

unless provider supplies authoritative session state.

134. DST

Session conversion must respect provider/broker timezone/DST semantics.

Do not encode permanent UTC offsets.

135. Market Open Check

Trading Engine should use normalized cached session/trade-mode state.

No per-order external provider request if avoidable.

136. Session Transition

At open/close boundaries:

refresh effective tradability
notify subscribers if needed

137. Session Data Missing

If provider supplies no session info:

do not invent global calendar

Use selected provider integration policy/TBD.

138. Economic Calendar Boundary

Economic Calendar is a separate provider/context.

Preserved baseline rule.

139. EconomicCalendarProvider

Challenge News rules consume:

EconomicCalendarProvider

not MarketDataProvider directly.

140. Combined Vendor

If one vendor provides both quote and news services:

two normalized interfaces

may sit over one SDK.

Do not merge domain responsibilities.

141. Browser Distribution

Engine processes all necessary valid authoritative ticks.

Browser receives throttled/coalesced subscribed-symbol stream.

142. No Global Broadcast

Never broadcast all symbols to all users.

143. Browser Subscription

Client subscribes only to:

watchlist symbols
active chart symbol
open-position symbols
pending-order symbols
other authorized UI needs

according to realtime policy.

144. Browser Quote Frequency

Recommended target from platform performance baseline:

~4–10 updates/sec
per actively subscribed symbol

This is UI delivery, not Engine tick dropping.

145. Engine vs Browser Rate

Example:

Provider → 40 ticks/sec
Engine → processes required 40
Browser → may receive 8 coalesced updates/sec

146. Coalescing

Browser fanout may keep latest quote in a short window.

Do not coalesce Engine execution/risk processing.

147. Browser Quote Payload

Recommended:

symbol
bid
ask
timestamp
sequence
feedState

No provider secrets/internal raw payload.

148. Browser Sequence

Sequence supports detecting:

missed/reordered browser updates

149. Browser Reconnect

After Socket reconnect:

request/load authoritative quote snapshot
→ resume incremental updates

150. Snapshot + Events

Canonical realtime principle:

snapshot
+
ordered incremental events

not infinite reliance on socket history.

151. Stale Browser Quote

Frontend should display feed-state/staleness indicator.

It must not submit frontend quote as fill price.

152. Chart Quote

Chart display may use coalesced data.

Trading Engine remains authoritative for fills and risk.

153. Watchlist

Watchlist may display:

Bid
Ask
Spread
Change if historical reference exists
Feed status

154. Spread Display

Display current:

Ask - Bid

or effective spread if product intentionally shows marked-up execution quote.

Label consistently.

155. Price Precision

Format according to symbol spec.

Do not use one universal decimal count.

156. Browser Backpressure

If client cannot keep up:

drop/coalesce old UI quote updates
keep latest

Do not build unbounded per-client queue.

157. Socket Subscription Limits

Apply per-session/user limits to prevent abuse.

Exact count is security/performance configuration.

158. Subscription Authorization

A logged-in Trader may subscribe only to platform-visible enabled symbols.

No private Admin/provider channel.

159. Subscription Registry

Realtime gateway tracks:

socket
user
symbols
last sequence sent

ephemerally.

160. Redis Socket Adapter

Redis may coordinate Socket.IO fanout/presence.

Redis is not quote financial truth.

161. Engine Subscription Demand

Provider subscription set may be driven by:

enabled symbols
symbols with open positions
symbols with pending orders
active browser demand
risk requirements

Exact optimization depends on provider cost/model.

162. Always-Needed Symbols

Symbols with:

open positions
pending orders

must remain actively market-monitored regardless of browser viewers.

163. Browser Demand Must Not Control Risk Feed

Closing the browser cannot unsubscribe a symbol that Engine needs for open exposure.

164. Subscription Reference Count

Recommended internal counts by reason:

ENGINE_POSITION
ENGINE_PENDING
BROWSER
ADMIN
SUPPORT

Provider unsubscribe only when no required reason remains.

165. Subscription Debounce

Rapid browser tab changes may be debounced.

Do not delay Engine-required subscriptions.

166. Provider Subscription Failure

If subscribing required symbol fails:

symbol not READY
reject market-dependent actions
alert/retry

167. Unknown Symbol Tick

Provider tick for unmapped symbol:

do not route into Engine
record metric/log

168. Disabled Symbol Tick

May be ignored for Engine trading if no exposure, but still useful for provider health/admin.

Optimization is implementation-specific.

169. Current Quote Store

Engine keeps latest accepted quote in memory:

Map<Symbol, QuoteState>

170. Quote State

Conceptual:

symbol
bid
ask
providerTimestamp
receivedTimestamp
providerSequence
normalizedSequence
providerId
health

171. No PostgreSQL Per Tick

Do not persist every tick synchronously to PostgreSQL.

172. Tick Persistence

Full tick-history persistence is not required by current baseline.

If added:

separate time-series/storage strategy
async
bounded retention

must be designed.

173. Execution Evidence vs Full Tick History

The system needs enough market evidence to resolve trades/risk disputes.

This does not necessarily mean keeping every raw tick forever.

174. Evidence Capture

At minimum, execution/risk events should reference relevant:

bid
ask
provider timestamp
received timestamp
provider
sequence where available
symbol spec/config version

175. Historical Candles

Source remains:

TBD

as in baseline.

176. Historical Candle Interface

Possible future:

HistoricalMarketDataProvider

or optional capability of MarketDataProvider.

Do not force one choice yet.

177. Candle Timeframes

Do not hardcode a huge timeframe matrix until UX/analytics requirements are finalized.

TradingView chart integration may request commonly supported intervals.

178. Candle Construction

If candles are built internally from ticks, define:

time bucket
timezone
open
high
low
close
volume semantics
gap handling
late tick behavior

before implementation.

179. Provider Candles vs Internal Candles

If provider supplies bars, do not assume they exactly match internally reconstructed ticks.

Choose one chart authority explicitly.

180. Candle Backfill

Historical backfill should not block live tick processing.

181. Candle Cache

Redis/memory may cache hot chart ranges.

Durable historical provider/storage remains authority.

182. Historical Data Failure

Chart may show:

Historical data unavailable

while live trading remains healthy if live quote feed is unaffected.

183. Historical Data Must Not Drive Live Fill

A candle close is not an authoritative execution quote.

184. Price Crossing Detail

Consider previous and current executable side.

Example Buy Stop:

previous ask < trigger
current ask >= trigger

Conceptual only; exact Engine semantics remain in Trading Engine doc.

185. Long Mark

Default:

Long position mark/close = Bid

186. Short Mark

Default:

Short position mark/close = Ask

187. Buy Open

Default executable side:

Ask

before configured execution effects.

188. Sell Open

Default executable side:

Bid

189. Provider-Specific Alternative

Any deviation must be explicitly documented in provider/execution spec.

Never hide it in adapter.

190. Midpoint

Midpoint may be used for:

charting
analytics
display

if labeled.

Not authoritative for risk/close unless business/execution rules explicitly change.

191. Quote Freshness Calculation

Conceptual:

age
=
now(receipt clock)
-
lastAcceptedTick.receivedTimestamp

Provider timestamp may be used as secondary diagnostic.

192. Provider Clock Skew

Track:

receivedTimestamp - providerTimestamp

carefully.

A large value may indicate:

latency
clock mismatch
provider batching

not automatically bad price.

193. Latency Metric

Recommended:

market_data_tick_receive_latency_seconds

when provider timestamp semantics are reliable.

194. Internal Processing Latency

Track:

received
→ normalized
→ Engine accepted
→ browser emitted

as separate metrics where useful.

195. Feed Metrics

Recommended:

market_data_ticks_received_total
market_data_ticks_accepted_total
market_data_ticks_rejected_total
market_data_ticks_out_of_order_total
market_data_duplicate_ticks_total
market_data_unknown_symbol_total
market_data_symbol_stale
market_data_provider_connections
market_data_provider_reconnects_total
market_data_provider_latency_seconds
market_data_normalization_latency_seconds
market_data_browser_fanout_latency_seconds
market_data_active_subscriptions
market_data_symbol_spec_refresh_failures_total

196. Metric Labels

Safe low-cardinality:

provider
symbol where symbol count bounded
feed state
rejection reason
category

Avoid:

userId
accountId
orderId

for tick metrics.

197. High-Cardinality Symbol Concern

If provider symbol universe is huge, limit metrics labels to enabled/active symbols or aggregate category/provider metrics.

198. Tick Rejection Reasons

Recommended:

INVALID_NUMERIC
NON_POSITIVE
INVERTED_SPREAD
INVALID_TIMESTAMP
UNKNOWN_SYMBOL
OUT_OF_ORDER
DUPLICATE
SPEC_MISSING

199. Structured Logging

Do not log every healthy tick at INFO.

Use:

metrics
sampling
debug tracing

for high-volume path.

200. Important Feed Logs

Log state transitions:

CONNECTING → HEALTHY
HEALTHY → DEGRADED
HEALTHY → STALE
* → DISCONNECTED
reconnect attempt
READY achieved
spec changed
invalid-tick spike

201. Correlation

Provider connection/reconciliation operations should have correlation/operation IDs.

202. Secret Redaction

Never log:

provider password
API key
MT5 password
bridge token
private network secret

203. Admin Market Data Page

Recommended Admin view:

Feed Overview
Providers
Symbols
Subscriptions
Stale/Degraded
Specs
Sessions
Incidents
Reconciliation
Metrics

204. Provider Card

Show:

Provider
State
READY?
Connected Since
Last Tick
Latency
Active Symbols
Stale Symbols
Reconnects
Last Error

205. Symbol Table

Columns:

Symbol
Category
Enabled
Provider Symbol
Bid
Ask
Spread
Last Tick
Freshness
Session
Trade Mode
Digits
Tick Size
Contract Size
Spec Version

206. Symbol Filters

Useful:

Category
Enabled
Disabled
Healthy
Stale
Market Open
Market Closed
Spec Missing
Provider

207. Symbol Detail

Show:

current quote
quote timestamps
freshness
provider sequence
normalized sequence
spec
sessions
policy
open-position count
pending-order count
recent feed incidents

208. Admin Cannot Type a Fake Price

No normal Admin feature:

set EURUSD bid/ask

for production real market feed.

209. Mock-Only Manual Tick

Local/test Admin/dev tooling may push synthetic ticks only when:

provider = Mock
environment != production
clearly labeled

210. Production Mock Safety

Production should reject accidental activation of MockMarketDataProvider unless an explicit test/simulation environment is isolated.

211. Environment Configuration

Each environment explicitly chooses provider implementation.

Example:

local      MockMarketDataProvider
test       MockMarketDataProvider
staging    explicit Mock or BiQuote selection
production explicit BiQuote selection

212. Provider Credentials

Stored in secret manager/environment secret system.

Not Admin-readable plaintext.

213. Market Data Security

Threats include:

provider credential theft
bridge spoofing
tick injection
replay
symbol mapping tampering
Admin policy tampering
stale-data execution
cross-environment feed use

214. Tick Origin Authentication

Provider adapter must authenticate upstream according to provider protocol.

215. Bridge Tick Injection

Future bridge messages require authenticated channel.

Do not accept arbitrary public WebSocket tick publisher.

216. Replay Protection

If protocol offers sequence/nonces, use them.

Engine idempotency/order checks remain defensive.

217. Symbol Config Security

Changes to tradable symbol policy are privileged Admin operations.

Audit:

before
after
actor
reason
timestamp

where required.

218. Critical Market Config

Potential sensitive changes:

disable major symbol
change provider mapping
change leverage-related spec override
change execution spread config

may require stronger confirmation according to Admin/RBAC.

219. Provider Spec Overrides

Market Data should prefer provider specs.

If Admin override exists for:

commission
swap
spread
symbol policy

store separately from raw provider spec.

Never mutate provider fact itself.

220. Raw Spec vs Effective Spec

Recommended:

ProviderSymbolSpec
PlatformSymbolPolicy
EffectiveTradingSpec

221. Effective Spec Construction

Conceptually:

provider facts
+
platform allowed overrides
+
versioned policy
=
effective spec

222. Override Audit

Every override has:

field
old value
new value
reason
actor
effectiveAt
version

223. No Silent Default for Missing Critical Spec

If required critical field is missing:

symbol not READY

rather than inventing a value.

224. Missing Non-Critical Spec

Can still publish quotes if safe, but features requiring missing field are disabled.

225. Symbol Readiness

Recommended:

QUOTE_READY
TRADE_READY

distinction.

A symbol may have live quotes but lack sufficient trade spec.

226. Quote Ready

Requires:

valid fresh bid/ask
mapped symbol
healthy enough provider

227. Trade Ready

Additionally requires all Engine-critical:

symbol spec
session/trade mode
margin inputs
platform enabled policy

228. Browser Can Show Non-Trade-Ready Quote

Possibly yes, if product allows.

UI must label trading unavailable.

229. Reconciliation — Startup

On startup:

connect provider
load provider capability
load platform symbol mapping/policy
fetch specs
subscribe required symbols
obtain current quote
validate
hydrate quote state
mark symbol/provider readiness

230. Reconciliation — Reconnect

Existing baseline sequence preserved:

refresh symbol specs as needed
validate current quotes
rebuild subscriptions
compare provider state if execution-connected
only then READY

231. Provider Sequence Reset

After reconnect, provider sequence may reset.

Adapter must scope sequence by:

feedInstanceId

or equivalent.

Do not compare new connection seq 1 against old connection seq 1,000,000 blindly.

232. Quote Snapshot After Reconnect

Provider may deliver a snapshot.

Mark:

isSnapshot = true

if useful.

Use it as current quote only after validation/reconciliation.

233. Pending Trigger Recovery

After reconnect quote jump:

Engine determines trigger consequences

not Market Data adapter.

234. Open Position Recovery

Market Data supplies fresh quote.

Engine recalculates mark/Equity/risk.

235. Execution-Connected Provider

If provider also has execution state, reconnect may compare:

provider positions/orders
platform durable state

through Trading reconciliation.

Market Data module does not own position reconciliation.

236. Multi-Connection Provider

If one provider uses multiple channels:

quote
spec
heartbeat
execution

health should preserve channel-specific state.

237. Feed Health Aggregation

Global provider health may be derived from multiple components.

Avoid:

one heartbeat alive
→ everything healthy

238. Partial Symbol Outage

If one symbol stale:

do not necessarily mark all symbols stale

239. Total Feed Outage

If provider transport down:

all dependent symbols unavailable

unless formally failed over.

240. Feed Recovery Notification

Trader UI may receive:

feed restored

through state change.

Do not spam per tick.

241. Feed Incident

Significant outage may create incident record according to Incident Runbooks.

242. Support Trade Disputes

Relevant market evidence should include:

quote around execution
feed state
provider timestamp
receipt timestamp
spread
slippage configuration
known incident

243. Historical Tick Evidence Query

A full tick-history UI is not required.

Support/Admin can use targeted execution evidence.

244. Trade Replay

A deterministic replay tool is recommended for debugging:

input normalized ticks
input commands
input config snapshot
→ reproduce Engine result

245. Replay Market Data Source

Use recorded normalized events or deterministic mock fixtures.

Never query current live price to reproduce a historical dispute.

246. Tick Recorder — Optional

A bounded test/incident recorder may capture:

selected symbols
time window
normalized ticks

for debugging.

Not a launch business requirement.

247. Data Retention

Exact raw market-data retention is:

TBD

Do not store all ticks forever by assumption.

248. Execution Evidence Retention

Execution evidence retention follows Trading/financial dispute policy and may differ from raw tick retention.

249. Market Data Database

PostgreSQL may store:

symbol metadata
symbol policy
spec versions
provider configs/refs
feed incidents
reconciliation history

but not every tick synchronously.

250. Redis

Redis may hold:

hot quote cache for non-Engine consumers
realtime fanout state
subscription presence

Redis is not Engine's sole quote truth.

251. Engine Memory

Engine's hot quote map is the execution/risk runtime authority during normal operation.

252. API Quote Read

API may read current quote from:

Engine service
realtime cache
normalized quote service

according to architecture.

It must label freshness.

253. No Direct Frontend Provider Connection

Frontend must not connect directly to BiQuote or another market-data provider. All authoritative
quotes enter through the server-side adapter and Engine.

254. Public Market Data

If landing page later shows public quotes, use a separate rate-limited read path and verify provider licensing permits redistribution.

255. Licensing Boundary

Commercial market-data redistribution may have provider contractual restrictions.

This spec does not assume rights to publicly redistribute all quotes.

Legal/provider agreement review required.

256. Market Data Cost

Provider cost/licensing is not currently locked.

Architecture should avoid wasteful all-symbol subscriptions.

257. Subscription Optimization

Potential strategies:

always subscribe enabled core universe
subscribe only actively required
hybrid

Provider capability/cost determines final choice.

258. Prewarm

Before expected market open/high traffic, system may prewarm required subscriptions.

Not required at launch.

259. Shutdown

Graceful shutdown:

mark not ready
stop accepting new market-dependent commands
drain Engine command path
unsubscribe/disconnect provider
persist required operational state

260. Crash

After crash:

startup reconciliation

is mandatory before READY.

261. Backpressure — Provider Ingress

If tick ingress exceeds processing capacity:

do not allow unbounded memory growth

262. Backpressure Strategy

Possible:

bounded queues
coalescing only for non-critical consumers
dedicated Engine ingestion path
load shedding for browser/analytics

263. Never Coalesce Before Engine If It Changes Triggers

Do not drop intermediate authoritative ticks before Engine where doing so could change:

SL/TP
pending triggers
risk
execution

unless Engine semantics explicitly approve safe coalescing.

264. Browser Is First Load-Shedding Target

During overload:

reduce UI update frequency

before compromising Engine correctness.

265. Analytics Is Lower Priority

Non-critical analytics/candle enrichment may lag.

Trading/risk live path gets priority.

266. Provider Thread Isolation

Slow browser fanout must not block provider ingestion.

267. Queue Depth Metrics

Track:

provider ingress queue
Engine dispatch queue
browser fanout queue
historical backfill queue

where queues exist.

268. Latency SLO

Exact live market-data latency SLO is not currently locked.

Measure first.

Do not publish marketing promises without verified production data.

269. Load Target

Must support overall platform baseline:

~1,000 concurrent/logged-in users
10,000–25,000 open trades

with realistic symbol concentration.

270. Hot Symbol Test

Many accounts exposed to:

EURUSD / XAUUSD / major index

and one high-frequency tick stream.

271. Many Symbols Test

Many enabled symbols with lower activity.

272. Browser Fanout Test

Test:

1,000 users
multiple subscriptions
4–10 UI updates/sec
Socket reconnect storm

273. Market Open Burst

Test session-open burst and spread widening.

274. Reconnect Storm

Test provider reconnect while many open positions exist.

275. Symbol Spec Refresh Burst

Do not block tick processing globally while refreshing all specs.

276. Testing — Tick Validation

Must include:

valid bid/ask
zero bid
negative ask
NaN
ask < bid
missing timestamp
unknown symbol
invalid provider sequence

277. Testing — Tick Ordering

ordered sequence
duplicate sequence
late sequence
sequence reset after reconnect
same timestamp
timestamp-only provider
clock skew

278. Testing — Gaps

gap up
gap down
SL crossing
TP crossing
pending trigger
risk floor crossing
scaling target crossing

279. Testing — Staleness

fresh
exact configured stale boundary
past boundary
closed market
partial symbol stale
provider connected but symbol stale

Exact threshold test uses injected configuration.

280. Testing — Feed Health

CONNECTING
HEALTHY
DEGRADED
STALE
DISCONNECTED
recovery

281. Testing — Symbol Specs

load spec
missing critical field
spec update
provider alias
digits/tick size
contract size
volume step
session

282. Testing — Allowlist

provider symbol + enabled
provider symbol + disabled
unknown symbol
Admin policy change
Engine cache update

283. Testing — Mock Provider

Every deterministic scenario must be reproducible.

284. Testing — Reconnect

disconnect
reconnect
sequence reset
refresh spec
quote snapshot
subscriptions rebuilt
READY only after reconciliation

285. Testing — Browser Fanout

only subscribed symbols
unsubscribed symbol not sent
coalescing
sequence
reconnect snapshot
slow client
multi-tab

286. Testing — Security

unauthenticated symbol subscription
cross-surface private feed subscription
provider secret leak
bridge spoof
replay
Admin mapping tampering
production mock-provider guard

287. Testing — Load

high tick rate
hot symbol
many symbols
browser fanout
reconnect storm
Engine open-position load

288. Testing — Failure Injection

Simulate:

provider timeout
provider disconnect
partial symbol outage
invalid tick burst
spec endpoint failure
Redis unavailable
Socket unavailable
API unavailable

Engine feed safety should remain correct.

289. Redis Failure

If Redis fails:

browser fanout/presence may degrade

but Engine direct provider ingestion must remain independent where architecture allows.

290. Socket Failure

No effect on Engine market authority.

291. API Failure

Provider/Engine live processing should not depend on Trader HTTP requests.

292. PostgreSQL Failure

Existing Engine hot state may continue only according to Engine/system safety policy.

Market Data itself must not start querying DB per tick.

293. Provider Auth Failure

State:

DISCONNECTED / DEGRADED

depending adapter.

Alert.

Do not retry with excessive rate.

294. Retry Strategy

Provider reconnect should use:

bounded exponential backoff
jitter

subject to provider rules.

295. Circuit Breaker

Optional around repeated connection/spec REST failures.

Do not hide connection state.

296. Health Endpoints

Application health should distinguish:

process alive
provider connected
market data ready

297. /live

Process liveness only.

Should not fail merely because provider is temporarily down unless deployment policy says otherwise.

298. /ready

Market-data dependent service readiness may fail while provider/reconciliation is unavailable.

299. Admin Manual Reconnect

SUPER_ADMIN may have controlled:

Reconnect Provider
Refresh Specs
Rebuild Subscriptions

operations.

300. Manual Reconnect Security

Require:

authorization
confirmation
reason where sensitive
audit

according to Admin/RBAC.

301. No Admin Fake HEALTHY

No button:

Mark Feed Healthy

without actual readiness checks.

302. No Admin Fake Price

No production price override.

303. Symbol Emergency Disable

Admin/system may disable symbol trading.

This is policy state, not deletion of market data.

304. Emergency Provider Switch

Not launch-default.

Requires explicit future failover design/ADR.

305. Market Data Events

Potential internal events:

market.tick.accepted
market.feed.state_changed
market.symbol.stale
market.symbol.recovered
market.spec.updated
market.session.changed
market.provider.connected
market.provider.disconnected

Exact names follow Realtime Events.

306. Do Not Put Every Tick on Durable Outbox

High-frequency ticks should not use PostgreSQL transactional outbox per tick.

Outbox is for material durable business events, not raw tick transport.

307. Feed State Event Durability

Important provider outage/incident transitions may be persisted/audited operationally.

308. Notification Boundary

Trader notifications should not fire for each stale symbol tick.

Use:

feed state / incident communication

where meaningful.

309. Trading Command Check

Before accepting market-dependent command, Engine validates current quote readiness/freshness.

310. Pending Order Check

Pending trigger evaluation requires fresh accepted quote.

311. Risk Check

Price-driven Equity/risk update requires fresh accepted quote.

312. Scaling Check

Scaling target derived from Equity therefore also depends on fresh quote.

313. Feed Recovery Ordering

Recommended conceptual order on first accepted recovery tick:

accept quote
→ update marks
→ evaluate price triggers/risk according to Engine ordering
→ reconcile exposed state
→ mark ready when conditions satisfied

Exact intra-Engine precedence belongs in Trading/Risk docs.

314. No Market Data Business Compensation

Market Data module never decides:

refund
free reset
trade compensation
challenge correction

It only supplies evidence.

315. Incident Evidence

For feed-related incident preserve:

provider
state transitions
affected symbols
start/end
last good tick
first recovered tick
latency/rejection metrics
bridge logs references

316. Support Compensation Boundary

Support may identify feed incident.

SUPER_ADMIN decides authorized correction/compensation through explicit business workflows.

317. Market Data Privacy

Market prices are generally non-PII.

Subscription telemetry may still reveal user behavior.

Minimize retention of:

which user viewed which symbol

unless operationally needed.

318. Provider Licensing Privacy

Do not expose provider account/licensing credentials or internal endpoints to Trader.

319. Data Contracts

Canonical market-data types belong in shared contracts/package.

Avoid duplicate interfaces across:

API
Engine
Web
Admin
Support

320. NormalizedTick Contract

Conceptual TypeScript:

type NormalizedTick = {
  symbol: SymbolCode;
  bid: DecimalString;
  ask: DecimalString;
  providerTimestamp: IsoTimestamp | null;
  receivedTimestamp: IsoTimestamp;
  providerSequence?: string;
  providerId: string;
};

Exact code belongs in implementation.

321. SymbolSpec Contract

Conceptual:

type NormalizedSymbolSpec = {
  symbol: SymbolCode;
  category: "FOREX" | "METAL" | "INDEX";
  digits: number;
  tickSize: DecimalString;
  tickValue?: DecimalString;
  contractSize?: DecimalString;
  sessions?: MarketSession[];
  updatedAt: IsoTimestamp;
};

Additional fields are provider capability dependent.

322. Decimal String

Avoid JSON number for high-precision prices where precision could be lost.

323. Sequence Serialization

Provider sequence may exceed JS safe integer.

Represent as:

string

when necessary.

324. Unknown Provider Field

Do not pass arbitrary provider payload through to browser.

Normalize or keep inside adapter diagnostics.

325. Schema Versioning

Provider-to-platform messages should have explicit schema compatibility if sent across process/network boundary.

326. MT5 Bridge Schema

Future message schema should be:

versioned
validated
backward-compatible where feasible

327. Serialization Validation

Use Zod or equivalent at process boundaries.

328. Invalid Bridge Payload

Reject/quarantine.

Do not crash Engine.

329. Historical Bar Contract

Deferred until source selected.

Do not prematurely lock.

330. Market Data Repository

Durable configuration repository may manage:

provider metadata
symbol mappings
symbol policies
spec snapshots
session snapshots
incident records

331. Quote Repository

Do not model every live quote as PostgreSQL repository write.

Hot path stays in memory/stream.

332. Config Startup

Engine receives validated configuration snapshot before accepting ticks as trade-ready.

333. Config Hot Reload

If symbol policy/spec overrides support live changes:

version
effective time
atomic swap

required.

334. Atomic Config Swap

Engine should not observe half-updated symbol config.

335. Config Rollback

Admin may revert legitimate policy/config version.

Preserve history.

336. Market Data Admin Audit

Audit config changes, not every tick.

337. Provider API Limits

Adapters must honor provider:

subscription limits
request rate limits
connection limits
historical request limits

338. Symbol Subscription Batching

Provider adapter may batch subscribe/unsubscribe if API supports.

339. REST Spec Refresh Rate

Do not hammer provider spec endpoint per order/tick.

Cache and refresh according to provider policy.

340. Provider Rate Limit Error

Enter degraded operational state if necessary and retry safely.

341. Clock Dependency

Use injected Clock for:

staleness
reconnect timing
metrics windows
test determinism

342. Broker Clock vs Feed Timestamp

Broker business-day clock and market-feed timestamps are separate concepts.

Do not derive Daily Risk broker midnight purely from quote timestamps.

343. Market Calendar vs Broker Day

Market sessions determine tradability.

Broker day determines challenge daily-loss reset.

Do not merge them.

344. Symbol Timezone

If provider sessions include timezone:

preserve provider semantics

Convert for display carefully.

345. DST Test

Test session behavior around DST if provider session model requires.

346. Weekend Test

Forex weekend closure must be provider/session driven in production, not a hardcoded domain assumption.

347. Index Session Test

Indices may have provider-specific sessions.

Do not share one universal index calendar.

348. Maintenance Break

Some instruments/providers have daily maintenance breaks.

Use provider session/trade mode.

349. Closed-Market Order Handling

Whether pending orders can be created while market closed belongs to Trading Engine/product rules.

Market Data only exposes market/session state.

350. Historical Change Percentage

Watchlist daily % change requires a reference price/candle source.

Until historical source is defined, do not fabricate it.

351. VWAP / Volume

No canonical real-volume source is defined.

Do not present volume analytics as real exchange volume unless provider supports it and semantics are documented.

352. Tick Volume

If provider supplies tick volume, label it correctly.

Do not call it real traded volume automatically.

353. Index Constituent Data

Not required.

354. Level 2 / Order Book

Not required at launch.

355. News Sentiment

Not Market Data responsibility.

356. Crypto Quotes

Not required for trading.

Crypto pricing needed for payment conversions, if any, belongs to PaymentProvider/pricing service, not trading MarketDataProvider unless explicitly designed.

357. Conversion Rates for Margin/P&L

If cross-currency conversion is required, define which market-data symbols/rates are authoritative.

Exact conversion graph remains part of Trading/Provider integration.

Do not invent fallback conversion.

358. Missing Conversion Rate

If required margin/P&L conversion cannot be performed safely:

reject/hold affected operation

according to Engine policy rather than fabricate 1:1.

359. Synthetic Symbols

Do not create synthetic trading symbols at launch unless provider/product defines them.

360. Symbol Rename

Provider symbol rename requires explicit mapping migration.

Historical executions retain original canonical/provider references.

361. Delisted Symbol

Disable new trading.

Existing exposure requires explicit operational handling.

362. Spec Deletion

Do not delete old spec versions.

Historical executions may depend on them.

363. Testing — Browser Precision

Ensure prices round/display per symbol spec without changing underlying decimal value.

364. Testing — Sequence Overflow

Test large provider sequence beyond JS safe integer if relevant.

365. Testing — Slow Consumer

Slow browser should not slow Engine.

366. Testing — Partial Outage

One symbol stale while another remains healthy.

367. Testing — Closed Session

No ticks during legitimate closed session must not trigger false provider incident.

368. Testing — Spec Drift

Provider changes contract/tick size; system detects and updates safely.

369. Testing — Unknown Provider Field

Adapter tolerates additive fields without exposing them unsafely.

370. Testing — Version Mismatch

Future bridge rejects incompatible schema gracefully.

371. Acceptance Criteria — Provider Boundary

Complete when:

Engine has no provider SDK imports;

all provider quote payloads normalize first;

Mock provider implements same normalized contract;

future MT5/commercial providers can plug into the same boundary.

372. Acceptance Criteria — Tick Validation

Complete when:

invalid numeric ticks are rejected;

invalid timestamps are rejected/flagged;

inverted spread is not silently repaired;

unknown symbols do not reach Engine;

late ticks cannot silently rewind current quote.

373. Acceptance Criteria — Ordering

Complete when:

provider sequence is preferred when available;

sequence scope is defined;

duplicate/late ticks are handled deterministically;

reconnect sequence reset is safe;

exact late tolerance remains config/TBD until decided.

374. Acceptance Criteria — Symbol Specs

Complete when:

provider spec is normalized;

critical fields are not hardcoded;

Forex/Metals/Indices category exists;

leverage policy is applied separately;

spec updates are versioned;

historical executions retain old evidence.

375. Acceptance Criteria — Tradability

Complete when:

provider universe does not auto-enable symbols;

Admin allow/deny policy is server-side;

Engine uses cached policy;

global disable/provider closed state blocks new trading correctly;

no crypto trading instrument exists.

376. Acceptance Criteria — Mock Provider

Complete when deterministic fixtures cover:

rise/fall;

gaps;

spread widening;

SL/TP crossing;

pending triggers;

stale;

disconnect/reconnect;

out-of-order;

duplicates;

invalid ticks;

spec changes.

377. Acceptance Criteria — Feed Health

Complete when:

CONNECTING, HEALTHY, DEGRADED, STALE, DISCONNECTED exist;

per-symbol freshness is tracked;

connected-but-stale is detectable;

Admin/Trader receive appropriate safe status;

stale feed blocks new market-dependent actions.

378. Acceptance Criteria — Recovery

Complete when reconnect:

refreshes required specs;

validates fresh quotes;

rebuilds required subscriptions;

reconciles execution state when applicable;

does not become READY prematurely;

safely handles recovery gaps.

379. Acceptance Criteria — Browser Distribution

Complete when:

only subscribed symbols are sent;

UI delivery is throttled/coalesced;

Engine still processes authoritative ticks;

reconnect restores snapshot;

slow client cannot create unbounded queue;

no provider secret reaches browser.

380. Acceptance Criteria — Performance

Complete when:

no PostgreSQL write/read occurs per tick;

Engine quote state is in memory;

browser fanout is isolated from Engine ingestion;

hot-symbol load test passes;

reconnect storm/load test passes.

381. Acceptance Criteria — Observability

Complete when:

connection state is visible;

stale symbols measurable;

invalid/late/duplicate ticks measurable;

reconnects measurable;

latency/fanout lag measurable;

important state transitions logged;

high-volume healthy ticks are not INFO-log spam.

382. Acceptance Criteria — Security

Complete when:

provider credentials are secret;

bridge is authenticated;

browser cannot inject authoritative ticks;

normal Admin cannot set fake live prices;

production cannot accidentally run Mock provider;

symbol policy changes are authorized/auditable.

383. Explicit Non-Goals at Launch

Do not introduce without approval:

crypto trading instruments
Level 2 / order book
public raw provider feed
frontend-direct market-provider connection
full tick-history warehouse
AI-generated prices
Admin production price override
automatic multi-provider failover
hidden synthetic spread repair
hardcoded global market calendar
hardcoded contract sizes
hardcoded universal tick value
hardcoded final margin formula

384. Explicit Deferred Items

Preserved from the original baseline:

exact MT5 bridge protocol
slippage details
commission/swap conversion
historical candle source
market holiday normalization

385. Additional Deferred Items

Also not yet locked:

multi-provider failover policy
raw tick retention
quote-latency SLO
public market-data redistribution/licensing
exact session fallback when provider supplies none
historical bar timeframes
volume semantics
cross-currency conversion-rate graph
spec hot-reload policy for every field
closed-market pending-order behavior

386. AI / Codex Rules

AI coding agents must not invent:

provider sequence tolerance
MT5 bridge protocol
symbol suffix mapping
contract size
tick value
market hours
holiday calendar
commission formula
swap conversion
historical candle source
failover price source

387. AI Provider Rule

Never import provider SDK into:

domain
risk policy
Trading Engine core

except through provider/infrastructure adapter boundary.

388. AI Tick Rule

Never "fix" an invalid provider price by silently changing it.

Reject/quarantine and surface evidence.

389. AI Performance Rule

Never solve feed handling by:

write each tick to PostgreSQL
read symbol config from DB every tick
broadcast every symbol to every user

390. AI Safety Rule

When feed is stale:

do not fabricate quote
do not execute from last-known stale quote
do not trigger fresh price-dependent risk from invented data

391. AI Historical Data Rule

Do not generate candle history from random/fake data in production.

Mock data must be clearly isolated to mock/test environments.

392. Final Market Data Principle

The correct live path is:

BiQuote SignalR (or a future selected provider)
→ provider adapter
→ validation
→ normalization
→ ordering/freshness
→ Engine current quote
→ execution/risk

The correct browser path is:

Engine/quote service
→ subscribed-symbol fanout
→ throttled/coalesced updates
→ UI

Never:

Provider
→ browser
→ browser decides fill/risk

Never:

stale last price
→ fake fresh execution

Never:

missing provider spec
→ guessed production constant

PropFirm V2 market data must remain:

authoritative
normalized
decimal-safe
ordered
freshness-aware
provider-agnostic
auditable
recoverable
high-throughput

When a provider-specific value or policy remains undefined:

mark it TBD
resolve provider/product behavior
update the specification
then implement
