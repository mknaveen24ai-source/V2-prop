# Payout requests and settlement

**Status:** source-backed Universal funded and competition-prize requests, Admin transitions, paid-evidence recording and on-chain reconciliation of recorded transfers (checked against mocked chain data only). External outgoing transfer operation is **NOT VERIFIED**. [Incoming Plisio invoices](plisio-integration.md) do not send these payouts.

## Mode selection and authority

The current [PayoutsModule](../../apps/api/src/modules/payouts/payouts.module.ts) wires [Universal](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts) and [competition-prize](../../apps/api/src/modules/payouts/infrastructure/drizzle-competition-prize-payout-service.ts) services to the HTTP controllers. Universal requests require `fundedMode=UNIVERSAL`; historical policy helpers do not silently change that route's mode.

| Contract               | Source policy                                                                                                                                | Applicability                                                                                                                                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| UNIVERSAL              | Seven-day activation-anchored cycles; trader 50% → 60% → 70% → 80% → 90% → 100%; minimum eligible/requested gross 2% of original funded size | Current Universal funded service and captured Universal snapshot.                                                                                                                                                              |
| NON_SCALING            | Trader 100%, firm 0%; minimum eligible/requested gross $50; cooldown null                                                                    | Separate [payout policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts) and [non-scaling policy](../../apps/api/src/modules/funded/domain/non-scaling-policy.ts). Do not describe as the Universal HTTP workflow. |
| Historical SCALING     | Locked qualifying-cycle amount; 2% scaling target; trader/firm 50%/50% at levels 0–4, 90%/10% at level 5; maximum five approved doublings    | [Scaling policy](../../apps/api/src/modules/funded/domain/scaling-policy.ts) and historical funded records/reviews. Preserve captured baselines/generations/cycles; no invented Universal weekly schedule.                     |
| Competition cash prize | Separate eligibility, KYC/request and Admin paid-evidence workflow                                                                           | Competition-prize service; not funded profit or incoming checkout settlement.                                                                                                                                                  |

## Universal cycle, gross and net amounts

For activation time `A` and the count `n` of `FUNDED_UNIVERSAL` payouts already **PAID** on that funded account:

- Cycle starts at `A + n × 7 days`; eligibility opens inclusively at `A + (n + 1) × 7 days`.
- The first eligibility is exactly seven days after activation. Later dates remain anchored to activation, even when an earlier transfer is paid late. There is no mandatory seven-day wait from the actual last payment.
- Counts 0, 1, 2, 3, 4 and 5+ select 50%, 60%, 70%, 80%, 90% and 100% trader share respectively. Rejected/cancelled requests do not advance this count or tier.
- Eligible gross is `max(settled trading balance − original starting balance, 0)`, normalized to eight decimals. Floating equity/profit and an evaluation target do not define payout availability.
- Both eligible gross and requested gross must be at least `funded_accounts.original_funded_size × 2 / 100`, and requested gross cannot exceed eligible gross. The API returns `minimumGrossAmount` and `minimumMet`; request-time enforcement reads the same original amount under the account lock. This is a gross threshold.
- Trader net = requested gross × captured trader percentage / 100, rounded to eight places; firm share = requested gross − rounded trader net, ensuring exact eight-place reconciliation. A 100% tier writes no zero firm-share ledger entry.

Example: with $5,000 original funded size and $5,100 settled balance, an eligible first $100 gross request snapshots $50 trader net and $50 firm share. Below $100 eligible or requested gross is denied. The six size minimums are $100/$200/$500/$1,000/$2,000/$4,000. Principal is never eligible profit.

The [policy tests](../../apps/api/src/modules/payouts/domain/payout-policy.test.ts) explicitly cover tier progression, exact first boundary, activation anchoring after a late payout, amount snapshots, minimum and exposure/pending-order denial. Coverage presence is separate from executed results.

## Submission requirements and lock

Submission rereads and locks funded/trading authority and checks ownership, ACTIVE Universal funded status, approved KYC linked to its source challenge, zero OPEN/CLOSING positions, zero PENDING/ACCEPTED/TRIGGERED orders, no active payout, password re-entry and the cycle/amount policy. The read-only eligibility projection is advisory; request-time durable checks decide acceptance.

The destination confirms asset (`BTC` or `USDT`), normalized network and matching wallet strings; destination data is captured and AES-256-GCM encrypted server-side. A syntactic wallet/network check is not proof that a remote transfer will succeed on that chain.

