ultrathink

# Phase 06 — Batch 3: Fraud & Compliance

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 05 is marked complete in `FIX_PROGRESS.md`.
**Needs `DECISIONS.md`:** #5 (payout rail), #7 (fraud policy), #8 (jurisdictions/age/KYC timing), #9 (legal), #11 (retention), #17 (sanctions vendor), #18 (linkage signals). Any finding whose decision is missing stays ⏸; do the rest.
**Skills to use if installed:** `legal:compliance-check`, `legal:legal-risk-assessment`, `operations:risk-assessment`, `postgres-patterns`; project ref `prop-venturas-risk-management`.
**Graphify:** required before touching payout, KYC, registration and checkout code.

**Don't give legal opinions.** Build the mechanisms and flag what a lawyer must review.

| ID | Done when |
|---|---|
| F-01 | `identity-linkage` module that links users by the signals allowed in #18: KYC identity (via a blind index once DB-02 lands; until then, normalised name + DOB), payout wallet, device id, IP/ASN, normalised email and phone.<br><br>It writes `risk_flags` (type, evidence JSON, score, status, reviewer), and auto-holds payouts when linked accounts exceed the #18 limit. A hold can only be released by an admin with the permission, and the release is audit-logged.<br><br>Admin risk view lists flags with their evidence. Tests on the seeded DB with planted linked clusters: every cluster is caught, and no false positives on the clean control set. |
| F-02 | Worker job that correlates fills across linked accounts (and optionally all accounts, same symbol, ±N seconds, opposite direction, similar size; thresholds from #7). Creates flags before payout approval, and the payout approval screen shows open flags.<br><br>Planted hedging and copy-trading scenarios from the tick harness are caught. Runtime on the 1M-trade seed is reported. |
| F-03 | Country blocklist from #8, enforced at signup, checkout and payout request (server-side, by KYC country + declared country + IP geo where available). Server-side age ≥ 18 (or #8 value) from KYC DOB. Sanctions/PEP screening behind a `SanctionsScreener` interface:<br>- vendor adapter if #17 names one<br>- otherwise a stub that **fails closed in `production`** (blocks payout approval with a clear admin message) and passes in local/test<br><br>Tests for each gate. |
| P-02 | Payout records rail, network/chain, destination (encrypted), tx hash/reference, amount and currency, and who marked it paid. "Mark paid" requires a tx reference. A reconciliation job compares against the provider/chain data source for the #5 rail (adapter interface plus the implementation if the rail is decided). A mismatch → alert + account flag + payout status `RECONCILIATION_MISMATCH`. Tests with mocked chain data. |
| L-03 | `policy_documents` (type, version, content hash, published_at, effective_at) and `policy_acceptances` (user, document, version, hash, timestamp, IP, UA). Register and checkout record acceptances of the current versions. If #9 says so, a new version forces re-acceptance on next login. The existing `*_accepted_at` columns are backfilled as version `legacy-unversioned`. Tests. |
| L-02 | DSAR export: an authenticated trader request → async job → encrypted ZIP of all their personal data (profile, KYC metadata, orders, accounts, trades, payouts, tickets, acceptances), with an expiring link and audit log.<br><br>Erasure/anonymisation: an admin-approved workflow that anonymises PII but **keeps financial and ledger records** for the #11 retention period (pseudonymised), deletes KYC files after their retention, and is audit-logged.<br><br>Retention schedule doc. Tests prove the ledger stays intact after erasure. |
| L-01 | **This can't be fixed in code.** Wire the Terms / Refund / Payout / Risk Disclosure / Privacy pages to `policy_documents` (render the current version, keep history). Content stays marked `DRAFT — REQUIRES LEGAL REVIEW`; don't write final legal terms.<br><br>Create `LEGAL_REVIEW.md` (using the legal skills): what counsel must review — DPDP Act 2023, GDPR if EU users, "simulated trading / evaluation, not investment or deposit" wording across marketing and app, refund policy, payout terms, governing law/jurisdiction (#9), restricted countries (#8), KYC/AML obligations, consumer-protection wording, and every place in the UI that makes a promise about payouts.<br><br>Status stays ⏸ until I confirm counsel signed off. |

## Done when
- [ ] Every non-blocked row is ✅.
- [ ] `LEGAL_REVIEW.md` committed.
- [ ] Planted fraud scenarios caught.
- [ ] Full suite green.

End-of-phase protocol. In the report, list exactly what I must get from a lawyer and which vendors I must pick. Next: `07-batch4-engine.md`.
