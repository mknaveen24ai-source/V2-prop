BTCPay Server Integration — PropFirm V2

Status: Selected incoming Challenge PaymentProvider
Provider: BTCPay Server
Scope: Challenge purchases and Challenge reset payments only unless later expanded by an explicit product/architecture decision
Outgoing payouts: NOT owned by this integration; PayoutProvider remains a separate provider boundary
USDT: Supported only after a specific BTCPay-compatible integration/plugin and exact network are validated in staging; exact USDT network remains TBD
Authority: 12-PAYMENTS-PAYOUTS.md + 31-PROVIDER-INTEGRATIONS.md + this provider-specific implementation specification

1. Decision

PropFirm V2 selects BTCPay Server as the initial incoming PaymentProvider.

This replaces generic wording such as:

PaymentProvider TBD
incoming crypto provider TBD
challenge payment provider TBD

where those phrases refer specifically to incoming Challenge purchase/reset payments.

It does not replace:

PayoutProvider TBD
Funded payout provider TBD
Affiliate payout provider TBD
Competition prize payout provider TBD

Those remain separate.

2. Product Scope

BTCPay Server is used for incoming payment flows such as:

Challenge purchase
Challenge reset purchase
Funded reset purchase if the reset product uses the same incoming payment rail

A $0 coupon flow does not create a BTCPay invoice.

For $0 checkout:

checkout validated
→ payment/order marked FREE/COMPLETED according to canonical model
→ Challenge/reset fulfillment proceeds immediately

3. Core Architecture

Trader
→ PropFirm API
→ Payment application use case
→ BtcpayServerPaymentProvider
→ BTCPay Greenfield API
→ BTCPay invoice
→ Trader sends crypto
→ BTCPay processes payment
→ BTCPay webhook
→ PropFirm webhook verification
→ provider-event dedupe
→ normalized payment transition
→ CONFIRMED
→ Challenge/reset fulfillment

4. Provider Boundary

Recommended internal interface remains provider-neutral.

Conceptual:

interface PaymentProvider {
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  getPaymentStatus(input: GetPaymentStatusInput): Promise<GetPaymentStatusResult>;
  verifyWebhook(input: VerifyPaymentWebhookInput): Promise<VerifiedPaymentWebhook>;
}

Concrete adapter:

BtcpayServerPaymentProvider

Recommended placement:

packages/providers/src/payments/btcpay-server/

Suggested structure:

btcpay-server/
├── btcpay-server-payment-provider.ts
├── btcpay-client.ts
├── btcpay-schemas.ts
├── btcpay-mapper.ts
├── btcpay-errors.ts
├── btcpay-webhook-verifier.ts
├── btcpay-types.ts
└── __tests__/

Raw BTCPay payloads and API-specific types stop inside this adapter.

5. API Technology

Use BTCPay Server's Greenfield API for application integration.

The adapter must not depend on browser automation or manual invoice creation.

The application should use provider-authenticated server-to-server calls.

6. Credentials

Required server-side configuration:

PAYMENT_PROVIDER=BTCPAY_SERVER

BTCPAY_BASE_URL=
BTCPAY_STORE_ID=
BTCPAY_API_KEY=
BTCPAY_WEBHOOK_SECRET=

Possible future provider-specific configuration:

BTCPAY_DEFAULT_CHECKOUT_EXPIRY=
BTCPAY_REQUEST_TIMEOUT_MS=

Only add values that are actually required by the selected BTCPay setup.

Never store real values in:

Git
README
.env.example
frontend bundle
logs
screenshots
test fixtures

.env.example contains placeholders only.

7. Least Privilege

The BTCPay API key should receive only the permissions required by the PropFirm payment adapter.

Do not give the application unrestricted server-administrator privileges merely for convenience.

Provider credentials are server-side only.

8. Invoice Creation

When a Trader starts a paid checkout:

1. Validate product/size/model.
2. Validate coupon/affiliate mutual exclusion.
3. Calculate authoritative final price.
4. If final price = 0, do not call BTCPay.
5. Create local Payment/order identity.
6. Call BTCPay to create an invoice.
7. Persist provider invoice/reference.
8. Return safe checkout/payment data to Trader.

The local durable payment identity must exist independently of browser state.

9. Local-to-Provider Identity

Every BTCPay invoice should be correlated to a stable local:

paymentId
purchaseId/orderId
userId
challenge product selection
idempotency identity

Use BTCPay metadata only as correlation support.

Do not treat arbitrary webhook metadata as authorization.

10. Amount Authority

The authoritative Challenge/reset price is calculated by PropFirm before invoice creation.

BTCPay receives the resulting amount.

BTCPay does not own:

Challenge product pricing
coupon rules
affiliate rules
reset-price rules

11. Currency / Asset Separation

PropFirm product price remains expressed in the canonical product settlement/accounting currency defined by the financial model.

Provider payment asset/quantity is a separate transfer representation.

Do not assume:

1 USDT = 1 USD

for statutory/accounting purposes merely because the payment UI may quote that way.

12. BTC

BTC is an approved incoming asset through BTCPay Server.

Exact wallet/node/provider operational configuration belongs to deployment/provider setup.

13. USDT

USDT remains an approved product payment asset, but the exact BTCPay implementation must be validated before production.

Current documentation rule:

USDT
→ BTCPay-compatible integration/plugin
→ exact network TBD
→ staging validation required

Do not hardcode:

TRC20
ERC20
BEP20
Liquid

until one exact supported production network is selected and tested.

14. No Automatic USDT Assumption

The adapter must not expose a network simply because:

BTCPay/plugin documentation mentions it

Production support requires:

wallet support
provider/plugin stability
API compatibility
webhook behavior
confirmation/finality behavior
fee behavior
operational monitoring
staging test

15. Provider State Normalization

PropFirm keeps its canonical payment states:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

BTCPay-specific invoice states/events must be normalized into these states.

16. Recommended BTCPay Mapping

Recommended initial mapping:

invoice created / waiting for payment
→ AWAITING_PAYMENT

payment detected / received
→ DETECTED

InvoiceProcessing
→ CONFIRMING

InvoiceSettled
→ CONFIRMED

invoice expired
→ EXPIRED

invalid/problematic payment
→ FAILED or MISMATCH_REVIEW depending on normalized reason

The exact mapper must be backed by BTCPay adapter tests.

17. CONFIRMED Rule

Challenge/reset fulfillment occurs only after the normalized PropFirm Payment becomes:

CONFIRMED

For BTCPay, the intended authoritative success signal is the provider state/event equivalent to:

InvoiceSettled

not merely payment detection.

18. No Hardcoded Confirmation Count

Do not hardcode:

1 confirmation
3 confirmations
6 confirmations

inside PropFirm business logic.

BTCPay/store/network configuration determines when the provider considers the invoice settled.

PropFirm consumes the normalized settled result.

19. Webhook Endpoint

Recommended API endpoint:

POST /api/v1/webhooks/payments/btcpay

If the global API/webhook convention intentionally excludes /api/v1, use the canonical project webhook prefix instead.

The exact route must be standardized in 06-API-CONTRACTS.md.

20. Webhook Verification

BTCPay webhooks must be verified before any business transition.

Required flow:

read required raw body
→ obtain BTCPay-Sig
→ verify HMAC using BTCPAY_WEBHOOK_SECRET
→ reject invalid signature
→ parse payload as unknown
→ validate provider schema
→ normalize provider event
→ dedupe
→ apply transition

Never trust:

invoice ID
amount
event type
store ID
metadata

from an unverified webhook.

21. Webhook Secret

BTCPAY_WEBHOOK_SECRET is separate from the BTCPay API key.

Never reuse one secret for multiple unrelated purposes.

22. Webhook Idempotency

BTCPay/provider webhook delivery may be retried.

Persist a durable provider-event identity or equivalent dedupe key.

