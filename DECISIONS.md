# Prop Venturas Founder Decisions

Answers are recorded **verbatim** from the founder. Claude writes here only to record answers.
`(default)` marks the common industry default. `(documented)` marks the rule already in `docs/01-product` / `docs/07-commerce`, which is founder-approved and is kept unless the founder changes it.

---

## D-01 Daily drawdown basis

Spec: daily reference = closed balance at 00:00 UTC; live check uses executable equity; floating P&L at midnight never moves the reference (`docs/01-product/evaluation-rules.md`).

- a) Keep the closed-balance reference (documented)
- b) `max(balance, equity)` at 00:00 UTC (default at many firms)
- c) Equity at 00:00 UTC

Blocks: FI-01 (scheduled daily-reference worker design)
Answer (2026-10-23): "max(balance, equity)". Scope follow-up: "All dev accounts too".

## D-02 Reset timezone / broker time

Evaluation uses UTC. Production requires `BROKER_TIME_ZONE` (`packages/config/src/server.ts:349`).

- a) Evaluation stays UTC; Friday-close/session logic uses broker time; `BROKER_TIME_ZONE` = ______
- b) Everything UTC (`BROKER_TIME_ZONE=UTC`)
- c) Everything broker time (e.g. EET/EEST, "New York close", default for MT-style brokers)

Blocks: FI-01, Phase 11 config
Answer (2026-10-23): "All UTC (Recommended)".

## D-03 Trailing maximum drawdown

Spec: high-water on closed balance, **no lock** at starting balance; intraday equity peaks do not count.

- a) Keep: closed-balance high-water, no lock (documented)
- b) Lock trailing floor at starting balance once reached (default)
- c) Count intraday equity peaks

Blocks: FI-01, Phase 07 rule-boundary tests
Answer (2026-10-23): "Keep, no lock (Recommended)".

## D-04 Breach vs. qualification tie

Documented as unresolved: breach and target reached in the same tick/settlement.

- a) Breach wins (fail-closed) (default)
- b) Qualification wins
- c) Order by exact event timestamp; equal timestamps → breach wins

Blocks: FI-02
Answer (2026-10-23): "Breach wins (Recommended)".

## D-05 Payout governance (rail, limits, evidence)

Today: `PAYOUTS_MANAGE` approves; one SUPER_ADMIN can mark processing and record paid. Assets BTC/USDT; transfer is manual; paid = operator-typed reference.

- Rail: a) manual from a firm hot wallet (default for early stage) · b) custodial payout API (e.g. Fireblocks/BitGo/exchange) · c) other ______
- Chains: USDT on ______ (TRC20 / ERC20 / BEP20 / Polygon …); BTC mainnet yes/no
- Max payout per cycle per account: ______ (or none)
- "Paid" evidence: tx hash + chain + amount, auto-checked against a block explorer / provider (default) vs. operator entry only

Blocks: P-01, P-02
Answer (2026-10-23): Rail: "Manual from firm wallet (Recommended)". Chains: "USDT TRC20 (Tron), USDT ERC20 (Ethereum), USDT BEP20 (BSC)". BTC: "Keep BTC too". Max per cycle: "No cap (Recommended)".

## D-06 Profit split tiers

Documented: 50/60/70/80/90/100% trader share, advanced only by PAID count **per funded account**; rejected/cancelled never advance.

- a) Keep as documented (documented)
- b) Count PAID payouts per user across all funded accounts
- c) Other ______

Blocks: none open (confirms existing rule; protects P-01/P-02 work from changing it)
Answer (2026-10-23): First answer: "Keep as documented (Recommended)". Superseded by: "bro one thing payout starts from 60 percentage to 100". Sequence: "60/70/80/90/100". Scope: "All dev accounts too".

## D-07 Fraud policy

Note: evaluation currently **allows** EA/bots, scalping, copy trading and news trading; funded **disallows** EA/bots.

- Hedging across your own accounts: a) banned (default) · b) allowed
- Hedging / opposite trades with other users (group trading): a) banned (default) · b) allowed
- Copy trading between different people's accounts: a) banned (default) · b) allowed (as currently captured)
- HFT / tick-scalping / latency arbitrage definition: ______ (e.g. hold time < N seconds on > X% of trades)
- Penalty on detection: a) hold payout + manual review (default) · b) auto-fail · c) warn only

Blocks: F-01, F-02
Answer (2026-10-23): Own-account hedging: "Banned (Recommended)". Cross-person: "Ban cross-person (Recommended)". Penalty: "Hold payout + manual review (Recommended)".

## D-08 Restricted jurisdictions, age, KYC timing

- Blocked countries: a) OFAC/UN/EU sanctioned + FATF black list (default) · b) a) plus US/other ______ · c) custom list ______
- Minimum age: a) 18 (default) · b) 21
- KYC timing: a) before first payout (documented today: before funding/payout) (default) · b) before purchase
- Where enforced: signup + checkout + payout (default)

Blocks: F-03
Answer (2026-10-23): Countries: "Above + USA". Minimum age: "18 (Recommended)". KYC timing: "Before funding/payout (Recommended)".

