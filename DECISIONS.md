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

## D-37 F-01 linkage signals (follow-up to D-18)

- KYC identity (normalised name + DOB) · payout wallet · device id + IP/ASN · normalised email + phone

Answer (2026-10-25): "KYC identity, Payout wallet, Device id + IP/ASN, Email + phone".

## D-38 F-01 linked logins under the $2M cap

- a) Flag + review: risk flag with evidence, shown on payout approval; auto-hold only above $2M linked funded capital or on hedging/copy trading (default) · b) Hold every linked payout · c) Log only

Answer (2026-10-25): "Flag + review (Recommended)".

## D-39 F-02 hedging / copy-trading thresholds (follow-up to D-07)

- a) Standard: hedging 60 s, size ±20%, 3+ pairs in 30 days; copy 10 s, ±20%, 5+ matches (default) · b) Strict: 5-minute window, size ±35%, 2+ pairs · c) Loose: 10 s window, size ±10%, 5+ pairs

Answer (2026-10-25): "Strict".

## D-40 Copy-trading wording in the evaluation rules (follow-up to D-07)

- a) Clarify docs: copying an outside signal/EA allowed; mirroring or opposing another Prop Venturas trader's account banned and held for review (default) · b) Keep docs as is

Answer (2026-10-25): "Clarify docs (Recommended)".

## D-41 F-03 starting restricted-country list (follow-up to D-08)

- a) Core: US, CU, IR, KP, SY, MM, RU, BY; occupied Ukrainian regions flagged for KYC review (default) · b) Minimal: US, CU, IR, KP, MM · c) Broad: core plus AF, IQ, LY, SO, SD, SS, YE, VE, LB, ZW

Answer (2026-10-25): "Core list (Recommended)". Counsel confirms the list (LEGAL_REVIEW.md).

## D-42 F-03 sanctions/PEP enforcement (follow-up to D-17)

- a) Recorded attestation at KYC approval; payout approval blocked until it exists; vendor pluggable later (default) · b) Fail-closed stub until a vendor is wired

Answer (2026-10-25): "Recorded attestation (Recommended)".

## D-43 F-03 IP-country source

- a) None for now: KYC + declared country enforced, IP lookup interface built and off (default) · b) Cloudflare CF-IPCountry header · c) Free DB-IP Lite database (new dependency)

Answer (2026-10-25): "None for now (Recommended)".

## D-44 P-02 chain mismatch on a PAID payout

- a) Separate reconciliation status on the transfer; payout stays PAID for tier/cycle counting; Admin shows RECONCILIATION_MISMATCH, alert, risk flag, hold on the account's next payout (default) · b) Payout status PAID → RECONCILIATION_MISMATCH (changes tier/cycle math)

Answer (2026-10-25): "Separate recon status (Recommended)".

## D-45 P-02 chain data source

- a) Free public APIs (mempool.space, TronGrid, public Ethereum/BSC JSON-RPC), URLs and optional keys in .env (default) · b) Paid explorer keys · c) Interface only

Answer (2026-10-25): "Free public APIs (Recommended)".

## D-46 L-02 DSAR export delivery

- a) ZIP encrypted at rest (AES-256), single logged-in download link expiring in 7 days, no new dependency (default) · b) Password-protected AES ZIP (new library)

Answer (2026-10-25): "Encrypted at rest (Recommended)".

## D-47 Phase 06 commit authorization

Answer (2026-10-25): "Commit + push" (one commit per finding after its tests pass, push at the end so `main` is 0 ahead / 0 behind).

## D-48 P-02 amount a paid payout must show on chain

- a) Exact trader net: USDT sent = trader net exactly (1 USDT = 1 USD), firm pays the network fee; BTC: admin records the BTC quantity and the BTC/USD rate used, the chain must match that quantity (default) · b) Net minus network fee · c) Keep admin-typed amount

Answer (2026-10-25): "Exact trader net (Recommended)".

