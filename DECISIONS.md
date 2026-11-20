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

## D-73 PV-ROLLING-MODEL-002 founder decision register D1-D18

Source of record: `docs/engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md` §28 (revision 2026-10-30), which records the founder's answers of 2026-10-29 and the D7, D8 and D11 clarifications. The founder's original wording is not in this repository, so the lines below restate the spec's "Approved answer" column; they are not verbatim quotes. Register IDs are written D1-D18 (no hyphen) to separate them from the D-NN entries in this file. Register D18 is unrelated to D-18 (multi-accounting). Tables (§9.1 prices, §18.2 tiers) are not copied here.

Status: approved, not implemented. Source remains the implemented behavior until each phase of spec §26 switches authority. Traceability: `docs/engineering/PV-ROLLING-MODEL-002-TRACEABILITY.md`.

- D1 (B): the daily reference is end-of-day equity, not closed balance and not `max(balance, equity)`, for both evaluation plans (§4.4).
- D2 (B): the daily floor at 00:00 UTC is R - 2% of the original phase principal S, with R the verified EOD equity, rounded half-up to 8 dp. No intraday daily ratchet. Missing or unverified boundary evidence restricts the account; no stale or synthetic price (§4.4).
- D3 (A2): the maximum floor is H - 4% of S, with H the highest committed closed balance in the phase. No lock at the starting balance (§4.4).
- D4 (A): Phase 2 of Two-Step resets balance, PnL and risk tracking to the original size for a fresh target. The paid-through time and the inactivity deadline carry over unchanged (§4.4, T10).
- Plan values, founder approved (§1.2, §4.4, §27): One-Step target 12%; Two-Step targets 6% and 6%; inclusive 35% consistency in every evaluation phase; five account sizes.
- D5 (custom answer): Funded accounts originating from One-Step pay the One-Step fee schedule; Two-Step origin pays the Two-Step schedule. One Universal Funded risk and lifecycle model for both origins (§9.1).
- Evaluation prices (§9.1): ten exact plan and size prices as approved. Two-Step prices are not derived from One-Step.
- D6 (B): an ordinary N-week renewal adds N to the affiliate's lifetime renewal count. One starting tier rate applies to the whole payment; an achieved upgrade affects future renewals (§18.2).
- Affiliate tiers (§18.2): eight permanent lifetime tiers, Bronze to Ultimate Partner. No monthly reset, no inactivity downgrade. First purchase is a fixed 40% and Funded reactivation a fixed 10%, both on net collected revenue.
- D7 (clarification): commission is available upfront and stays payable after trading-account closure. Affiliate withdrawals are allowed any day for $100 or more, inclusive (§18.3, §18.6).
- D8 (clarification): ordinary evaluation and Funded renewal code overrides may be 0-100%, apply to newly issued invoices only, and cannot change the fixed first-purchase and reactivation rates (§18.4).
- D9 (B, no stacking): the higher of the global and individual affiliate discounts wins. No stacking, no combination with another coupon (§18.5).
- D10 (Admin customization): discount type, value, cap, dates and product and category eligibility are Admin-configured through audited, versioned draft, preview and activate steps. No default and no cap is invented here; a promotion needs a complete valid version before it can activate (§18.5).
- D11 (B plus clarification): the commission basis is net collected revenue after discount, including the fixed 10% Funded reactivation (§18.3).
- D12 (A): a payout from the sixth onward may be partial and may leave the balance below 102% of principal, but never below the original principal. The Funded static floor stays at 98% of principal (§4.5, §14).
- Payout rules (§4.5): requests are allowed every day; trader shares are 60/70/80/90/100% by successfully PAID count, then 100%; payouts 1-5 settle all eligible profit; a sixth-onward partial needs a gross of at least 2% of the original principal. Consistent with D-06.
- D13 (A): attribution lasts 90 days from the server-recorded valid code. A new valid code replaces it and restarts the 90 days. Expiry needs a new code (§18.3).
- D14 (A): new fees apply to the next newly issued renewal invoice. Issued invoices and purchased time keep their terms (§9.1).
- D15 (A): any genuine loss attributable to the mandatory qualification closure preserves the established target attainment. An independent risk or terminal breach still wins (§4.4, T08, T09).
- D16 (development migration): migrate development accounts to the new model, preserving history and liabilities and failing closed on evidence gaps (§25).
- D17 (A): KYC and capacity are validated before a Funded sale. A blocked confirmation is held for review without activation or time start (§9, T11).
- D18 (DEFERRED, Admin editing required): category rules for multiweek first-purchase allocation, first Funded activation and the reactivation renewal-count contribution stay unset. A versioned Admin editor is required. No default; only the affected cases are gated (§18.4).