Conceptual uniqueness:

provider = BTCPAY_SERVER
+
providerEventId

If BTCPay event identity is unavailable for some event type, use a documented deterministic provider-event fingerprint.

Do not rely only on in-memory dedupe.

23. Duplicate Webhook

The same verified provider event received twice must result in:

one logical payment transition
one Challenge/reset fulfillment
one affiliate commission recognition
one notification transition

24. Payment Fulfillment Idempotency

Even if different provider events all imply the same settled invoice:

Challenge creation

must remain exactly once.

Use:

unique source identity
transaction
idempotency key
database constraint

as appropriate.

25. Polling / Reconciliation

Webhook is the preferred prompt delivery path, but it is not the only recovery mechanism.

Background reconciliation may query BTCPay status for:

stuck CONFIRMING payments
missed webhook
provider incident recovery
manual Admin investigation
post-restore reconciliation

Recommended owner:

apps/worker/src/queues/payments/

26. Webhook Is Not Durable Truth

A missing webhook does not prove payment did not happen.

Provider reconciliation can restore the local state.

27. Provider Timeout — Invoice Creation

If invoice creation request times out:

do not blindly create a second invoice with unrelated local identity

Use local payment/idempotency identity and determine whether the provider operation can be reconciled or safely retried.

Exact Greenfield idempotency support used by the adapter must be validated during implementation.

28. Underpayment / Overpayment

Current product rule:

underpayment
→ MISMATCH_REVIEW

overpayment
→ MISMATCH_REVIEW

BTCPay must not cause automatic Challenge creation for a provider/payment mismatch unless normalized business rules explicitly decide it is fully settled for the expected amount.

29. Mismatch Review

Admin sees:

paymentId
provider
provider invoice reference
expected amount
detected/settled amount
asset/network
provider state
timestamps
safe provider evidence

No provider secret.

30. Refunds

Refund handling remains case-by-case according to 12-PAYMENTS-PAYOUTS.md.

Do not assume that selecting BTCPay as the incoming PaymentProvider automatically defines the complete refund implementation.

If BTCPay is later used to initiate a real outbound refund:

outcome uncertainty
idempotency
reconciliation

must follow the same critical-money safety rules as other outbound provider operations.

31. PayoutProvider Separation

BTCPay selection does not make it the canonical outgoing PayoutProvider.

Keep:

PaymentProvider
→ BtcpayServerPaymentProvider
→ incoming Challenge/reset payments

PayoutProvider
→ separate implementation
→ Funded payouts
→ Affiliate payouts
→ Competition cash prizes

A future decision may select BTCPay for payouts, but that requires a separate provider review and documentation update.

32. Database Model

Prefer provider-neutral payment schema.

Recommended generic fields:

id
user_id
purpose
challenge_order_id or funded_reset_id
idempotency_key
provider
provider_reference
provider_status
status
expected_asset_quantity
received_asset_quantity
asset
network
created_at
detected_at
confirmed_at
expires_at
provider_metadata

The product USD price remains on the owning order/reset. The two quantity fields are normalized
BTC/USDT quantities, and `expected_asset_quantity` is nullable while the local CREATED Payment
exists before invoice/payment instructions are durably established. Do not collapse these units
or attach CHALLENGE_RESET to a purchase `challenge_order_id`; reset-payment ownership waits for its
canonical reset-order parent.

Do not add one column per BTCPay response property unless queried/integrity-critical.

33. Provider Reference

For BTCPay, provider_reference should contain the canonical invoice identifier/reference needed for later status reconciliation.

Enforce uniqueness in the provider scope where appropriate.

34. Provider Metadata

Provider-specific metadata may be stored in controlled JSON/evidence storage.

Do not use JSONB instead of modeling integrity-critical fields.

35. No Secrets in Database Payment Metadata

Never persist:

BTCPAY_API_KEY
BTCPAY_WEBHOOK_SECRET
authorization headers
private wallet keys

