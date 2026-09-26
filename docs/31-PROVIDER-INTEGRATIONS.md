31 — Provider Integrations

Project: PropFirm V2
Purpose: Define provider boundaries, normalized contracts, failure handling, idempotency, security, observability, and replacement strategy for every external integration.

1. Core Principle

External providers are infrastructure.

Business/domain logic must never depend directly on:

one payment-provider SDK;

one market-data vendor;

one email vendor;

one storage vendor;

one economic-calendar API;

one BiQuote/SignalR or optional MT5/DWX implementation.

The domain interacts through stable internal provider interfaces.

2. Provider Categories

Launch/future provider interfaces:

MarketDataProvider
PaymentProvider
PayoutProvider
EmailProvider
StorageProvider
SmsProvider
EconomicCalendarProvider

Additional providers require an architecture review only if they introduce a new external capability category.

3. Provider Package Location

Recommended:

packages/providers/
├── market-data/
│   ├── market-data-provider.ts
│   ├── normalized-tick.ts
│   ├── symbol-registry.ts
│   ├── mock/
│   ├── biquote/
│   └── commercial/ [future]
├── payments/
│   ├── payment-provider.ts
│   ├── mock/
│   └── plisio/
├── payouts/
├── email/
├── storage/
├── sms/
└── economic-calendar/

Each provider category contains:

interface / port
normalized types
mock implementation
production adapter(s)
provider-specific validation
mapping
tests

4. Dependency Rule

Allowed:

Application/Infrastructure
→ Provider Interface
→ Provider Adapter
→ External SDK/API

Not allowed:

Domain
→ External SDK

Raw provider SDK types must not leak into domain entities, API DTOs, or frontend contracts.

5. Normalization Rule

Every adapter must normalize external data.

Example:

Raw Provider Response
→ Provider Adapter
→ Internal Normalized Contract
→ Application/Domain

This prevents provider-specific statuses and field names from spreading across the project.

6. Provider Result Model

Recommended shared result shape:

type ProviderResult<T> =
  | {
      ok: true;
      data: T;
      providerReference?: string;
    }
  | {
      ok: false;
      error: ProviderError;
    };

Provider errors should be normalized.

7. Provider Error Categories

Minimum:

AUTHENTICATION_FAILED
AUTHORIZATION_FAILED
INVALID_REQUEST
RATE_LIMITED
TIMEOUT
UNAVAILABLE
INVALID_RESPONSE
NOT_FOUND
CONFLICT
REJECTED
UNKNOWN

Business code reacts to normalized categories, not vendor-specific strings.

8. Retry Classification

Retryable examples:

TIMEOUT
UNAVAILABLE
RATE_LIMITED
temporary network error

Usually non-retryable:

INVALID_REQUEST
AUTHENTICATION_FAILED
REJECTED
unsupported asset/network

Retry decisions must be provider-aware.

9. Idempotency

External financial calls must be idempotent wherever the provider supports it.

Examples:

Payment webhook
Refund
Payout send
Payout status update
Challenge creation after payment
Affiliate commission credit

Use:

internal idempotency key
+
provider idempotency key/reference

10. Provider Credentials

Secrets must live outside code.

Use:

managed secret store
environment injection

Never commit:

API keys;

webhook secrets;

MT5 credentials;

email credentials;

cloud storage secrets;

payout secrets.

11. Provider Environment Separation

Every provider should support separate config for:

local
test
staging
production

Test/staging must not accidentally send production payouts or emails.

12. Provider Selection

Provider implementation selected through typed configuration.

Example:

MARKET_DATA_PROVIDER=mock
PAYMENT_PROVIDER=provider_a
EMAIL_PROVIDER=provider_b

Do not scatter if provider === ... throughout business modules.

Use dependency injection/provider factory at application bootstrap.

13. Mock Providers

Every critical provider category should have a mock/fake implementation.

Required for:

development;

CI;

deterministic tests;

provider outage simulation.

Mocks should implement the same internal interface.

14. MarketDataProvider

Responsibilities:

connect/disconnect;

subscribe symbols;

unsubscribe symbols;

provide normalized bid/ask;

expose symbol specifications;

expose feed-health state;

expose provider timestamps;

expose commission/swap metadata where available.

15. Normalized Market Tick

Recommended:

interface NormalizedTick {
  symbol: string;
  bid: DecimalString;
  ask: DecimalString;
  providerTimestamp: string;
  receivedTimestamp: string;
  sequence?: string;
}

No midpoint-only authoritative quote.

16. Market Feed Health

Provider adapter exposes:

CONNECTING
LIVE
STALE
DISCONNECTED
RECOVERING

Engine decides trading safety from normalized feed health.

17. Market Provider Failure

On outage:

provider unavailable
→ Engine marks feed unhealthy
→ reject new market-dependent orders
→ preserve existing positions
→ no stale/fabricated execution
→ recover/reconcile on fresh feed

18. Market Provider Symbol Mapping

Provider-specific symbol:

EURUSD.a
XAUUSDm

must map to internal canonical symbol:

EURUSD
XAUUSD

Mapping belongs in provider/config layer.

The generic MarketDataProvider boundary accepts canonical V2 symbols for subscribe/unsubscribe and
reports canonical desired/active subscriptions. Each concrete adapter owns its explicit two-way
provider map. MockMarketDataProvider uses canonical symbols directly and does not know BiQuote aliases.

19. Market Symbol Specification

Normalize:

digits;

point;

tick size;

tick value;

contract size;

minimum volume;

maximum volume;

volume step;

trading sessions;

leverage/margin data;

commission;

swap.

20. BiQuote Market Data Integration

Selected initial live path:

BiQuote
→ SignalR (`@microsoft/signalr`)
→ BiQuoteMarketDataProvider
→ normalized market data
→ Engine

The documented hub is `https://biquote.io/hubs/tick`. It exposes `ReceiveTick`, `Subscribe`,
`Unsubscribe`, `GetLatestTick` and `GetSubscriptions`; the adapter uses the streaming, subscription
and subscription-reconciliation parts of that contract. Provider payloads and aliases terminate
inside `packages/providers`. No browser or API DTO consumes a BiQuote payload.

For BiQuote, canonical NAS100/GER40/FRA40 subscriptions become USTEC/DE30/FR40 only on SignalR wire
calls. GetSubscriptions and ReceiveTick values are mapped back to canonical symbols before public
provider status or NormalizedTick delivery. Future adapters supply their own mappings without Engine
or canonical-registry changes.

21. BiQuote Connection and Recovery

Engine startup connects automatically when `MARKET_DATA_PROVIDER=biquote`. SignalR automatic
reconnect is enabled, while initial connection failures use bounded backoff. Every new feed instance
re-establishes the idempotent desired subscription set, waits for fresh required quotes and passes
Engine reconciliation before READY.

22. BiQuote Contract Boundary

Public read endpoints are documented as requiring no API key. BiQuote does not document a guaranteed
provider sequence, commercial prop-firm usage rights, quote redistribution rights or an SLA. These
facts must remain unknown until contractually verified; technical access is not commercial approval.

23. Optional MT5 / DWX Alternative

An Mt5DwxMarketDataProvider may be implemented later behind the same contract. If selected, use an
isolated dedicated VM/VPS and authenticated bridge:

Dedicated VM/VPS
→ MT5
→ DWX/bridge
→ restricted network connection
→ Engine/provider adapter

MT5 credentials remain secret and are not sent to browsers or logged.

23.1 MT5 Credentials

MT5 account credentials:

stored as secrets;

never sent to browser;

never logged;

restricted to trading integration host/service.

23.2 MT5 Recovery

Adapter must handle:

MT5 restart;

bridge disconnect;

stale feed;

reconnect;

duplicate execution messages;

out-of-order events.

Reconciliation is mandatory after reconnect.

24. PaymentProvider

Purpose: paid Challenge purchase collection. Product Reset removes paid Challenge/Funded reset
flows from the target runtime.

Selected concrete adapter:

PlisioPaymentProvider
└── Status: SELECTED
└── API: Plisio hosted-invoice and operations APIs
└── Production shop/credentials/high-risk approval: PENDING

Also available:

MockPaymentProvider (development / CI / test)

See `PLISIO-INTEGRATION.md` for the full adapter/operations specification.

Supported settlement assets:

Only business-approved Plisio currencies/network identifiers enabled in the shop and, when set,
`PLISIO_ALLOWED_PSYS_CIDS`.

25. PaymentProvider Interface

Conceptual:

interface CryptoPaymentProvider {
  createInvoice(input: CreatePaymentInvoiceInput): Promise<PaymentInvoice>;
  getInvoice(transactionId: string): Promise<PaymentInvoice>;
  findInvoiceByOrderNumber(orderId: string): Promise<PaymentInvoice | null>;
  listSupportedCurrencies(fiatCurrency?: string): Promise<readonly SupportedPaymentCurrency[]>;
  verifyCallback(rawBody: Buffer): PaymentCallbackEvent;
  normalizeStatus(status: string): string;
}

The local Payment and unique application idempotency identity are inserted before
`createInvoice`. A timeout must recover by order number before another create. Provider instructions then
populate nullable `provider_reference`, `network`, and `expected_asset_quantity`; the product USD
price remains on the owning Challenge order or Funded reset.

26. Payment Status Normalization

External statuses map to:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

Do not expose vendor raw status as business truth.

Plisio-specific mapping:

new → AWAITING_PAYMENT
pending → DETECTED
pending internal → CONFIRMING
completed → CONFIRMED

27. Payment Confirmation Count

Provider decides blockchain confirmation/finality.

PropFirm V2 must not hardcode one universal confirmation count.

The adapter returns normalized finality:

CONFIRMING
CONFIRMED

28. Payment Expiry

Provider-defined or provider-normalized.

UI displays normalized expiry.

Do not run conflicting independent expiry logic unless explicitly required.

29. Underpayment / Overpayment

Adapter reports:

expected amount
received amount
asset
network
provider reference

Application transitions:

→ MISMATCH_REVIEW

No automatic refund.

30. Payment Webhooks

Webhook requirements:

signature verification (Plisio JSON `verify_hash`, HMAC-SHA1, constant-time comparison);

timestamp validation if supported;

replay protection;

provider event ID;

payload hash;

idempotency;

normalized event mapping.

Never trust unsigned webhook payloads.

31. Duplicate Payment Webhook

Same provider event:

→ no duplicate state mutation

If same event ID arrives with different payload:

→ provider anomaly / security flag

32. PayoutProvider

Outgoing payout rail.

Supported business payouts:

Funded payout
Affiliate payout
Competition cash prize

The provider adapter must not decide business eligibility.

Eligibility is calculated internally first.

33. PayoutProvider Interface

Conceptual:

interface PayoutProvider {
  createTransfer(input: CreateTransferInput): Promise<CreateTransferResult>;
  getTransferStatus(reference: string): Promise<NormalizedTransferStatus>;
}

34. Payout Send Safety

Before external payout send:

internal payout approved
AND
immutable destination present
AND
idempotent provider-send record committed

Then provider call.

Never call provider first and attempt to record later without a safe transactional/outbox design.

35. Payout Destination

Provider receives:

asset;

network;

wallet address;

amount.

Destination is immutable after trader submission.

Admin cannot edit the destination.

36. Payout TXID

Provider may return:

transaction hash / TXID

Store internally if useful for reconciliation.

Do not expose TXID to trader under current product rules.

37. Payout Network Fee

Firm pays fee.

Adapter should normalize:

actual BTC/USDT transfer quantity
provider/network fee quantity and asset
provider transfer reference

Do not reduce trader approved payout because fee changed.

38. Payout Failure

If provider send fails before acceptance:

keep payout in recoverable processing/review state
→ do not mark PAID
→ retry only if safe/idempotent

If provider acceptance is uncertain:

reconcile provider reference

before retrying.

39. Permanent Manual KYC Is Not a Provider

KYC verification is permanently an in-platform application/domain workflow reviewed only by
`SUPER_ADMIN`. The `KycProvider` and `ManualKycProvider` concepts are forbidden. Do not create an
external KYC SDK/adapter, applicant/session/result contract, status mapping, webhook, polling,
provider reconciliation, provider secrets or provider persistence fields.

40. Manual KYC Responsibilities

The authenticated application workflow owns finalized submission versioning, transition legality,
review authorization, stale-decision protection, customer-safe reasons, audit and downstream
eligibility gates. These are business rules, not provider normalization.

41. Manual KYC State

The platform states are internal domain states. `NOT_REQUIRED` is the absence of a persisted case;
persisted cases use `REQUIRED`, `SUBMITTED`, `UNDER_REVIEW`, `RESUBMISSION_REQUIRED`, `APPROVED` or
`REJECTED`. No external status can set a KYC or Funded state.

42. Duplicate Identity Signal