Blocks: Register D10 (incomplete Admin promotion settings gate the dependent promotions) and Register D18 (deferred) only. No other register item is open.
Answer (2026-10-29): as listed above, recorded from spec §28. Recorded 2026-11-01, Phase 1 of PV-ROLLING-MODEL-002.

## D-74 Supersession and consistency note for the PV-ROLLING-MODEL-002 model

Scope: the new model of D-73. Earlier entries are not edited; they stay as the record of what was decided then. Historical captures, rule versions and applied migrations keep their evidence. Source stays the implemented behavior until the owning phase switches authority.

Superseded for evaluation accounts under the new model:

- D-01 (daily reference `max(balance, equity)`, all dev accounts): superseded by D1 and D2. Its "all dev accounts" scope is carried by D16.
- D-56 (build `max(closed balance, equity)` at 00:00 UTC for active dev evaluation accounts): superseded by D1 and D2.
- D-62 (rule version 4 for new sales, switch dev snapshot mode): superseded for new rules by a forward rule version carrying D1 to D3. Migration 0059 is an unshipped draft: nothing was applied outside disposable test containers (founder attestation in D-76; `docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md` §5), so under D-76 (spec §8.2 branch B) Phase 2 may replace it through a reviewed change, and it must never be run as the new model. Rule version 4 captures written in disposable test databases are not history; the development database has no rule version 4 (BASELINE §5.2). A verified capture in any persistent database would stay immutable (spec §8.3).

Not superseded, open founder question:

- D-63 (competitions also use `max(balance, equity)`): not superseded and not changed by this note. It never governed evaluation accounts; D-01 and D-56 did. Spec §7.1 places COMPETITION outside this model, D1 to D4 do not mention competitions, the WIP built no competition behavior (the Engine boundary skips COMPETITION accounts, `apps/engine/src/modules/risk/infrastructure/postgres-utc-risk-boundary.ts:368`), and so no code depends on it. Whether competitions should follow EOD equity, keep their current basis, or follow the D-01 basis that D1 and D2 retire for evaluations is an open founder question for Phase 6, the phase that routes the daily reference.

Consistent, formula or mechanism changes:

- D-03 (closed-balance high-water, no lock): consistent with D3 on H and on no lock. The floor formula changes from H x (1 - 4%) to H - 4% of S.
- D-65 (half-up to 8 dp): consistent with D2 and retained.
- D-02 (all UTC): consistent. The 00:00 UTC boundary is retained.
- D-04 and D-61 (breach wins, enforced in the settlement transaction and in the API): consistent with the D15 rule that an independent risk or terminal breach still wins. Retained.
- D-57, D-60 and D-67 (hold when the midnight reference is missing, Worker pre-midnight freeze, Admin release of held days): the fail-closed mechanism is retained by D2. The reference value they protect changes to EOD equity. D-67's Admin release was never built (migration 0060 is a `SELECT 1` placeholder). D-77 controls it: the release is rebuilt in this program on the D1/D2 EOD-equity reference, and what an Admin may enter must satisfy D2's rule that no stale or synthetic reference is used.
- D-06 (profit split 60/70/80/90/100, PAID count): consistent with spec §4.5 and retained. The 50% first tier of P0-BR-002 (report dated 2026-10-11) was removed from source on 2026-10-13 (P0-BIZ-001, `ebedc24`); D-06 (2026-10-23) records the founder's 60-first sequence.
- D-44 (a PAID payout with a chain mismatch stays PAID for tier counting): retained for the PAID-count tiers. The "cycle" half is moot once the seven-day cycle is removed.
- D-05 ("no cap" per cycle), D-13 and D-23 (payout separation of duties), D-48 and D-53 (USDT amount rules), D-45, D-51: retained. The spec preserves these protections.
- D-09 (re-acceptance on material policy versions): applies to the new commercial policy versions (spec §23, W1 to W8).
- D-18 (10 accounts per checkout, $2M funded capital cap): retained. D17 requires the capacity check before a Funded sale.
- D-55 (erasure refused while a funded account holds unpaid profit, until paid out or closed): not superseded, but "closed" no longer settles an approved payout (spec §4.5, T13, T15). Revisit in Phases 7 and 10.
- D-69 (reject accepted market orders older than 30 s at recovery), D-68, D-14, D-71, D-70: retained. The spec preserves stale-order rejection and Engine recovery.

