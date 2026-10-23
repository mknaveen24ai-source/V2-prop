# Payout requests and settlement

**Status:** source-backed Universal funded and competition-prize requests, Admin transitions and paid-evidence recording. External outgoing transfer operation is **NOT VERIFIED**. [Incoming Plisio invoices](plisio-integration.md) do not send these payouts.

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

## Paid recording and external transfer limits

The paid endpoint accepts operator-supplied provider, reference, provider idempotency key and asset quantity. The service records `CONFIRMED` transfer evidence, checks the PAID-count snapshot/tier, writes ledger/status/outbox records, subtracts **approved gross** from trading balance/equity without reducing principal, clears the reservation and unlocks payout-locked funding/trading. Ledger entries distinguish trader net payable from firm share. Before completion it revalidates zero open/closing positions and working orders, zero margin/floating P&L, equity equal to balance, protected principal and post-debit equity strictly above original funded size × 0.98. Current day authority must remain OPEN when the account is reopened. The funded original baseline/static floor stays unchanged; there is no funded daily-floor adjustment.

This is an audited manual evidence workflow: no outgoing provider adapter is invoked and this command does not independently query a chain/provider to authenticate the supplied reference. A durable reference/status is not proof that funds were actually delivered. Real transfer execution, independent reconciliation, production wallet custody and operational controls remain release obligations.

Funded static-only risk, 30-day fully-closed-trade inactivity and Universal bot restrictions are documented in [funded rules](../01-product/funded-rules.md). Evaluation bots are a separate captured permission. Historical modes must retain their own risk/split/reset rules.

Read [payout schema](../../packages/database/src/schema/payouts/), [funded snapshot](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts) and [ledger](../04-backend/ledger-model.md). DOCS-002 requested no payout and ran no database/real-money payout flow; executed checks and NOT RUN gates are in the [handoff](../10-reference/docs-002-implementation-report.md).