If the internal KYC/fraud workflow identifies a likely duplicate identity:

→ normalized fraud/identity signal
→ SUPER_ADMIN review

Do not automatically ban solely because provider reports similarity.

43. KYC Document Handling

Preferred design:

StorageProvider stores document
application authorizes short-lived access for the manual `SUPER_ADMIN` review

Avoid exposing permanent public URLs.

44. StorageProvider

Used for:

KYC documents
Support attachments
Certificates
Exports

45. StorageProvider Interface

Conceptual:

interface StorageProvider {
  putObject(input: PutObjectInput): Promise<StoredObject>;
  getAuthorizedReadUrl(input: ReadObjectInput): Promise<string>;
  deleteObject(input: DeleteObjectInput): Promise<void>;
}

Deletion only where data policy permits.

46. Storage Security

Requirements:

private by default;

server-authorized;

signed temporary URLs;

content-type validation;

size limit;

generated safe object key;

encrypted at rest;

no executable public uploads.

47. Storage Namespaces

Recommended:

kyc/
support/
certificates/
exports/

or separate buckets for stronger policy isolation.

48. EmailProvider

Selected Provider: Resend (ResendEmailProvider)
Status: SELECTED (production account/domain/API credentials PENDING)

Used for:
- verify email;
- password reset;
- security alerts;
- challenge lifecycle;
- KYC;
- payout;
- competition;
- support;
- certificates.

49. EmailProvider Interface

Conceptual:
interface EmailProvider {
  send(input: SendEmailInput): Promise<EmailDeliveryResult>;
  getHealth(): Promise<ProviderHealthResult>;
  handleWebhook(rawPayload: unknown, headers: Record<string, string>): Promise<EmailWebhookEvent>;
}

Adapter Rules:
- Raw Resend payload stops at adapter boundary (unknown -> provider validation -> normalization -> internal EmailProvider contract).
- Resend webhook signature verification is handled inside the adapter.
- Secrets (API key, webhook secret) must never leak into domain logs or error payloads.

Templates are internal.

The provider receives rendered content or provider-template mapping through adapter.

50. Email Idempotency

Lifecycle email should not duplicate excessively.

Use internal notification/email job key when important.

Example:

payout-paid:<payoutId>

51. Email Failure

Email failure must not roll back:

payout;

payment;

challenge pass;

KYC decision.

Instead:

business transaction commits
→ outbox/job
→ email retries separately

52. Email Delivery Status

Normalize:

QUEUED
SENT
DELIVERED
BOUNCED
FAILED

Only use delivered status if provider supports it.

53. SmsProvider

SMS is optional/not required for current launch.

Provider boundary exists for future:

security OTP;

account alerts;

operational notifications.

Do not make core authentication dependent on SMS at launch.

54. EconomicCalendarProvider

Used for challenge news restrictions.

Responsibilities:

fetch events;

normalize impact;

normalize currency;

normalize time;

expose provider event ID;

support reconciliation/update.

55. Economic Event Contract

Recommended:

interface EconomicEvent {
  providerEventId: string;
  title: string;
  currency: string;
  impact: 'LOW' | 'MEDIUM' | 'HIGH';
  scheduledAt: string;
  status: string;
}

56. Economic Calendar Sync

Worker:

provider fetch
→ normalize
→ upsert by provider event ID
→ persist
→ Engine consumes persisted schedule

Engine must not call external calendar provider for every order.

57. News Rule Scope

Only:

HIGH impact

is restricted under current challenge rules.

Restriction window:

5 minutes before
through
5 minutes after

EconomicCalendarProvider only supplies data.

Risk/business rules decide whether an action is prohibited.

58. Calendar Corrections

SUPER_ADMIN may correct events/mappings.

Correction requires:

old value;

new value;

reason;

admin;

timestamp;

audit.

Provider re-sync must not silently overwrite a deliberate active admin correction without defined precedence.

59. Provider Configuration

Admin/runtime configuration includes:

active provider;

environment;

endpoint;

timeout;

retry policy;

symbol mappings;

network support;

feature availability.

Secrets are never editable/viewable as plaintext in normal UI.

60. Timeouts

Every network provider call must have an explicit timeout.

No infinite hanging request.

Example categories:

market stream heartbeat
payment create/status
payout send/status
email send
storage upload
calendar sync

61. Circuit Breaker

Recommended for repeatedly failing external HTTP providers.

Example:

closed
→ repeated failures
→ open
→ fail fast
→ half-open probe
→ recovered

Do not apply blindly to streaming providers where reconnect strategy is more appropriate.

62. Retries

Recommended:

exponential backoff
+
bounded attempts
+
jitter

Never retry a payout send blindly if provider acceptance is uncertain.

Reconcile first.

63. Rate Limits

Adapters should understand provider rate limits.

Use:

queueing;

caching;

batch fetch;

backoff;

provider quota metrics.

Do not allow UI traffic to directly exhaust a provider quota.

64. Provider Caching

Appropriate:

symbol specifications;

economic calendar results;

provider capabilities;

non-sensitive configuration.

Not appropriate as sole truth:

payout final status;

payment confirmation;

KYC final decision.

65. Provider Capabilities

Each adapter may expose capabilities.

Example:

interface ProviderCapabilities {
  supportsWebhook: boolean;
  supportsRefund: boolean;
  supportsStatusPolling: boolean;
  supportsPayoutIdempotency: boolean;
}

Application can fail safe when a required capability is absent.

66. Observability

Metrics per provider:

request count;

success rate;

latency;

timeout;

rate-limit;

error category;

reconnect count;

webhook duplicate count;

stale data;

retry count.

67. Provider Logging

Log:

provider name;

operation;

internal resource ID;

provider reference;

duration;

result category;

correlation ID.

Redact secrets and sensitive payloads.

68. Provider Health

Expose health:

HEALTHY
DEGRADED
UNAVAILABLE

Examples:

payment provider down;

email provider degraded;

market feed disconnected.

Application response depends on provider importance.

69. Critical vs Non-Critical Provider

Critical for operation:

Market data → critical for trading
Payment provider → critical for new paid challenge checkout
Payout provider → critical for payout execution

Non-critical to core transaction:

Email → business state can commit without email
SMS → optional

70. Graceful Degradation

Market data unavailable

reject new market-dependent trading

Email unavailable

queue/retry

Economic calendar unavailable

Do not erase already persisted events.

If fresh calendar coverage becomes unreliable, surface admin alert.

Production policy may choose a conservative trading restriction if required later.

Storage unavailable

Block new KYC/support upload that requires storage; do not lose uploaded document metadata silently.

71. Provider Reconciliation

Scheduled reconciliation is mandatory for financial providers.

Payments:

provider confirmed vs DB;

DB confirmed vs challenge creation.

Payouts:

internal PROCESSING vs provider transfer;

provider transfer vs internal paid state.

KYC:

provider case state vs internal review state where applicable.

72. Provider Webhook Security

Validate:

signature
source/provider secret
event timestamp if supported
event ID
payload schema

Do not trust only IP allowlist.

73. Raw Payload Retention

Store raw payload only when needed for:

reconciliation;

dispute;

audit;

debugging.

Sensitive fields should be redacted/encrypted.

Prefer:

payload hash
+
normalized fields
+
minimal provider evidence

74. Versioning

Provider adapters may change independently from internal contracts.

Internal provider interface version should remain stable.

Breaking normalized contract change requires:

contract update;

adapter update;

tests;

migration if durable data affected.

75. Provider Replacement

Replacing a provider should require changing:

adapter
configuration
mapping
tests

not rewriting:

challenge logic;

payout logic;

risk engine;

admin UI;

trader UI.

76. Dual-Provider Migration

For high-risk replacement:

old provider active
new provider shadow/test
compare normalized results
controlled rollout
reconcile
switch

Do not switch a financial or market provider blindly in production.

77. Market Provider Cutover

Before cutover validate:

symbol map;

digits;

point/tick size;

spreads;

timestamps;

trading sessions;

commission;

swap;

gap behavior.

Active-account cutover requires controlled reconciliation.

78. Payment Provider Cutover

Old in-flight payments remain mapped to original provider.

New purchases may use new provider.

Do not lose the ability to reconcile old provider references.

79. Payout Provider Cutover

Existing PROCESSING payouts remain with original provider unless a safe migration procedure exists.

New payouts can route to new provider after activation.

80. Mock Payment Provider

Must support:

created
detected
confirming
confirmed
expired
underpaid
overpaid
failed
duplicate webhook

Tests should trigger each deterministically.

81. Mock Payout Provider

Must support:

accepted
processing
paid
failed
timeout before acceptance
timeout after uncertain acceptance
duplicate request