Not recorded in this file: the weekend payment window, the seven-day payout cycle, the 3x Funded unlock fee, the 30-day Funded inactivity, the 10/15/25/35 purchase-count affiliate tiers and the automatic unlock. No D-NN entry decided them; they live in source and documents and are replaced directly by spec §5 and the D-73 decisions.

Fix-program execution decisions D-58, D-59 and D-72 (subagent caps, commit and push authorization) belong to the Phase 07 fix program. The execution rules for PV-ROLLING-MODEL-002 are in D-75. D-59's push authorization is not extended to the new branch.

Provenance: a Phase 1 coordinator and implementer classification of earlier entries against the specification (2026-11-01), not a founder answer. It changes no earlier entry and no business rule; only the D-63 competition question needs a founder answer.

## D-75 PV-ROLLING-MODEL-002 execution decisions (2026-11-01)

Scope: this program only. The authoritative execution record is `docs/engineering/PV-ROLLING-MODEL-002-PROGRESS.md`, with IDs X1 to X7. The business decisions of D-73 are unchanged.

- X1: unblock subagents; one fresh chat per phase; phases strictly sequential. The coordinator-model clause of X1 is replaced by X5.
- X2: a reviewer never reviews changes it implemented. The concurrency and per-phase agent counts of X2 are replaced by X6 and X7.
- X3: work on local branch `feature/pv-rolling-model-002` with one local commit per verified phase. No push, PR, merge, GitHub write, staging environment or deployment.
- X4: the branch base is `task/phase07-wip` rebased onto `main`; `task/phase07-wip` itself stays untouched.

Founder instruction (2026-11-01, Phase 1 chat), recorded as X5:

> "seee use sub agents main agent is opu 5.5 extra high sub ahents are sonnet 5..5 extra high opus job is to guide and check and manage the suba agents to dot he jibs without any problem"

Plain reading: the coordinator runs on Opus 5.5 at extra high, and the subagents run on Sonnet 5.5 at extra high. This replaces X1's Sonnet-coordinator clause.

Founder instruction (2026-11-01, Phase 1 chat), recorded as X6:

> "bro for new task new sub agents ok and u can use n number of no max limit of 5 in parallel u can use upto 3 sub agents ok"

Plain reading: this removes the per-phase limit of 4 to 5 distinct subagents from X2. Every new task gets a fresh subagent, and at most 3 run at once. A reviewer still never reviews its own changes.

Founder instruction (2026-11-01, Phase 1 chat), recorded as X7:

> "parallel agents use upto 4 in one time use it now also"

Plain reading: up to 4 subagents may run concurrently, effective immediately. This replaces the 3-concurrent cap of X2 and X6.

## D-76 0059/0060 applied-state attestation (spec §8.2)

Question asked (paraphrase; the exact prompt wording was not copied into this file): have migrations 0059 and 0060 (Phase 07 WIP) ever been run against any other database (another laptop, a hosted or managed database, a restored backup)? This selects the spec §8.2 and §8.3 branch for the two migration files. Evidence pointer: `docs/engineering/PV-ROLLING-MODEL-002-BASELINE.md` §5.

Options offered (condensed; the answer label below is the exact option label):

- a) No, never → §8.2 branch B: Phase 2 may replace the unshipped 0059/0060 drafts under review
- b) Not sure → branch C: freeze bytes, forward-only corrections at 0061+
- c) Yes, somewhere → branch A: preserve bytes, append forward corrections

Branch B also requires that the drafts are not part of another accepted change (the Phase 07 WIP is not accepted, BASELINE §2) and that the replacement preserves the ongoing work and original review evidence.

Blocks: the Phase 2 decision on 0059/0060 (spec §8.2).
Answer (2026-11-01): "No, never (Recommended)".

## D-77 D-67 boundary-day Admin release inside PV-ROLLING-MODEL-002 (follow-up to D-67)

Question asked (paraphrase; the exact prompt wording was not copied into this file): D-67 was planned as migration 0060 but nothing was built (0060 is a `SELECT 1` placeholder); what should PV-ROLLING-MODEL-002 do with it?

Options offered (condensed; the answer label below is the exact option label):