## D-49 L-03 documents accepted at checkout

- a) One required checkbox: Terms + Refund Policy + Risk Disclosure, recording the current published version of each (Refund recorded once published) (default) · b) Terms + Refund only · c) No checkout consent yet

Answer (2026-10-25): "Terms + Refund + Risk (Recommended)".

## D-50 F-02 thresholds after the 1M-trade measurement (revises D-39)

- On 1,000,000 random, unrelated trades, Strict raised 13,018 chance flags (each holding two traders' payouts); Strict with 3+ pairs 137; Standard 0–1.
- a) Standard: hedging 60 s, size ±20%, 3+ pairs in 30 days; copy 10 s, ±20%, 5+ matches (default) · b) Strict with 3+ pairs · c) Strict, hold only on high score or identity-linked pairs · d) Keep Strict

Answer (2026-10-26): "Standard (Recommended)".

## D-51 F-03 KYC approvals that predate the screening attestation

- a) Keep their payouts blocked until an admin records a real screening (no backfill) (default) · b) Backfill an attestation

Answer (2026-10-26): "Yes, keep blocked (Recommended)".

## D-52 L-01 published policy versions on the marketing site

- a) A synced published version replaces the website's built-in draft notice on /terms, /privacy, /risk-disclosure (default) · b) Keep both until counsel decides

Answer (2026-10-26): "Yes, replace it (Recommended)".

## D-53 P-02 USDT amount on 6-decimal chains (follows REVIEW L-10)

- a) Round the USDT net UP to the token's decimals (TRC20/ERC20 6; BEP20 18 needs no rounding); the firm pays at most 0.000001 USDT extra (default) · b) Round down · c) Round half-up

Answer (2026-10-26): "Round up for trader (Recommended)".

## D-54 L-02 erasure while a risk flag is open (follows REVIEW L-12)

- a) Refuse erasure until every OPEN risk flag naming the trader is cleared or confirmed (default) · b) Allow

Answer (2026-10-26): "Refuse until resolved (Recommended)".

## D-55 L-02 erasure while a funded account holds unpaid profit

- a) Refuse erasure until the trader takes the payout or the account is closed (default) · b) Allow after admin approval with a warning (previous behaviour)

Answer (2026-10-26): "Refuse until settled (Recommended)".

## D-56 BR-D01 rollout (follow-up to D-01)

- a) Build now: max(closed balance, equity) at 00:00 UTC for every active dev evaluation account from the next 00:00 UTC; trailing high-water stays closed balance (D-03); migration + Engine + docs (default) · b) New accounts only · c) Not yet

Answer (2026-10-26): "Yes, build it (Recommended)".

## D-57 FI-01 missed 00:00 UTC with open positions

- a) Fail-closed risk hold (new trades blocked) with a clear support status until an admin sets the reference (default) · b) Fall back to the journal closed balance for that day · c) max(balance at midnight, first trusted equity after restart)

Answer (2026-10-26): "Hold until support (Recommended)".

## D-58 Phase 07 subagents (overrides the 2–3 read-only cap in 00-COMMON-RULES for this phase)

- a) 6 editors on separate files; the lead owns shared files and re-verifies every claim (default) · b) 6 read-only, lead writes all code · c) 3 build + 3 review

Answer (2026-10-26): "6 editors, separate files (Recommended)".

## D-59 Phase 07 commit authorization

- a) One commit per finding after its tests pass, push at the end so `main` is 0/0 (also pushes `9b94961`, `d6fe007`, `28abd53`) (default) · b) Commit locally only · c) No commits yet

Answer (2026-10-26): "Commit + push (Recommended)".

## D-60 FI-01 midnight fence when the Engine is down (corrects the D-57 premise)

Correction: rebuilding a flat account's midnight balance from the journal is not safe (journal timestamps are insert times, not commit times).