82. Manual KYC Workflow Test Double

Application/domain tests may use internal workflow fixtures that support:

approved
rejected
resubmission
duplicate identity flag

83. Mock Email Provider

Should capture sent messages in memory/test store.

Tests verify:

template key;

recipient;

event reference.

No real external email in CI.

84. Testing Provider Adapters

Contract tests should prove every adapter obeys the same interface semantics.

For each provider:

valid success
invalid input
auth failure
timeout
rate limit
provider invalid response
duplicate event

85. Provider Sandbox

Use sandbox/test endpoints where provider offers them.

Never point automated tests at real payout rails.

86. Security Review

Provider integration review includes:

secret storage;

webhook auth;

request signing;

TLS;

data sent externally;

PII exposure;

provider permissions/scopes;

retry behavior;

logging redaction.

87. KYC Privacy Review

The permanent manual architecture still requires explicit review of data categories collected,
private storage location, retention, subprocessors used by `StorageProvider`, region, deletion
policy, encryption, access authorization and legal basis. This review does not authorize an
external KYC verification provider.

88. Payment/Payout Compliance Review

Before production, verify external provider supports the business model and permitted jurisdictions.

Do not assume technical integration equals provider/legal approval.

89. Economic Calendar Quality

Track:

event freshness;

missing event rate;

provider update delay;

time-zone correctness.

News-trading restrictions depend on this data quality.

90. Provider Admin UI

SUPER_ADMIN may view:

provider health;

active provider;

environment;

supported networks;

last successful sync;

error rate;

queue/backlog;

configuration status.

Do not show raw secrets.

91. Provider Configuration Audit

Audit:

provider switch;

endpoint/config change;

symbol mapping;

network enable/disable;

webhook configuration;

calendar mapping;

execution override if tied to provider.

92. Feature Flags

Provider rollout may use feature flags.

Example:

enable_new_payment_provider_for_percent
enable_mt5_adapter

Critical provider switch still requires operational review.

93. Data Ownership

External provider is never the only durable source of platform business state.

Examples:

payment provider knows transaction;

platform stores normalized payment;

payout provider knows transfer;

platform stores payout lifecycle;

manual KYC workflow owns verification decisions;

platform stores KYC decision/history and private StorageProvider references.

94. Provider Reference IDs

Store provider reference IDs separately from platform public IDs.

Example:

payment.id = internal UUID
payment.publicId = platform display
payment.providerReference = provider transaction ID

Never expose provider internal IDs as platform canonical IDs.

95. Provider Clock

Record:

provider timestamp
received timestamp
processed timestamp

where meaningful.

Important for:

market data;

webhooks;

execution evidence;

payment timing.

96. Data Validation

Every provider payload is untrusted input.

Validate with schema.

Reject malformed payload.

Do not cast blindly.

97. Provider Fallback

Automatic fallback is not always safe.

Allowed examples:

email provider A fails → optional provider B

High-risk:

market provider automatic switch
payout provider automatic switch

These require explicit controlled logic and reconciliation.

98. No Hidden Business Logic

Provider adapter must not decide:

challenge pass;

payout eligibility;

funded breach;

affiliate commission rate;

competition winner;

user suspension.

Provider reports facts/capabilities.

Application/domain decides business outcome.

99. Incident Handling

Provider incident should produce:

provider health degradation
→ alert
→ operational dashboard
→ relevant runbook
→ safe product degradation

Incident procedures live in 33-INCIDENT-RUNBOOKS.md.

100. Acceptance Criteria

Provider integrations are correctly designed when:

every external dependency has an interface;

raw SDK types do not leak into domain;

market/payment/payout/KYC states are normalized;

financial provider actions are idempotent;

webhook signatures are verified;

retries are bounded and safe;

provider failures degrade safely;

mock adapters exist;

provider swaps do not require rewriting business logic;

secrets are protected;

provider health is observable;

BiQuote transport types remain isolated from domain/application contracts;

any optional MT5 runtime is isolated from application containers;

external providers never become the sole business source of truth.

## Multi-account provider boundary

One paid checkout maps to one Payment and one provider invoice for the total. This branch does not
call Plisio. BrokerTradingDay lookup remains `NOT_TRANSACTION_SAFE`; bundle day evidence is resolved
before the PostgreSQL transaction and passed to all N transaction-bound Challenge creations.