The request snapshots policy/tier/profit/cycle/destination and replay fingerprint, changes funded state to `PAYOUT_LOCKED`, locks an ACTIVE trading account with `PAYOUT_ACTIVE`, writes status/outbox evidence and returns `REQUESTED`. Same-key replay must match the captured request and user. There is no provider send call in submission.

## Current Universal transitions

| Action          | Allowed current state                 | Result / effect                                                                                                                         |
| --------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| START_REVIEW    | REQUESTED                             | UNDER_REVIEW.                                                                                                                           |
| APPROVE         | UNDER_REVIEW                          | APPROVED with approved gross equal to requested gross.                                                                                  |
| REJECT          | UNDER_REVIEW                          | REJECTED, `REJECT_KEEP`, zero forfeiture; release payout account lock.                                                                  |
| CANCEL          | REQUESTED, UNDER_REVIEW, APPROVED     | CANCELLED, zero forfeiture; release payout account lock.                                                                                |
| MARK_PROCESSING | APPROVED                              | PROCESSING; selected privileged/reauth gate.                                                                                            |
| Paid evidence   | PROCESSING, matching expected version | PAID after transactional evidence/accounting checks. Matching already-PAID transfer evidence is replayable; conflicting evidence fails. |

Transitions use expected versions and reason/status/review/outbox records. [Admin routes](../../apps/api/src/modules/payouts/presentation/payout-api.controller.ts) require `PAYOUTS_MANAGE` and CSRF; MARK_PROCESSING additionally requires SUPER_ADMIN and `PAYOUT_PROVIDER_SEND` reauthentication, while paid recording requires SUPER_ADMIN and `PAYOUT_MARK_PAID` reauthentication.

**Separation of duties (P-01, founder decision D-23):** the Admin accounts that review (START_REVIEW), approve (APPROVE) and pay (MARK_PROCESSING and paid recording) one payout must be different. All Admin accounts keep the same permissions, and there is no dual-approval threshold. The service returns `PAYOUT_SEPARATION_OF_DUTIES_PERMISSION_DENIED` (403). [Migration 0050](../../packages/database/src/migrations/0050_payout_separation_of_duties.sql) enforces the same rule in PostgreSQL for Universal and competition-prize payouts, whichever SQL path writes them. `payout_status_events` is append-only (UPDATE and DELETE raise `PAYOUT_STATUS_EVENTS_IMMUTABLE`): the events are the duty evidence, so editing an actor would bypass the rule. Corrections and retention work append, never edit.

Before applying migration 0050 to a database that already has payouts in flight (for example a restored pre-0050 backup), list the payouts that it would stop from being approved or paid: reviewer equal to approver, approver or reviewer equal to the processor/payer, or a duty event without an admin account.

```sql
SELECT p.id, p.status
  FROM payout_requests p
 WHERE p.status IN ('UNDER_REVIEW', 'APPROVED', 'PROCESSING')
   AND (EXISTS (SELECT 1 FROM payout_status_events e
                 WHERE e.payout_id = p.id
                   AND e.to_status IN ('UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID')
                   AND (e.actor_type <> 'ADMIN' OR e.actor_id IS NULL
                        OR NOT EXISTS (SELECT 1 FROM admin_identities a WHERE a.id = e.actor_id)))
        OR EXISTS (SELECT 1 FROM payout_status_events r
                     JOIN payout_status_events d ON d.payout_id = r.payout_id AND d.actor_id = r.actor_id
                    WHERE r.payout_id = p.id AND r.to_status = 'UNDER_REVIEW'
                      AND d.to_status IN ('APPROVED', 'PROCESSING', 'PAID'))
        OR EXISTS (SELECT 1 FROM payout_status_events a
                     JOIN payout_status_events d ON d.payout_id = a.payout_id AND d.actor_id = a.actor_id
                    WHERE a.payout_id = p.id AND a.to_status = 'APPROVED'
                      AND d.to_status IN ('PROCESSING', 'PAID')));
```

A listed payout can still be rejected or cancelled (those states are not duty checks); the trader then requests again and three different Admin accounts handle the new request.

Generic domain helpers also model reduced approvals and `REJECT_FORFEIT`. **The current Universal service does not expose those choices:** its approval is exact and rejection keeps profit. Do not document every helper or historical schema option as a reachable Universal Admin action.

## Compliance gates (F-03)

Funded and prize payouts pass the same checks at two points, both inside the payout's locked transaction ([`ComplianceGates`](../../apps/api/src/modules/compliance/infrastructure/compliance-gates.ts)):