## D-09 Legal terms (needs counsel)

- When will final Terms / Refund (no-refund) / Payout terms exist? ______
- Governing law / jurisdiction: ______
- Re-collect acceptance on every material version change: a) yes, block use until accepted (default) · b) notify only

Blocks: L-01, L-03
Answer (2026-10-23): Status: "I'll write them myself". Governing law: "Offshore entity" (entity/jurisdiction not named yet). Re-acceptance: "Yes, block until accepted (Recommended)".

## D-10 Staging

- Will staging ever hold real user data? a) never, synthetic only (default) · b) yes
- Public demo with mock payments? a) no (default) · b) yes, isolated from real data

Blocks: S-01, S-03, S-09, DV-03 (see also D-19)
Answer (2026-10-23): "Synthetic only, no demo (Recommended)".

## D-11 Data retention

- KYC documents after account closure: ______ (default: 5 years, AML-style)
- Trading records and ledger: ______ (default: 7 years; ledger is anonymised on erasure, never deleted)
- Erasure requests: a) anonymise PII, keep financial records for the retention period (default) · b) full delete where legal

Blocks: L-02, DB-02, D-01 (backup retention)
Answer (2026-10-23): "KYC 5y, ledger 7y, anonymise (Recommended)".

## D-12 Engine availability target

- Acceptable trading downtime per deploy: a) < 30 s · b) < 5 min (default for early stage) · c) maintenance window OK
- Acceptable downtime per unplanned incident: ______

Blocks: R-01 (with D-14)
Answer (2026-10-23): "< 5 minutes (Recommended)".

## D-13 Payout four-eyes

- Dual-approval threshold: a) every payout needs 2 different admins (default) · b) only above $______
- May the reviewing admin also approve? a) no (default) · b) yes
- May the approver also mark paid? a) no, must be a different admin (default) · b) yes

Blocks: P-01
Answer (2026-10-23): Threshold: "no isseue i am the only admin". Separation: "only single admin and thats me no other has admin". Compensating controls: "none".

## D-14 Engine HA

- a) Build active/standby now (DB ownership lease + fast takeover)
- b) Launch on SINGLE with supervised fast restart as an **accepted risk** (default for early stage)

Blocks: R-01
Answer (2026-10-23): "SINGLE + accepted risk (Recommended)".

## D-15 Error tracking and metrics stack

- Errors: a) Sentry SaaS (free tier to start) (default) · b) self-hosted GlitchTip
- Metrics: a) Prometheus + Grafana self-hosted (default) · b) Grafana Cloud / other SaaS

Blocks: O-01
Answer (2026-10-23): Errors: "Sentry SaaS free tier (Recommended)". Metrics: "Prometheus+Grafana self-host (Recommended)".

## D-16 Deployment target

- Hosting: a) single VPS (Hetzner/DigitalOcean) with Docker Compose (default early stage) · b) cloud VMs (AWS/GCP) · c) Kubernetes
- PostgreSQL: a) managed with PITR (default) · b) self-hosted
- Redis: a) managed · b) self-hosted container (default)

Blocks: DV-01 details, D-01, Phase 11
Answer (2026-10-23): Hosting: "Single VPS + Compose (Recommended)". DB: "Managed PG, self-host Redis (Recommended)".

## D-17 Sanctions screening vendor

- a) Stub that fails closed (blocks payouts until a vendor is wired) (default for now)
- b) Vendor: ______ (e.g. ComplyAdvantage, Sumsub, Chainalysis for wallets)

Blocks: F-03
Answer (2026-10-23): "its me we screen kyc we are the kyc approveres andr rejectors".

## D-18 Multi-accounting

- Max funded/evaluation accounts per person: ______ (default: unlimited evaluations, cap on total funded capital e.g. $______)
- Linkage signals allowed: KYC identity · payout wallet · device id · IP/ASN (default: all four)

Blocks: F-01, F-02
Answer (2026-10-23): "10 its in documnet already and max funded is 2 million cap". Clarified: "10 per checkout + $2M".

## D-19 Staging data policy

- a) Synthetic only (default)
- b) Anonymised copies of production

Blocks: DV-03
Answer (2026-10-23): "Synthetic only, no demo (Recommended)" (answered together with D-10).

## D-20 Coverage threshold

- a) 85% lines + branches for money/payout/risk/auth modules (default)
- b) Other: ______

Blocks: T-02
Answer (2026-10-23): "85% lines + branches (Recommended)".

## D-21 Phase 02 JWT / privilege-escalation pen-tests

Context: writing the token-tampering test file was stopped by the assistant's safety classifier during Phase 02.

Answer (2026-10-23): "skip the jwt part".
Commit/merge authorization (2026-10-23): "u can commit and make the main clean and merge it into main no ahead and behing u cann commint and merge evrything inculindh the files and images all".

## D-22 Phase 03 start vs Phase 02 completion

Context: Phase 03 preconditions not met (Phase 02 seed, perf, Engine tick wiring, regression guards, milestone run open; GitHub Actions jobs not starting due to account billing).