- a) Build it in this program: rebuild the hold-and-release safety on the D1/D2 EOD-equity daily reference in the phase that replaces the daily reference, with Admin API/UI, re-auth and audit; placeholder replaced or superseded per the §8.2 answer
- b) Exclude it (stays with the fix program)
- c) Defer to Phase 07 fix program on task/phase07-wip

Blocks: the 0060 placeholder and the Admin boundary-day release screens.
Answer (2026-11-01): "Build it in this program (Recommended)".

## D-78 PV-ROLLING-MODEL-002 decisions S5–S7 (2026-11-09)

Scope: this program only. Business decisions D-73 stay as recorded; execution rules D-75 stay as recorded. The source of every item is `docs/engineering/PV-ROLLING-MODEL-002-PROGRESS.md` (named section per item). Nothing here is legal approval, a production deployment, or a live-provider claim.

- **FD-1 (founder, 2026-11-05; PROGRESS S6 "Founder decisions, answered 2026-11-05"):** the 40% first-purchase commission is paid **once per customer–affiliate relationship**, superseding the provisional per-subscription classifier. Implemented in commit `9f259df` and migration `0065_affiliate_first_purchase_authority.sql` (PROGRESS S6 "Implemented FD-1"). Unpaid invoices do not consume the first purchase.
- **FD-2, FD-3, FD-4 (founder, 2026-11-05; same section):** keep the proposed commercial cases **blocked**; the founder will specify changes. Expired-Funded reactivation, the unattributed multiweek exception and same-code reentry are not activated; verified blocked receipts post once to the unallocated liability and grant no coverage or commission.
- **FQ-1..FQ-4, FQ-P1, FQ-P2 (approved 2026-11-05; PROGRESS S6 bullet "FQ-1–FQ-4 and FQ-P1/FQ-P2 APPROVED 2026-11-05"), quoted:** "lifecycle-liquidation closes count in metrics; competitions retain their existing policy; blocked-day references require durable evidence; rolling evaluation resets remain disabled; uncovered approved payouts remain PROCESSING without debit pending a reviewed resolution; historical PAID payouts count on Funded adoption. These decisions do not waive independent risk, terminal, evidence or treasury checks."
- **D10 (D-73):** affiliate discount configuration is Admin-configured. No default rate, cap or window is invented; an incomplete configuration cannot be activated (PROGRESS S6 and the Admin discount editor, `AFFILIATE_DISCOUNT_MANAGE`).
- **D18 (D-73; PROGRESS S6):** the affiliate category-policy editor exists and is versioned Admin configuration with **no implicit values**. The values are unset, so the categories that depend on them stay closed. Activating a value needs a separate founder decision.
- **X13 (founder, S7; `output/pv-rolling-model-002/S7-COMMON.md`):** light checks per unit (owning package `typecheck`, `lint`, scoped Prettier, each new or changed test file run once); full suites, CI pin measurement, cross-phase review, Graphify and PR/CI/merge are the coordinator's final stage; one local commit per phase.
- **X14 (founder, S7; PROGRESS S7 resume point):** code runs on Sonnet 5.5 high workers, at most four concurrent; read-only search on Haiku 5.5 explorers extra; the Opus coordinator approves plans, takes escalations after a repeated error and verifies evidence before "done". This keeps D-72/D-75 constraints that a reviewer never reviews its own work.
- **X15 (founder, S7, 2026-11-08; S7-COMMON "Founder update"; PROGRESS S7 resume point):** **NOWPayments replaces Plisio** as the incoming payment provider, in a dedicated NP phase after the Phase 9 cutover. Program order Phase 8, 9, NP, 10, 11, final stage (NP-R2). Status: NOWPayments is implemented in commit `bbac167` with migration `0067_nowpayments_incoming_provider.sql` and tested against synthetic fixtures only; **a live NOWPayments merchant has not been verified** (signature profile, `invoice_id` on the status endpoint, coin codes). Plisio is historical: its code is deleted, its history stays readable, and the mock provider stays for local and test use.
- **NP-R1 (coordinator ruling, `output/pv-rolling-model-002/nowpayments/briefs/RULINGS.md`), quoted:** "The IPN only triggers authenticated `GET /v1/payment/{id}` retrieval; settlement never trusts IPN content. Therefore verification tries every known canonicalization profile in a fixed order (documented recursive-sort first) and accepts if any profile's HMAC-SHA512 matches (each compare constant-time; header validation unchanged). Store the matched profile on the inbox row and expose counts per profile in health. `NOWPAYMENTS_IPN_SIGNATURE_PROFILE` is **optional**: when set, only that profile is tried. An unpinned profile never blocks creation or ingestion."
- **NP-R2 (same file), quoted:** "Program order is Phase 8 → 9 → NP → 10 → 11. NP's migration takes the next free ordinal after Phase 9's (expected 0067; verify with `ls`). Phase 10's migration comes after NP's." Phase 10's seal migration is `0068_retire_legacy_billing_write_paths.sql` (uncommitted when this record was written; checked in the working tree on 2026-11-09).
- **NP-R3 (same file), quoted:** "`NOWPAYMENTS_PAY_CURRENCIES` default template `btc:BTC:BITCOIN_MAINNET,usdttrc20:USDT:TRON_TRC20`; `is_fixed_rate=true`; `is_fee_paid_by_user=false`; checkout TTL 60 min; late watch 168 h. `NOWPAYMENTS_CREATE_ENABLED` defaults to `false` in `.env.example`; the deployment runbook sets it `true` after the merchant-coin preflight passes. Listing credentials (email/password for JWT `listPaymentsByInvoice` recovery) are optional but recommended; document them."
- **S7-R1 and S7-R2 (coordinator, PROGRESS S7):** at generation LIVE, new standalone `CHALLENGE_PURCHASE` and manual evaluation bundle checkouts are refused with zero writes, and late confirmations of pre-cutover standalone invoices follow the held-review, no-grant pattern; the ten approved prices and Two-Step sale activation are approved policy, and production activation is a deployment runbook step.
- **Founder-visible limit (R1-FIX-B, `output/pv-rolling-model-002/phase9/reports/R1-FIX-B.md`):** quarantined legacy Funded accounts have no supported payout path. Unmapped payouts are refused (`PAYOUT_LIFECYCLE_UNMAPPED`), and a quarantined account cannot be unlocked or balance-adjusted back to ACTIVE (`ACCOUNT_LIFECYCLE_QUARANTINED`). Resolving it needs a founder decision and a reviewed split design; none is invented here.
- **Open founder item (Phase 9 runner, `packages/database/src/operations/rolling-adoption-manifest.ts:856-861`):** the guarded adoption runner refuses every environment except `local` and `test`; staging and production cutover is "a separate authorized operation" that has not been defined or approved. Until it is, no production or staging database can reach generation LIVE through the shipped tooling (see the release runbook). Update (2026-11-09, DEPLOY-BOOT, `output/pv-rolling-model-002/final/reports/DEPLOY-BOOT.md`; the text above is kept as the record of the earlier state): the runner now works in every environment. A fresh empty database is activated by the `migrate` job itself; a database with data logs `ROLLING_CUTOVER_REQUIRED`, and on staging and production every command except `bootstrap-empty` needs `--confirm-environment <APP_ENV>`. The founder go-ahead for a cutover of a database that holds data stays required; no staging or production database was touched.