- **Request**: the profile country, the latest KYC submission, the approved case's submission and the IP country (when a source exists) must not be restricted, the applicant must be at least 18 from the decrypted date of birth, and the approved case must have a submission (`COMPLIANCE_KYC_EVIDENCE_MISSING` otherwise).
- **Release**, before APPROVE, MARK_PROCESSING and PAID (after the risk-flag hold): the same country and age checks, then sanctions/PEP screening. In `manual` mode the latest recorded screening of the covering KYC case must be a no-match; the `stub` adapter refuses release outside local and test with `SANCTIONS_SCREENING_NOT_CONFIGURED`.

Review decisions that stop money leaving (START_REVIEW, REJECT, CANCEL) are never blocked. Details, error codes and the existing-approvals caveat are in [compliance gates](../04-backend/compliance-kyc.md#compliance-gates-f-03).

## Paid recording and external transfer limits

The paid endpoint accepts operator-supplied provider, reference, provider idempotency key and asset quantity. The service records `CONFIRMED` transfer evidence, checks the PAID-count snapshot/tier, writes ledger/status/outbox records, subtracts **approved gross** from trading balance/equity without reducing principal, clears the reservation and unlocks payout-locked funding/trading. Ledger entries distinguish trader net payable from firm share. Before completion it revalidates zero open/closing positions and working orders, zero margin/floating P&L, equity equal to balance, protected principal and post-debit equity strictly above original funded size × 0.98. Current day authority must remain OPEN when the account is reopened. The funded original baseline/static floor stays unchanged; there is no funded daily-floor adjustment.

This is an audited manual evidence workflow: no outgoing provider adapter is invoked and marking a payout paid does not itself query a chain. The transaction reference is checked for shape here and compared with public chain data afterwards by the [reconciliation job](#on-chain-reconciliation-p-02). A durable reference/status is not proof that funds were actually delivered until that check reports `MATCHED`. Real transfer execution, production wallet custody and operational controls remain release obligations.

### Rail, tx reference and amount (P-02, D-05, D-48)

Funds leave by a **manual transfer from the firm wallet** (`provider` must be `MANUAL_FIRM_WALLET`, otherwise `PAYOUT_RAIL_UNKNOWN`), as **BTC on Bitcoin mainnet** or **USDT on Tron (TRC20), Ethereum (ERC20) or BNB Smart Chain (BEP20)**; there is no per-cycle cap. The request stores the canonical network (`BITCOIN_MAINNET`, `TRON_TRC20`, `ETHEREUM_ERC20`, `BSC_BEP20`); aliases such as `TRC20` or `bsc` are normalised and any other asset/network pair is refused with `PAYOUT_NETWORK_UNSUPPORTED`. The destination stays encrypted on the payout; the transfer record stores who marked it paid (`marked_paid_by_admin_id`), the network, the asset quantity and the reference.

"Mark paid" requires a transaction reference of the network's shape (`PAYOUT_TX_REFERENCE_INVALID` otherwise): 64 hex characters for Bitcoin and Tron, `0x` + 64 hex for Ethereum and BSC, stored lower-case. The quantity must be the amount that is on chain:

- **USDT** (D-48, D-53): the payout's trader net (1 USDT = 1 USD, the firm pays the network fee) **rounded up to the token's decimals**, otherwise `PAYOUT_ASSET_QUANTITY_MISMATCH`. The net has 8 decimals, USDT on Tron (TRC20) and Ethereum (ERC20) has 6, so for example a net of `123.45678901` must be sent and recorded as `123.456790` (the unrounded `123.456789` and `123.45678901` are refused); BEP20 has 18 decimals and is not rounded. The firm pays the dust (at most 0.000001 USDT). The rounding applies to the transfer only: `trader_net_amount`, the payout and every ledger entry keep the net. Decimal arithmetic, rounding away from zero, no floating point. A BTC/USD rate is refused for USDT (`PAYOUT_BTC_RATE_NOT_APPLICABLE`). The Admin mark-paid form prefills this amount.
- **BTC**: the admin records the BTC quantity and the BTC/USD rate used (`PAYOUT_BTC_RATE_REQUIRED` without it). The chain must show that BTC quantity; the rate is audit evidence stored on the transfer (`btc_usd_rate`) and is not recomputed.

**One transaction, one payout (review M-2).** A transaction reference already recorded for another payout on the same network is refused (`PAYOUT_TX_REFERENCE_ALREADY_USED`), case-insensitively, both at "mark paid" and when an admin corrects a reference. The unique index `payout_provider_transfers_network_reference_unique` (network plus lower-cased reference, migration 0055) enforces it for any writer. Network is part of the key because transaction hashes are unique per chain, not across chains. The cost is deliberate: a batched transaction that pays several payouts cannot be recorded against more than one of them, and each payout needs its own transfer.

### On-chain reconciliation (P-02)

The Worker triggers `POST /internal/payouts/reconcile` every `PAYOUT_RECONCILIATION_INTERVAL_MS`; the API (which holds the destination cipher) claims due `PAID` transfers with a lease, reads the transaction from a free public source (D-45: mempool.space, TronGrid, public Ethereum/BSC JSON-RPC; URLs and optional keys in `.env`, see [environment variables](../03-development/environment-variables.md)) and compares it with the record. **The mocked-chain tests are the only verification so far: nothing here has been run against a live endpoint, the default endpoints must be confirmed before the first production payout, and the USDT contract decimals (6, 6 and 18) should be confirmed once with `decimals()`.** The contract addresses are in [`payout-rail.ts`](../../apps/api/src/modules/payouts/domain/payout-rail.ts).

| Result (`payout_provider_transfers.reconciliation_status`) | Meaning |
| ---------------------------------------------------------- | ------- |
| `PENDING` | Not checked yet, or the transaction is unknown/not confirmed enough and still inside `PAYOUT_RECONCILIATION_GRACE_SECONDS` (default 24 h from marking paid or the last resolution). |
| `SOURCE_UNAVAILABLE` | The data source failed (timeout, HTTP error, malformed answer). Never a verdict; retried with exponential backoff. Alert `PayoutChainSourceUnavailable` after 2 h. |
| `MATCHED` | Transaction succeeded, token contract (USDT) and recipient match, an output/transfer carries exactly the expected quantity (USDT: the net rounded up to the token's decimals, derived from the payout; BTC: the recorded quantity), the transaction was produced no earlier than the payout's approval (with a two-hour allowance for block timestamps, which can trail real time on Bitcoin), the sender is the configured firm wallet when `PAYOUT_FIRM_WALLET_*` is set, and the required confirmations are reached. Final. |
| `RECONCILIATION_MISMATCH` | The chain contradicts the record (reason in the evidence: `AMOUNT_MISMATCH`, `RECIPIENT_MISMATCH`, `TOKEN_CONTRACT_MISMATCH`, `TX_FAILED`, `SENDER_NOT_FIRM_WALLET`, `DESTINATION_UNPARSEABLE`, `TX_PREDATES_PAYOUT`), or the transaction was not found / not confirmed after the grace period (`TX_NOT_FOUND`, `UNCONFIRMED_AFTER_GRACE`). Final. |

**A mismatch never changes the payout (D-44).** The payout stays `PAID`, so tier and cycle counting and the ledger are untouched. The reconciliation status is shown separately in Admin, and a mismatch also (1) records an OPEN `PAYOUT_RECONCILIATION_MISMATCH` risk flag that holds payouts for that user, so the user's **next** payout cannot be approved, moved to processing or marked paid until an admin with `RISK_FLAGS_REVIEW` reviews the flag (`PAYOUT_RISK_FLAG_HOLD`), and (2) raises the `PayoutReconciliationMismatch` alert, which clears once the flag is reviewed. The flag evidence holds ids, the reason, quantities and a truncated reference, never a wallet.

A final result changes only through `POST /admin/payouts/:payoutId/reconciliation/resolve` (SUPER_ADMIN, `PAYOUTS_MANAGE`, `PAYOUT_MARK_PAID` reauthentication, reason 20 to 4000 characters), which is audited and appends a row to `payout_reconciliation_resolutions`. It never records an outcome: `REQUEUE` or `CORRECT_REFERENCE` (a new valid reference) sends the transfer back to `PENDING` with a restarted grace period so the chain decides again. Migration 0055 enforces this in PostgreSQL: transfer facts never change, and a final result is rewritten only inside a transaction that holds such a resolution.

Funded static-only risk, 30-day fully-closed-trade inactivity and Universal bot restrictions are documented in [funded rules](../01-product/funded-rules.md). Evaluation bots are a separate captured permission. Historical modes must retain their own risk/split/reset rules.

Read [payout schema](../../packages/database/src/schema/payouts/), [funded snapshot](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts) and [ledger](../04-backend/ledger-model.md). DOCS-002 requested no payout and ran no database/real-money payout flow; executed checks and NOT RUN gates are in the [handoff](../10-reference/docs-002-implementation-report.md).