- a) The Worker also runs the pre-midnight freeze (same DB functions, lock, exactly-once); flat accounts captured exactly; open-position accounts held per D-57; Engine and Worker both down → every unfrozen account held until support (default) · b) Engine only; every unfrozen account held

Answer (2026-10-26): "Worker freeze + hold (Recommended)".

## D-61 FI-02 where "breach wins" is enforced (follow-up to D-04)

- a) Both: claim the breach inside the settlement transaction when a close leaves the account flat at/below a floor, and the API refuses qualification at/below a floor; one shared rule function (default) · b) API guard only

Answer (2026-10-26): "Both places (Recommended)".

## D-62 BR-D01 rule version (follow-up to D-56)

- a) Publish rule version 4 for new sales and switch active dev accounts' snapshot mode in the migration; no rewrite of today's daily rows (default) · b) Rewrite version 3 in place

Answer (2026-10-26): "v4 + switch dev accounts (Recommended)".

## D-63 D-01 scope: competitions

- a) Evaluations only (default) · b) Competitions too (max(balance, equity) at 00:00 UTC)

Answer (2026-10-26): "Competitions too".

## D-64 FI-03 alert threshold

The Phase 02 p95 993 ms was detection time; the disable commit was never measured.

- a) Alert when p95 tick→disabled > 2 s over 5 min; also record breach→positions closed (no alert); report back if the new measurement is near 2 s (default) · b) 2 s, disable only · c) 2× the new measurement

Answer (2026-10-26): "Fixed 2 s + track liquidation (Recommended)".

## D-65 Daily reference and floor rounding

- a) Round the reference and the floor half-up to 8 dp (as the database does) and compare live equity against the stored 8-dp floor (default) · b) Reference half-up, floor rounded up

Answer (2026-10-26): "Half-up to 8 dp (Recommended)".

## D-66 PF-03 Engine database pool

- a) Raise ENGINE_DATABASE_POOL_MAX / recovery lanes up to 32 only if measurements justify it; document the production connection budget (default) · b) Keep 8, code fixes only

Answer (2026-10-26): "Yes, up to 32 (Recommended)".

## D-67 Admin release of held boundary days (follow-up to D-57)

- a) Build now: Admin API + UI to see held days and enter the reference with a reason, re-auth, audit-logged; trader sees "under review by support" (default) · b) Runbook SQL procedure now, Admin UI in Phase 08

Answer (2026-10-26): "Build admin action now (Recommended)".

## D-68 R-01 unclean-exit holds vs D-12

- a) < 5 min = Engine ready and traders reconnected; holds stay fail-closed, add an admin bulk-review action and an alert (default) · b) Engine back only, one-by-one review · c) Automatic release when recovery proves nothing was missed

Answer (2026-10-26): "Engine back + bulk resolve (Recommended)".

## D-69 Accepted market orders still unfilled at Engine recovery

- a) Reject if older than 30 s at recovery (trader notified); newer ones fill (default) · b) Reject if older than 5 s · c) Keep filling at the first post-restart price

Answer (2026-10-26): "Reject if older than 30 s (Recommended)".

## D-70 Engine maintenance window

- a) Planned Engine restarts only between Friday close and Monday open UTC, no trader notice; emergency fixes any time (default) · b) Any time with a banner · c) Any time, silent

Answer (2026-10-26): "Weekend, no notice (Recommended)".

## D-71 R-01 accepted-risk statement (follow-up to D-14)

Draft offered: "I accept running a single Engine process. If the server is lost, recovery may take longer than 5 minutes, and after a crash some accounts are held for manual review. Active/standby HA stays on the backlog."

Answer (2026-10-26): "Use the draft".

## D-72 Phase 07 subagent cap after the usage-limit reset (revises D-58)

Answer (2026-10-26): "continue limits reseteduse upto 4 sub aegtents alone ok" — at most 4 subagents at a time; the D-58 ownership rules (separate files, lead owns shared files) still apply.