## D-79 Official design system adopted in the apps: Signal Orange replaces brand green (2026-11-09)

Founder decision (2026-11-09, answer to "Which palette should the UI use?"): "Move to orange (Recommended)". [design/prop-venturas/OFFICIAL-DESIGN-SYSTEM.md](design/prop-venturas/OFFICIAL-DESIGN-SYSTEM.md) and `design-tokens.json` v2 are the visual authority for the trader, Admin, Support and marketing apps, superseding the earlier green palette.

- Accent and primary action `#D94A00` with `#090909` text; hover `#F05A12` (dark, `#090909` text) and `#B83E00` (light, `#FFFFFF` text). Small orange labels use `#F05A12` (dark) and `#B83E00` (light) through the `brand-text` token.
- Neutral surfaces: dark `#090909` / `#111111` / `#171717` / `#202020`, border `#292929`; light `#FAFAFA` / `#FFFFFF` / `#F2F2F2`, border `#E5E5E5`.
- Profit/success teal and loss/error rose stay semantic and distinct from orange; an orange control never signals profit, approval or eligibility.
- Typography: Space Grotesk headings, Inter body, IBM Plex Mono figures, bundled locally under the SIL OFL (`packages/ui/src/fonts/`), no runtime external requests.
- Implemented through shared tokens (`packages/ui/src/styles/globals.css`, `workspace.css`) and the trader app tokens (`apps/web/src/styles/app.css`). Presentation only: no API, payment, trading or authentication behaviour changes.

