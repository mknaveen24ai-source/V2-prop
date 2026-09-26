# Plisio incoming-payment integration

Status: canonical production contract for Pipzora V2 incoming challenge payments.

Plisio is the only selectable production incoming-payment provider. `PAYMENT_PROVIDER=mock` is
local/test-only. Incoming payments, funded payouts, competition prizes, and affiliate payouts are
separate provider boundaries; this integration does not send payouts or withdraw/refund crypto.

Official contracts verified for this integration:

- [Create an invoice](https://plisio.net/documentation/endpoints/create-an-invoice)
- [Transactions](https://plisio.net/documentation/endpoints/transactions)
- [Transaction details](https://plisio.net/documentation/endpoints/transaction-details)
- [Supported cryptocurrencies](https://plisio.net/documentation/endpoints/crypto-coins)
- [Shop setup](https://plisio.net/documentation/getting-started/setting-shop)

## Runtime configuration

Secrets belong only in the API/worker secret manager. They must never be exposed through a
browser bundle, API response, audit payload, log, trace, error cause, or credential-bearing URL.

```dotenv
PAYMENT_PROVIDER=plisio
PLISIO_BASE_URL=https://api.plisio.net/api/v1
PLISIO_API_KEY=<secret-manager reference>
PLISIO_CALLBACK_URL=https://api.example.com/api/v1/webhooks/payments/plisio
PLISIO_SUCCESS_URL=https://trader.example.com/challenges/payment
PLISIO_FAILURE_URL=https://trader.example.com/challenges/payment
PLISIO_SOURCE_CURRENCY=USD
PLISIO_EXPIRE_MINUTES=60
# Optional. Values are Plisio psys_cid identifiers enabled for the shop.
PLISIO_ALLOWED_PSYS_CIDS=BTC,USDT_TRX
PLISIO_REQUEST_TIMEOUT_MS=10000

PAYMENT_RECONCILIATION_INTERVAL_MS=60000
PAYMENT_RECONCILIATION_BATCH_SIZE=25
PAYMENT_RECONCILIATION_STALE_SECONDS=120
PAYMENT_RECONCILIATION_CLAIM_TTL_SECONDS=300
PAYMENT_RECONCILIATION_MAX_ATTEMPTS=12
PAYMENT_RECONCILIATION_BASE_BACKOFF_SECONDS=60
```

Production rejects the mock provider, missing Plisio credentials, and non-HTTPS provider/callback/
redirect URLs. Plisio authenticates API requests with `api_key` in the query string. The adapter
therefore never retains the transport exception/cause or logs the outbound URL.

The adapter appends `json=true` to `PLISIO_CALLBACK_URL`; do not include or remove it manually to
change verification behavior. JSON mode is mandatory for the documented Node verification flow.

## Create-invoice contract

`POST /api/v1/challenge-checkouts/:checkoutId/payments` is an authenticated, CSRF-protected Trader
operation requiring an `Idempotency-Key`. The server creates the durable local payment before it
contacts Plisio and sends:

- `source_currency=USD`
- `source_amount` from the immutable checkout decimal snapshot
- `order_number` equal to the unique public Pipzora payment ID
- safe `order_name` and `description`
- callback URL with `json=true`
- Trader success/failure payment-status URLs
- configured expiry and optional allowed `psys_cid` values
- `return_existing=true`

The API stores `data.txn_id`, `data.invoice_url`, expiry, and safe normalized invoice metadata. A
repeated local request returns the existing payment; it does not create a second provider invoice.

If the create request fails before a response is authoritative (timeout, transport interruption,
HTTP 408/429/5xx), the payment becomes `CREATE_UNKNOWN`. Pipzora searches Plisio operations by the
immutable `order_number`. If found, it binds that transaction. If not yet visible, it leaves the
payment recoverable for the reconciliation worker and does not blindly create another invoice.
Definitive validation/authentication failures become `FAILED`.

## Callback authenticity and replay handling

Public callback endpoint:

```text
POST /api/v1/webhooks/payments/plisio?json=true
```

The endpoint is intentionally exempt from Trader authentication and browser CSRF only. It has a
bounded raw body, a provider-safe rate limit, and requires a valid Plisio signature.

Verification follows Plisio's documented Node JSON algorithm exactly:

1. Parse the unmodified raw JSON object.
2. Read and remove `verify_hash` without normalizing or sorting the remaining keys.
3. `JSON.stringify` that object in its received property order.
4. Calculate HMAC-SHA1 with `PLISIO_API_KEY`.
5. Check exact digest length and compare with `crypto.timingSafeEqual`.
6. Require `ipn_type=invoice`, then validate and normalize the provider fields.

An invalid callback records only a SHA-256 body fingerprint in security telemetry. It cannot mutate
a payment, order, reservation, inventory counter, or challenge. Exact deliveries are deduplicated
by `(provider, provider_event_id)` where the event ID is a deterministic verified-body fingerprint.
A legitimately updated event for the same transaction has a new fingerprint and is retained.

The provider observation transaction durably claims the callback before invoking fulfillment. Only
the first callback transition to `CONFIRMED` invokes fulfillment. If the process stops after that
commit, the durable `CONFIRMED` payment plus incomplete checkout is picked up by reconciliation.

## Status mapping

| Plisio status | Pipzora result | Fulfillment |
| --- | --- | --- |
| `new` | `AWAITING_PAYMENT` | no |
| `pending` | `DETECTED` | no |
| `pending internal` | `CONFIRMING` | no |
| `completed` | `CONFIRMED` | exactly-once fulfillment |
| `expired`, no funds | `EXPIRED` | no |
| `expired`, payment evidence | `MISMATCH_REVIEW` | no automatic action |
| `cancelled`, no funds | `EXPIRED` | no |
| `cancelled`, payment evidence | `MISMATCH_REVIEW` | no automatic action |
| `mismatch` | `MISMATCH_REVIEW` | no automatic action |
| `error`, no funds | `FAILED` | no |
| `error`, payment evidence | `MISMATCH_REVIEW` | no automatic action |
| `cancelled duplicate` | `CONFIRMING` while invoice family resolves | no |
| unknown status | `MISMATCH_REVIEW` | no automatic action |

States are monotonic. A late `completed` observation after local `EXPIRED` or `FAILED` becomes
`MISMATCH_REVIEW` with `LATE_PAYMENT`; it never provisions a challenge automatically.

## Amount and identity authority

For a completed payment, all of these must bind before confirmation:

- callback/operation `order_number` equals the public payment ID;
- source amount equals the immutable checkout USD amount using decimal arithmetic;
- source currency is USD;
- provider transaction is the root transaction or a recorded/linked family child;
- provider status is exactly `completed`.

Client redirects are navigation only. Neither the success nor failure URL can mark a payment paid,
failed, or expired. The client has no mark-paid route, and Admin has no mark-paid action.

## Currency switching and invoice families

The first `txn_id` remains the payment's root provider reference. Plisio parent, child, and switch
identifiers are stored in `payment_provider_invoices`; several provider transactions can belong to
one local payment/order. A switched child is accepted only when its `parent_id`, `switch_id`, or an
existing invoice-family row links it to that root. Cross-payment transaction reuse fails closed.

Reconciliation checks up to ten distinct child IDs from the root, prefers a `completed` child, and
otherwise prefers a live child over a `cancelled duplicate` root. All family members converge on the
same payment and exactly-once checkout fulfillment.

## Reconciliation and recovery

The worker calls the internal authenticated endpoint in bounded, non-overlapping batches. PostgreSQL
claims due rows with `FOR UPDATE SKIP LOCKED`, a claim UUID, and a claim TTL. Eligible work includes:

- `CREATE_UNKNOWN` payments, searched by order number;
- stale created/awaiting/detected/confirming payments;
- `CONFIRMED` payments whose checkout has not completed.

The claim remains authoritative until provider observation, fulfillment, callback finalization (when
applicable), and claim release succeed. A failure clears the claim through durable failure recording,
increments the attempt count, records a safe error code, and applies bounded exponential backoff.
Expired claims are recoverable after worker interruption. Provider polling and callbacks invoke the
same settlement service.

Operational response:

- Create timeout: inspect `CREATE_UNKNOWN`; never press/retry create blindly.
- Lost/delayed callback: run safe Admin reconcile or allow the worker to poll.
- Stuck pending: inspect provider status, invoice family, last provider contact, and retry schedule.
- Confirmed but incomplete checkout: use safe fulfillment retry; it rechecks payment authority.
- Signature failures: verify secret rotation and JSON mode; never bypass verification.
- Provider outage: new invoice creation may fail, but unrelated API features should remain available.

## Inventory, fulfillment, and late payments

An authoritative `completed` payment can fulfill only its linked checkout. Inventory reservation
consumption, checkout/order completion, challenge provisioning, affiliate recognition, and outbox
work share the authoritative transaction boundary. Uniqueness constraints and locks make replay and
callback/reconciliation races safe.

For bundle inventory, confirmation before the reservation expiry consumes the reservation. The
expiry instant itself is expired (`confirmedAt >= expiresAt`). After expiry, inventory remains
available and the paid checkout/payment enter `MANUAL_REVIEW` with `RESERVATION_EXPIRED`; there is no
automatic refund. An authorized Admin may explicitly allocate currently available inventory and
retry fulfillment with a recorded reason. Oversell remains prohibited.

## Strict no-refund scope

This integration collects incoming payments only. It has:

- no automatic refund;
- no Admin refund button or route;
- no partial/excess refund automation;
- no Plisio withdrawal call;
- no migration of funded, prize, affiliate, or other payout rails to Plisio.

Late, partial, mismatched, or cancelled-with-funds cases remain in review for an out-of-band owner
decision. A future refund/payout project requires a separately reviewed provider boundary.

## Admin, analytics, and health

Admin can filter/list Plisio and historical BTCPay rows, view a payment, invoice family, verified
callback observations, and reconciliation history, trigger reconciliation, keep a payment in manual
review, or safely retry fulfillment. Admin cannot mark paid or refund.

Operational analytics derive from real database facts: invoice status counts, create unknown/failure,
manual/late review, callback failures and redeliveries, switch-family use, reconciliation outcome and
backlog, settlement rate, and settlement duration. No production fake data is permitted.

Plisio dependency health is `HEALTHY` only with complete configuration, recent successful provider
evidence, and no blocking reconciliation failure/backlog. Configuration alone is `UNKNOWN`.

## Plisio dashboard production checklist

Configure these manually in the Plisio shop dashboard; never paste the secret into source control or
a ticket:

1. Site URL: the canonical public Trader origin, for example `https://trader.example.com`.
2. Secret Key: inject it into the API secret manager as `PLISIO_API_KEY`; do not expose it to web or
   Admin applications.
3. Status URL: `https://api.example.com/api/v1/webhooks/payments/plisio?json=true`.
4. Success URL: the canonical Trader payment-status route for the checkout.
5. Failed URL: the same authoritative payment-status route; it displays state but cannot mutate it.
6. Supported currencies: enable only business-approved currencies/networks and use their exact
   Plisio `psys_cid` values in `PLISIO_ALLOWED_PSYS_CIDS` if the API must restrict the hosted page.
7. Invoice expiration: 60 minutes, matching `PLISIO_EXPIRE_MINUTES`, unless Product approves another
   value and both sides change together.
8. Underpayment Allowed: `0%` / disabled. Do not alter the challenge price through tolerance.
9. Who Pays Commission: `Shop` (Pipzora) so the customer-facing challenge price remains stable.
   Changing this to customer-paid requires Product approval and checkout disclosure review.
10. Limit API access by Request IP: enable for the API service's stable production egress IP(s) after
    validating failover egress. This is merchant API restriction, not a callback-source allowlist.
11. White Label: optional and off for the base hosted-invoice integration.
12. High-risk business/account approval: `PLISIO MERCHANT / HIGH-RISK APPROVAL CONFIRMED = NO` until
    the owner has written confirmation from Plisio. This is a production launch gate.

After setup, validate from the production egress path: create one minimal non-destructive invoice,
record `txn_id`, open the hosted URL, look it up through transaction details/search, and send no funds.

## Cutover and rollback

Before enabling production:

1. Apply database migration `0030_plisio_payment_runtime.sql` and verify schema/indexes.
2. Inject Plisio settings and secret, configure the dashboard, and confirm static egress access.
3. Verify callback reachability, TLS, JSON signature fixture, status mapping, worker auth, and alerts.
4. Confirm historical `BTCPAY_SERVER` rows remain readable and active BTCPay calls/routes are absent.
5. Set `PAYMENT_PROVIDER=plisio`, deploy API/worker/web/Admin, and watch create/callback/reconciliation
   metrics and dependency health.

Do not rewrite historical provider identities or BTCPay invoice IDs. Historical rows are read-only;
there is no BTCPay adapter, configuration, webhook route, or new-invoice flow. If cutover must stop,
disable new checkout or roll back the release/configuration only after reconciling every Plisio
`CREATE_UNKNOWN` and nonterminal invoice. Never switch ambiguous attempts to another provider.