Answer (2026-10-23): "Finish Phase 02 first".

## D-23 P-01 payout four-eyes (follow-up to D-13)

Context: Phase 03 P-01 requires requester ≠ approver ≠ payer enforced in the database plus 2 approvers above a threshold; D-13 said single admin, no compensating controls.

Answer (2026-10-23): "SEE THERE CAN BE MULTIOLE EMAIL ID AND PASSWORD FOR ADMIN BUT ALLL HAVE THE SAME CONTROL".
Follow-up: Separation: "Yes, separate accounts (Recommended)" (DB enforces reviewer, approver and payer are different admin accounts; all admins keep the same permissions). Dual-approval threshold: "Never".

## D-24 S-07 global edge rate limit

Context: Phase 03 S-07 asks for a global Caddy rate limit; standard Caddy needs the third-party caddy-ratelimit module (custom image) for that.

Answer (2026-10-23): "Use Cloudflare at deploy" (put the site behind Cloudflare and use its rate limiting at deploy time; in the repo only the API limits are added now).

## D-25 L-04 license

- a) Proprietary — all rights reserved (default) · b) Source-available (BSL 1.1) · c) MIT

Blocks: L-04
Answer (2026-10-24): "Proprietary (Recommended)".

## D-26 Phase 05 commit authorization

Answer (2026-10-24): "Yes, commit + push" (one commit per finding after its tests pass, push at the end so `main` is 0 ahead / 0 behind, as in Phases 03/04).

## D-27 D-01 backup retention and recovery targets

- Standard: 7 daily + 4 weekly + 12 monthly encrypted dumps; RPO ≤ 5 min database (managed PostgreSQL PITR), ≤ 24 h KYC files; RTO ≤ 4 h (default)
- Lean: 14 daily; RPO ≤ 5 min database, ≤ 24 h KYC files; RTO ≤ 8 h
- Strict: 30 daily + 12 weekly + 24 monthly; KYC files every 6 h; RTO ≤ 2 h

Blocks: D-01
Answer (2026-10-24): "Standard (Recommended)".

## D-28 Phase 05 HIGH DoS fixes younger than the DV-06 seven-day cooldown

- a) Exempt exact versions: `body-parser@2.4.0` and `multer@2.5.0` in `minimumReleaseAgeExclude`, pinned by override, `trustPolicy: no-downgrade` still enforced; remove the exemption after 2026-10-29 (default) · b) Wait until 2026-10-29

Answer (2026-10-25): "Exempt exact versions (Recommended)".

## D-29 zod 3 → 4 in `packages/config`, `packages/contracts`, `packages/providers` (CVE-2023-54404, fixed only in 4.6.6)

- a) Migrate now; also closes DB-04 (default) · b) Bump API only, defer zod 3 to Phase 08

Answer (2026-10-25): "Migrate now (Recommended)".

## D-30 Alert notification destination (O-01)

- a) Telegram via Alertmanager (default) · b) Email via Resend SMTP · c) Telegram + email · d) Slack or Discord

Answer (2026-10-25): "Telegram (Recommended)".

## D-31 Starting alert thresholds (`ops/alerts.yml`)

- a) Keep: 5xx > 5 % for 5 min, API p95 > 1 s for 10 min, outbox job waiting > 15 min, > 3 payment reconciliation failures in 24 h, payout stuck APPROVED/PROCESSING > 24 h, Engine not ready 5 min, worker heartbeat stale 2 min, no backup in 26 h, target down 3 min (default) · b) Stricter on money · c) Looser

Answer (2026-10-25): "Keep these (Recommended)".

## D-32 Sentry error tracking on the public marketing site

- a) No: remove the marketing wiring and restore its stricter isolation (default) · b) Yes, errors only

Answer (2026-10-25): "No (Recommended)".

## D-33 G-02 erasure vs immutable audit records

- a) Controlled anonymise: one database function is the only permitted change; it blanks an erased person's free text, keeps action/actor/time and records its own audit event; counsel confirms (default) · b) Crypto-shredding · c) No free text in audit · d) Keep fully immutable

Answer (2026-10-25): "Controlled anonymise (Recommended)".

## D-34 DV-09 rollback with an older migration job

- a) Keep the rehearsed runbook command `up -d --no-deps --no-build api engine worker edge` (default) · b) Add a rollback mode to the migration runner

Answer (2026-10-25): "Keep runbook command (Recommended)".

## D-35 DV-11 replace deprecated prom-client with @prometheus-io/client

- a) Approve, swap in Phase 08 (default) · b) Keep prom-client for now

Answer (2026-10-25): "Approve, swap in Phase 08 (Recommended)".

## D-36 SECURITY.md response targets and safe harbour (L-04)

- a) Standard defaults: acknowledge within 3 business days, first assessment within 10, coordinated disclosure after 90 days or when a fix ships, good-faith safe harbour pending legal review (default) · b) Faster targets · c) Leave for the lawyer

Answer (2026-10-25): "Standard defaults (Recommended)". Contact address not given yet: stays a placeholder.