## D-80 One baseline migration before the first deployment (2026-11-12)

Founder decision (2026-11-12): nothing has been deployed, so the founder does not want a chain of about seventy migration files at go-live; "just make it one". Asked when to collapse them, the founder chose "Once, before deploy prep (Recommended)".

- The remaining schema work (certificates `0069`, notifications `0070`) is built first with normal forward-only migrations. Then, once, the whole chain is collapsed into a single baseline migration. Board row: DB-BASELINE in Phase 7 of [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md), Tier A.
- It closes only with proof that a database built from the single file equals a database built from the old chain: an empty `pg_dump --schema-only` diff and identical seeded rows. The migration runner, journal, checksums, test-count pins and tests that name a migration number must keep working. The old files remain in git history.
- This is a one-time exception to "never edit an applied migration". The rule holds without exception before DB-BASELINE is taken and again after it.
- The dev database `propfirm_v2` has the old chain recorded. Backing it up and rebuilding it from the baseline needs a separate founder go-ahead when the row is taken. No production database exists.

## D-81 Certificate rules and notification events confirmed (2026-11-12)

Founder decision (2026-11-12, answers "Confirm as written (Recommended)" and "Admins with permission only (Recommended)"): sections 7.1 and 8.1 of [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md) are approved as written. This unblocks the certificate rows (CERT-1 to CERT-10) and the notification rows (NOTIF-1 to NOTIF-11).

- Certificates: `EVALUATION_PASSED` on every passed phase or step; `FUNDED_TRADER` when the paid funded account is activated, not on qualification; `PAYOUT` each time a payout reaches `PAID` with verified transfer evidence. Each certificate is emailed once and stays downloadable from the trader's Certificates tab.
- Notifications: the automatic events listed in section 8.1 (account, payout, billing, certificate, compliance, support reply, security). Admin messages go to one trader, all active traders or a segment. Only admins holding the new `NOTIFICATION_SEND` permission can send; support staff cannot.
- A notification is information only and never decides an account, payout or billing status.

## D-82 Approvals for the dev database migrations and structure work (2026-11-12)

Founder decision (2026-11-12, multi-select answer): three blocked rows of [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md) are approved.

- DB-MIG: apply `0067` and `0068` to the dev database `propfirm_v2`, after a `pg_dump` backup and after confirming the checksum recorded for `0059`. Dev database only.
- ARCH-1: the layering lint rule and boundary tests inside API modules, with today's violations as a fixed allow-list. No product code.
- ARCH-2: split `packages/config/src/server.ts` into one file per service behind the same exports, a pure move, after the Phase 4 gate.
- ARCH-3 to ARCH-5 stay after launch. None of this grants deployment authority.

## D-83 Backups, staging and legal wording (2026-11-12)

Founder decision (2026-11-12, question dialog), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md):

- Backup signing (D-02): two key holders, the founder and one trusted person. Each key lives in a password manager that acts as an SSH agent (protected by two-factor login), never on the server. The founder's laptop stamps the daily backup once a day with `scripts/backup/sign-set.sh`.
- Offsite backup storage: Backblaze B2, with object lock so backups cannot be deleted early.
- Staging: none. Every change goes straight to production; audit item DV-03 is accepted as a known risk. The release checklist (DEP-1) must make up for it with the local rehearsal stack and a backup taken just before each deployment.
- Production server size: not chosen yet. SYS-1 closes with the test machine's numbers; final pool values wait for this choice.
- Legal pages: draft launch wording now for counsel to review. Nothing goes live until counsel signs off (L-01) and the founder says so.
- Not done yet, founder to do soon: NOWPayments API key and IPN secret, Telegram bot token and chat id, Resend domain verification, counsel sign-off. Secret values go only into `.env` on the founder's machine, never into chat, docs or commits.

None of this grants deployment authority.

## D-84 Personal data at rest, competition percent input, GitHub minutes (2026-11-15)

Founder decision (2026-11-15, question dialog), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md), rows DB-02, DB-02B, KYC-FILES, IP-RETENTION, CERT-1 and COMP-PCT:

- Trader first and last names are encrypted at rest with the existing KYC key. Admin search by name becomes an exact match on the full first name or the full last name through a keyed hash; partial-name search ends. Search by email is unchanged.
- Email stays plaintext (login, the unique-email rule and fraud linkage search by it).
- Session IP address, device id and user agent stay plaintext for fraud linkage (D-37) and are cleared on trader sessions 12 months after the session ends. Security, policy and audit events keep theirs.
- Support ticket subjects and message text stay plaintext.
- After an erasure request an issued certificate stays valid and shows "[name withheld]". The certificate name is stored encrypted and erasable, outside the hashed snapshot.
- KYC identity-document files are encrypted on disk before launch (row KYC-FILES).
- Admin competition daily-loss and maximum-drawdown percents accept at most 2 decimals (row COMP-PCT). The breach limit itself is decided exactly (COMP-EXACT) and does not change.
- GitHub Actions minutes are used up as of 2026-11-15. Until the founder says they are back: the feature branch may be pushed (no run starts for a branch without a pull request), but no pull request is opened and nothing is merged. The full local CI is the gate in the meantime.

None of this grants deployment authority.

## D-85 Offsite backup lock period and pruning; GitHub minutes still out (2026-11-16)

Founder decision (2026-11-16, question dialog), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md), row BACKUP-LOCK-RETENTION:

- Every offsite backup set is locked against deletion for 35 days (Backblaze B2 object lock, bucket default retention).
- The server never deletes offsite backup sets and its storage credential cannot delete. The key holder's laptop, which already signs each set daily (D-83), removes old offsite sets by the 7 daily / 4 weekly / 12 monthly rule of D-27 once their lock has ended. The 12 monthly sets are kept. About 45 sets are stored instead of 23.
- GitHub Actions minutes are still used up on 2026-11-16: no pull request and no push to main (D-84 continues).

None of this grants deployment authority.

## D-86 Standard packages may run beside a critical package; GitHub minutes still out (2026-11-16)

Founder decision (2026-11-16, question dialog, ninth session), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md), section 2, cost rule 1:

- A Tier B (standard) implementer may work at the same time as a Tier A (critical) implementer when their files do not overlap. Before this, a Tier B package could start only while a Tier A package was under its read-only review.
- Unchanged: only one Tier A implementer at a time; at most 3 to 4 agents; every brief names its files; only one agent at a time runs tests; nobody runs tests or edits product code while the security suite, the full integration suite or the full local CI runs; each package keeps its own review and its own commit.
- GitHub Actions minutes are still used up (asked again on 2026-11-16): no pull request and no push to main (D-84 and D-85 continue).

None of this grants deployment authority.

## D-87 Offsite backup bucket: no cleanup rule, Compliance lock; GitHub minutes still out (2026-11-16)

Founder decision (2026-11-16, question dialog, tenth session), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md), row BACKUP-LOCK-RETENTION, after the independent review of that row:

- The offsite backup bucket has no lifecycle (cleanup) rule. A hidden file stays recoverable; only the key holder's laptop deletes offsite sets for good (D-85). Reason: with a rule that deletes hidden files, a stolen server key could hide every file and so destroy every set older than the lock period.
- The object lock mode is Compliance: nobody, including the Backblaze account owner, can delete a locked backup before its 35 days end. Accepted cost: a set uploaded by mistake also stays for 35 days.
- GitHub Actions minutes are still used up (asked again on 2026-11-16): no pull request and no push to main (D-84 to D-86 continue).

None of this grants deployment authority.

## D-88 Two offsite backup keys; country and region kept on old sessions; GitHub minutes still out (2026-11-16)

Founder decision (2026-11-16, question dialog, eleventh session), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md):

- Row BACKUP-PRUNE-B, item 2: the laptop uses two Backblaze B2 keys. A daily signing key may write files but never delete them. A separate prune key may delete and is loaded only for the monthly prune run. Reason: a stolen daily key cannot erase backups. The runbook must say this before the founder creates the keys.
- Row IP-RETENTION-B: approximate country and region stay on trader sessions after the IP address, device id and user agent are cleared at 12 months (confirms the IP-RETENTION design, D-84).
- GitHub Actions minutes are still used up (asked again on 2026-11-16): no pull request and no push to main (D-84 to D-87 continue). The feature branch may be pushed when no pull request is open for it.

None of this grants deployment authority.

## D-89 BTC payout quantity within one satoshi of net ÷ rate; GitHub minutes still out (2026-11-17)

Founder decision (2026-11-17, question dialog, twelfth session), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md):