inside payment metadata.

36. API — Create Challenge Checkout

Canonical PropFirm endpoint remains product-oriented.

Example direction:

POST /api/v1/challenge-purchases

or the existing purchase endpoint from 06-API-CONTRACTS.md.

The public API should not be:

POST /btcpay/create-invoice

because provider identity is an implementation detail.

37. API Response

Trader receives normalized checkout data such as:

paymentId
status
amount
asset/payment options as supported
checkoutUrl or provider-safe checkout data
expiresAt if available

Do not expose:

API key
webhook secret
server-admin data
internal provider config

38. API Payment Status

Trader reads:

PropFirm Payment status

not raw BTCPay state.

The API may include provider-neutral payment-progress fields.

39. Error Mapping

Raw BTCPay failures map into the canonical provider/application errors.

Examples:

authentication/config problem
→ internal ProviderAuthenticationFailure
→ operator alert

timeout
→ ProviderTimeout

unavailable
→ ProviderUnavailable

invalid response
→ ProviderInvalidResponse

provider rejection
→ ProviderRejected

Public clients receive normalized PropFirm error codes such as:

PAYMENT_PROVIDER_UNAVAILABLE

where appropriate.

40. Invalid Webhook Signature

Invalid signature:

reject request
do not mutate payment
security/observability event

Do not return detailed verification internals.

41. Logging

Safe BTCPay log fields may include:

provider=BTCPAY_SERVER
paymentId
providerReference
providerEventId
normalizedEventType
normalizedStatus
requestId
correlationId
durationMs
errorCategory

Do not log:

API key
webhook secret
authorization
full sensitive raw payload
wallet private data

42. Metrics

Recommended:

btcpay_invoice_create_total
btcpay_invoice_create_duration
btcpay_webhook_received_total
btcpay_webhook_invalid_signature_total
btcpay_webhook_duplicate_total
btcpay_payment_processing_total
btcpay_payment_settled_total
btcpay_payment_expired_total
btcpay_provider_error_total
btcpay_reconciliation_total
btcpay_reconciliation_mismatch_total

Exact metric naming follows 22-OBSERVABILITY.md.

Avoid high-cardinality provider invoice IDs as metric labels.

43. Alerts

Potential alerts:

BTCPay API unavailable
BTCPay authentication failure
webhook signature failure spike
webhook processing failure spike
CONFIRMING payment age above threshold
provider reconciliation mismatch
settled payment not fulfilled
Challenge created without confirmed payment invariant violation

Exact thresholds TBD.

44. Health

BTCPay provider health should be represented as dependency health.

Possible:

HEALTHY
DEGRADED
UNAVAILABLE
UNKNOWN

An EmailProvider or internal KYC/private-storage failure does not determine BTCPay health and vice
versa. KYC has no external verification-provider dependency.

45. API Readiness

Do not make the entire API dead merely because BTCPay is temporarily unavailable if non-payment features can safely operate.

Instead:

payment capability degraded/unavailable

while critical payment mutation fails safely.

46. Worker

Payment reconciliation jobs belong under:

apps/worker/src/queues/payments/

Suggested:

reconcile-btcpay-payment.processor.ts
reconcile-stuck-confirming-payments.processor.ts

The worker calls the application/provider boundary; it does not duplicate payment rules.

47. Repository Placement

Recommended:

packages/providers/src/payments/btcpay-server/
apps/api/src/payments/
apps/worker/src/queues/payments/
packages/contracts/src/api/payments/
packages/database/src/schema/commerce/

Do not create:

apps/api/src/btcpay/
apps/web/src/lib/btcpay-secret.ts

48. Mock Provider

Tests should still use a provider-neutral mock:

MockPaymentProvider

and a BTCPay adapter conformance suite.

Do not make all payment tests depend on a live BTCPay server.

49. BTCPay Adapter Unit Tests

Cover:

invoice create mapping
status mapping
InvoiceProcessing
InvoiceSettled
expiry
invalid payload
unknown event
HMAC verification
invalid HMAC
error normalization