- Row P-08: when an admin records a paid BTC payout, the BTC quantity must be within one satoshi (0.00000001 BTC) of the trader's net USD amount divided by the recorded BTC/USD rate, either rounding to 8 decimals. Check in exact decimals by comparing products, never by dividing: `|quantity × rate − net| < 0.00000001 × rate`. Anything else is refused. The trader receives at most one satoshi less than net (under 0.002 USD at today's prices); a wrong decimal place, a wrong rate or a USD figure typed as BTC is refused. This adds a tolerance to D-48 ("exact trader net") for BTC only; USDT stays under D-53. The rate itself is still typed by the admin and is not compared with a market price.
- GitHub Actions minutes are still used up (asked again on 2026-11-17): no pull request and no push to main (D-84 to D-88 continue). The feature branch may be pushed when no pull request is open for it.

None of this grants deployment authority.

## D-90 Sanctions and PEP matches stay until cleared; admin two-factor key rotation policy (2026-11-17)

Founder decision (2026-11-17, question dialogs, twelfth session), for [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md):

- Row F-04 (sanctions and PEP screening): a recorded match applies to the person, not only to one KYC case: it blocks payouts and KYC approvals on all of that user's cases. A later screening result of NO_MATCH does not clear it by itself. Any admin with KYC review rights may clear a match, but only with the reason code FALSE_POSITIVE_CLEARED, and the audit record names the match that was cleared and the reason codes (no second approver; consistent with D-23). A match that an admin has marked as a confirmed hit can never be cleared. This is implemented now, before counsel review, because it only makes the gate stricter; counsel may still review it (LEGAL_REVIEW.md sign-off stays open).
- Row S-15 (admin two-factor secrets): the encryption key is rotated only after a suspected leak or a change of key holder, plus one rotation rehearsal before launch; no fixed schedule. A forced two-factor re-enrolment tool (needed if both the key and a database copy leak) is a separate later row, S-15B. Binding each stored secret to its admin account is a later row, S-15C, not part of S-15.

None of this grants deployment authority.

## D-91 A sanctions or PEP match in force also blocks funded account creation and activation (2026-11-18)

Founder decision (2026-11-18, question dialog, thirteenth session), for row F-04B of [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md):

- A sanctions or PEP match that is in force for a person (D-90: not cleared with FALSE_POSITIVE_CLEARED, or a confirmed hit) blocks the creation and the activation of a funded account for that person, not only payouts and KYC approvals. This covers a match recorded after KYC approval, for example when a risk hold is lifted later. The account can be created once an admin clears the match under D-90.

None of this grants deployment authority.

## D-92 A trader blocked by a screening match sees a neutral hold message (2026-11-19)

Founder decision (2026-11-19, question dialog, fourteenth session), for row F-04B of [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md):

- When a sanctions or PEP match in force (D-90, D-91) blocks the creation or activation of a trader's funded account, the trader sees a neutral code and text (`FUNDED_COMPLIANCE_REVIEW`, "on hold pending a review, contact support"). The message never says that sanctions or PEP screening flagged the person. The money stays held and nothing is activated. Admins still see the match and its state.

None of this grants deployment authority.

## D-93 Plain-text sign-up names stop now; erasure blanks all staff free text; admin 2FA binding is strict; trading screen poll (2026-11-20)

Founder decisions (2026-11-20, question dialog, fifteenth session), for rows of [the production-readiness plan](docs/engineering/PV-PROD-READY-001-PLAN.md). GitHub Actions minutes are still out (asked again today; D-88, D-89).

- Row DB-02B: the app stops writing plain-text sign-up names now, through its own forward-only migration (the plain-text columns are emptied and kept only as the erasure marker), instead of dropping the columns inside DB-BASELINE. D-80 is unchanged: the baseline still equals the old chain.
- Row ERASURE-GAPS: erasure of a data subject blanks staff free text in `challenge_reviews` (notes and reason) and scrubs that person's own cleared and confirmed risk flags (free text and signal hashes replaced by a marker; type, score, ids, amounts and status kept). Flags that only name the person as a related user are not changed.
- Row S-15C: binding each admin two-factor secret to its admin is strict at once. The API refuses to start until the rewrap command has converted every stored secret; no release reads both formats. Rolling back to an older image after the rewrap is not supported (nothing is deployed yet).
- Row PERF-3B: after the Engine sends a balance update when a position closes, the trading screen polls every 30 seconds while only positions are open, and keeps 10 seconds while a pending, accepted or triggered order is loaded.

None of this grants deployment authority.