50. Payment Integration Tests

Cover:

local payment created
provider invoice reference persisted
verified webhook
DETECTED
CONFIRMING
CONFIRMED
Challenge created exactly once

51. Duplicate Webhook Test

Same verified event twice:

one state transition
one Challenge
one affiliate commission

52. Processing vs Settled Test

Critical:

InvoiceProcessing
→ CONFIRMING
→ NO Challenge creation

InvoiceSettled
→ CONFIRMED
→ Challenge creation exactly once

53. Mismatch Tests

Cover:

underpayment
overpayment
unexpected asset/network
invalid invoice metadata

according to normalized provider evidence.

54. Expiry Test

Expired unpaid invoice:

EXPIRED

No Challenge fulfillment.

55. Webhook Security Tests

Cover:

missing BTCPay-Sig
invalid BTCPay-Sig
valid BTCPay-Sig
body tampering
replay
duplicate provider event

56. Provider Outage Test

Invoice creation unavailable:

safe PAYMENT_PROVIDER_UNAVAILABLE
no partial Challenge creation
local state remains recoverable

57. Reconciliation Test

Simulate missed settled webhook:

local CONFIRMING
provider settled
worker query
→ local CONFIRMED
→ Challenge created exactly once

58. Restore Test

After DB restore:

reconcile open/nonterminal BTCPay payments

before assuming provider/local state matches.

59. Testnet / Staging

Before production:

deploy/configure BTCPay staging/test instance
create test Store
configure test wallet
create API key with least privilege
configure webhook
verify signature
create invoice
pay invoice using test network/config
observe PROCESSING
observe SETTLED
verify local CONFIRMED
verify Challenge fulfillment
test duplicate webhook
test expiry
test provider outage/reconciliation

No production secret is needed to implement the provider interface and mock tests.

60. Deployment Options

BTCPay can be:

self-hosted
or
hosted through an approved BTCPay host

The exact production hosting decision is still TBD.

Select based on:

control
security
availability
backup/recovery
cost
GCP credit constraints
operational complexity
network/node requirements
USDT plugin requirements

61. Production TLS

BTCPay production endpoint and PropFirm webhook endpoint require HTTPS.

Webhook endpoint must be publicly reachable by the selected BTCPay deployment/network path while protecting all unrelated internal services.

62. Network Security

Only expose necessary BTCPay/API endpoints.

Do not expose:

PostgreSQL
Redis
Engine
provider credentials

to the public internet because BTCPay needs webhook access.

63. Backup / Recovery

If self-hosting BTCPay, deployment docs must define:

configuration backup
wallet/node backup according to selected setup
Store configuration recovery
API key rotation
webhook re-registration
recovery testing

Exact operational backup requirements depend on the production BTCPay topology.

64. Secret Rotation

Rotation procedure must cover:

BTCPAY_API_KEY
BTCPAY_WEBHOOK_SECRET

without losing the ability to process/reconcile existing invoices.

65. Provider Change

If BTCPay is replaced later:

existing Payment rows retain provider=BTCPAY_SERVER
open invoices continue reconciliation through BTCPay adapter
new purchases can use new provider after controlled cutover
historical provider evidence remains readable

Do not rewrite historical payments as if they used the new provider.

66. Multi-Provider Future

A future second incoming PaymentProvider is allowed.

Then:

Payment.provider

selects adapter per payment.

Do not build complex provider-routing logic before needed.

67. Admin Visibility

Admin Payment view should show safe:

provider
provider status
local status
invoice/reference
expected amount
detected amount
asset/network
created/detected/confirmed timestamps
reconciliation state
mismatch state

No API key/webhook secret.

68. Support Visibility

Support may see:

local payment status
provider name
safe payment timeline
mismatch/reconciliation state

Do not expose provider credentials or raw sensitive payment metadata.

69. Trader Visibility

Trader should see product-oriented status:

Awaiting payment
Payment detected
Confirming
Confirmed
Expired
Review required

Do not expose implementation jargon unless useful.

70. Notification Mapping

Potential notifications:

payment detected
payment confirmed
payment mismatch/review required
payment expired
Challenge created

Provider-specific state names should not become notification contract.

71. Audit

Critical Admin manual payment/mismatch/refund actions must remain audited.

Ordinary provider webhook transitions are durable provider/payment evidence; audit usage follows the owning audit policy.

72. Data Integrity Invariants

At minimum:

one provider invoice/reference maps to one local payment identity
one verified provider event has one logical application
one CONFIRMED payment fulfills one purchase exactly once
Challenge cannot be created from merely DETECTED/CONFIRMING payment
invalid webhook signature cannot mutate payment
$0 checkout cannot accidentally create provider invoice

73. Failure Principle

Never:

BTCPay unavailable
→ create Challenge anyway

Never:

InvoiceProcessing
→ treat as settled

Never:

duplicate webhook
→ duplicate Challenge

Never:

webhook signature failure
→ trust payload

Never:

PaymentProvider=BTCPay
→ assume PayoutProvider=BTCPay

Never:

plugin exists
→ declare arbitrary USDT network production-ready

74. Linked Documentation Updates

The BTCPay decision must be synchronized into these files where relevant.

01-PRODUCT-REQUIREMENTS.md

Change provider-selection wording only where implementation/provider choice is discussed.

Preserve product rule:

Challenge payment assets: BTC / USDT

Add:

Initial incoming PaymentProvider: BTCPay Server
Exact USDT network/integration remains TBD until validated

Do not make outgoing payouts BTCPay by implication.

02-ARCHITECTURE.md

Provider list must include distinct:

PaymentProvider
PayoutProvider

Set:

PaymentProvider implementation: BTCPay Server

Architecture:

API/application
→ PaymentProvider port
→ BtcpayServerPaymentProvider
→ Greenfield API/Webhooks

04-BUSINESS-RULES.md

Only update implementation-selection notes if provider was marked TBD.

Do not move BTCPay technical details into Business Rules.

Keep:

Challenge created only after provider-confirmed payment
no hardcoded blockchain confirmation count
under/over payment manual review

05-DATABASE-DESIGN.md

Ensure generic payment schema supports:

provider
provider_reference
provider status/evidence
provider event dedupe
nonterminal reconciliation

Add provider-specific columns only if truly necessary.

06-API-CONTRACTS.md

Add/confirm:

Challenge purchase/payment endpoints remain provider-neutral
BTCPay webhook endpoint
signature failure behavior
payment status response
Admin mismatch/reconciliation views

Recommended webhook:

POST /api/v1/webhooks/payments/btcpay

or the repository-wide canonical webhook prefix.

12-PAYMENTS-PAYOUTS.md

Replace:

incoming PaymentProvider TBD

with:

BTCPay Server selected
production instance/store/credentials pending

Add:

Greenfield API
BTCPay-Sig webhook verification
InvoiceProcessing → CONFIRMING
InvoiceSettled → CONFIRMED
no hardcoded confirmation count

Keep PayoutProvider separate.

18-CODING-STANDARDS.md

Add provider example/guardrails only if needed:

Btcpay raw payload stays in adapter
unknown → Zod validation → normalized payment event
no BTCPay SDK/type in domain

19-REPOSITORY-MAP.md

Add:

packages/providers/src/payments/btcpay-server/

as the selected concrete incoming payment adapter.

20-TESTING-STRATEGY.md

Add BTCPay conformance scenarios:

create invoice
processing != confirmed
settled = confirmed
webhook HMAC
duplicate webhook
mismatch
expiry
outage
reconciliation

21-ERROR-HANDLING.md

Map BTCPay failures through normalized Provider errors.

No raw BTCPay error strings to Trader.

22-OBSERVABILITY.md

Add BTCPay provider metrics/alerts and stuck-confirming reconciliation visibility.

23-DEPLOYMENT-INFRA.md

Add BTCPay as selected payment dependency.

Exact production hosting:

TBD: self-hosted vs approved BTCPay host

Add TLS/webhook/backup/secret concerns.

24-ENVIRONMENT-CONFIG.md

Add:

PAYMENT_PROVIDER=BTCPAY_SERVER
BTCPAY_BASE_URL
BTCPAY_STORE_ID
BTCPAY_API_KEY
BTCPAY_WEBHOOK_SECRET

No fake production defaults.

26-DATA-INTEGRITY.md

Add:

provider invoice uniqueness
provider-event idempotency
CONFIRMED fulfillment exactly once
reconciliation after missed webhook/restore

30-NOTIFICATIONS.md

Use normalized payment states only.

Do not expose raw BTCPay provider state unnecessarily.

31-PROVIDER-INTEGRATIONS.md

Make BTCPay Server the concrete selected implementation of the incoming PaymentProvider.

Preserve the generic port for future providers.

Keep PayoutProvider independent.

32-PERFORMANCE-SCALING.md

If relevant, add:

webhook burst handling
polling/reconciliation batching
provider rate-limit awareness

33-INCIDENT-RUNBOOKS.md

Add/extend:

BTCPay unavailable
webhook delivery failure
signature failure spike
stuck CONFIRMING invoices
provider/local mismatch

AI-INSTRUCTIONS.md

Add locked decision:

Incoming Challenge PaymentProvider = BTCPay Server.
Do not replace it or invent Stripe/another provider.
Do not assume BTCPay is PayoutProvider.
USDT exact network remains TBD until explicitly selected.

CHANGELOG.md

Record:

Selected BTCPay Server as initial incoming Challenge PaymentProvider.

ROADMAP.md

Provider implementation stage should say:

implement/test BtcpayServerPaymentProvider
→ staging Store/wallet/webhook
→ production credentials/config

75. Search-and-Replace Safety

When updating linked docs, search for:

PaymentProvider TBD
payment provider TBD
incoming crypto provider TBD
challenge payment provider TBD
Stripe
generic provider placeholders

Do not replace:

PayoutProvider TBD
Funded payout provider TBD
Affiliate payout provider TBD
Competition payout provider TBD

unless the text specifically refers to incoming payment collection.

76. Open Decisions

Still unresolved:

production BTCPay hosting topology
BTCPay production base URL
Store ID
API key
webhook secret
BTC wallet/node production setup
exact USDT plugin/integration
exact USDT network
USDT wallet/fee/finality behavior
provider request timeouts
reconciliation interval
invoice expiry config
final refund implementation through BTCPay or separate payout rail

These are implementation/deployment decisions, not reasons to keep PaymentProvider itself TBD.

77. Acceptance Criteria

BTCPay integration is ready for production only when:

BtcpayServerPaymentProvider implements the generic PaymentProvider port;

Greenfield API invoice creation works in staging;

API key uses least privilege;

webhook endpoint is HTTPS and signature-verified;

BTCPay-Sig verification is tested;

provider webhook/event processing is durable/idempotent;

InvoiceProcessing does not fulfill a Challenge;

InvoiceSettled normalizes to CONFIRMED;

one confirmed payment creates one Challenge/reset exactly once;

under/over mismatch goes to review;

missed webhook can be repaired by reconciliation;

duplicate webhook cannot duplicate fulfillment/affiliate commission;

provider outage fails safely;

secrets are absent from logs/frontend;

BTC staging flow passes;

selected USDT network/plugin passes staging before it is enabled;

outgoing PayoutProvider remains independent;

all linked documentation is synchronized.

78. Final Rule

BTCPay Server is now a selected implementation, not a product/business-rule owner.

The correct dependency remains:

PropFirm business rules
→ Payment application
→ PaymentProvider
→ BtcpayServerPaymentProvider
→ BTCPay

Never:

BTCPay provider behavior
→ silently redefine PropFirm business rules
