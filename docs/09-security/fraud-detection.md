# Fraud detection

**Status:** identity linkage (F-01) and cross-account trade correlation (F-02) are implemented in source and covered by database, API, Worker and Admin tests. Nothing here has run against production data, and the thresholds are founder decisions (D-18, D-37 to D-39, revised by D-50 after the 1,000,000-trade measurement; see [Known limits](#known-limits)). A flag is a reason for a person to look; only a payout hold and an admin's review change what a trader can do.

## What it does

| Detector                                                          | Finds                                                                                                          | Flag types                                                                       | Holds payouts                                         |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Identity linkage ([`operations/fraud`](../../packages/database/src/operations/fraud/)) | Traders who are probably one person: shared KYC identity, payout wallet, device, IP, email or phone        | `IDENTITY_LINK`, `LINKED_CAPITAL_LIMIT`                                           | `LINKED_CAPITAL_LIMIT` only (above $2M)               |
| Trade correlation                                                 | Two accounts that repeatedly open the same symbol close together in time and size                              | `OWN_ACCOUNT_HEDGING`, `CROSS_ACCOUNT_HEDGING`, `CROSS_ACCOUNT_COPY`              | All three (D-07: hold and review)                     |
| Payout reconciliation (P-02, [payout processing](../07-commerce/payout-processing.md)) | A paid payout that the chain does not confirm                                                  | `PAYOUT_RECONCILIATION_MISMATCH`                                                  | Yes                                                   |

Every flag is a row in `risk_flags` (migration `0052`): type, detector, score 0 to 100, the traders and trading accounts involved, `holds_payouts`, and evidence JSON bound to a SHA-256 by a CHECK constraint. Evidence and the detection are immutable (triggers); a flag moves once, from `OPEN` to `CLEARED` or `CONFIRMED`, with the reviewing admin and a reason of at least 20 characters. Re-detecting the same finding never reopens or duplicates a flag (unique `dedupe_key`).

**Evidence never contains personal data.** It holds user ids, account ids, signal types, truncated (12 hex character) blind-index hashes, thresholds, trade ids, times and sizes. No names, dates of birth, emails, phone numbers, wallet addresses, IP addresses or device ids.

## Founder decisions applied

| Decision | Applied as                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-07     | Own-account hedging, cross-person hedging and cross-person copy trading are banned. Penalty on detection: hold the payout and review manually.                             |
| D-18     | Up to 10 accounts per checkout (a purchase rule, not a detector) and a $2,000,000 cap on funded capital per person, applied across linked traders.                          |
| D-37     | Linkage signals: KYC identity (normalised name and date of birth), payout wallet, device id and IP, normalised email and phone.                                             |
| D-38     | Linked traders under the cap are flagged for review and shown on payout approval; only linked capital above $2M, hedging and copy trading hold payouts.                   |
| D-39 / D-50 | D-39 chose "Strict" (5 minutes, 35%, 2 pairs). The 1,000,000-trade measurement below showed it flags thousands of unrelated traders by chance, so the founder replaced it with **Standard** (D-50): hedging 60 seconds, size within 20%, 3 or more matched pairs in 30 days; copy trading 10 seconds, size within 20%, 5 or more matches. |
| D-40     | [Evaluation](../01-product/evaluation-rules.md) and [funded](../01-product/funded-rules.md) rules say: copying an outside signal or EA is allowed; mirroring or opposing another Prop Venturas trader's account is banned and held for review. |

The thresholds are constants in [`constants.ts`](../../packages/database/src/operations/fraud/constants.ts), deliberately not environment variables: changing one is a decision, reviewed in code.

## F-01 identity linkage

### Signals

`identity_signals` (migration `0053`) stores one row per `(user, signal type, blind-index hash)`. The hash is `HMAC-SHA256(IDENTITY_LINKAGE_HMAC_KEY_BASE64, type 0x00 canonical value)`, so a database dump alone cannot be turned back into names, emails or wallets, and a value hashed as an email never collides with the same text hashed as a wallet.

| Signal         | Read from                                                                       | Canonical form                                                                       | Weight | Person-specific |
| -------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -----: | --------------- |
| `KYC_IDENTITY` | `kyc_submissions` first name, last name, date of birth (decrypted by the API)   | Name tokens folded (case, diacritics, punctuation), sorted; ISO date of birth        |    100 | Yes             |
| `PAYOUT_WALLET`| `payout_requests.wallet_address_encrypted` (decrypted by the API)               | Trimmed; EVM addresses lower-cased; other chains case-preserved                       |     90 | Yes             |
| `PHONE`        | `kyc_submissions.phone_encrypted` (decrypted by the API)                        | International digits (E.164 without the plus); only explicit international numbers   |     70 | Yes             |
| `EMAIL`        | `users.email_normalized`                                                        | Lower-case, plus-tags removed, Gmail dots removed                                    |     70 | Yes             |
| `DEVICE`       | `trader_sessions.device_id`, successful trader `security_events.device_id`      | Opaque client string, trimmed                                                        |     40 | No              |
| `IP`           | `trader_sessions.created_ip` / `last_ip`, successful trader `security_events.ip` | IPv4 as /32, IPv6 as /64; private, loopback, CGNAT, documentation and reserved ranges ignored | 20 | No |

There is no ASN source (D-43): the network signal is the IP prefix alone. A fixed ASN list is not guessed.

**Dependency: IP and device capture at trader login.** The sync only reads what those tables contain. `trader_sessions.device_id` is written when the client sends one, but `created_ip` / `last_ip` and the `ip` / `device_id` of the successful-login security event are written by the trader login path. Until login records them, `DEVICE` and `IP` links stay empty and only KYC identity, wallet, phone and email link traders. That capture is owned by the authentication code, not by this module.

### Edges, clusters and the thin weak signals

Two traders sharing signals form an edge scored as the sum of the distinct shared signal weights, capped at 100. An edge of 60 or more is strong. Device plus IP links (60); a single device, a single IP, or any one of phone or email at 70 alone: phone and email are 70 so they link by themselves, device (40) and IP (20) do not. Strong edges join traders into clusters (connected components); the largest group a person-specific signal can form is joined in a star, so a ring of hundreds of accounts on one wallet is one cluster and is never skipped. `DEVICE` and `IP` groups larger than 20 traders (a cafe, a carrier NAT) say nothing about one person and are skipped; skipped groups are counted in the scan statistics.

Per cluster the scan records:

- `IDENTITY_LINK` (review only): the cluster, the strongest edge score and the signal types that joined it. Never holds payouts (D-38).
- `LINKED_CAPITAL_LIMIT`: when the summed `original_funded_size` of the cluster's funded accounts, excluding `FAILED` and `CLOSED`, is **greater than** 2,000,000 (NUMERIC comparison, exactly 2,000,000 is allowed). A single trader over the cap is a cluster of one and is flagged too (score 90; linked clusters 100). This flag holds every payout of every trader in the cluster.

### When scans run

- **Worker, every 5 minutes** ([`fraud-detection-worker.ts`](../../apps/worker/src/fraud-detection-worker.ts)): asks the API for the identity scan (`POST /internal/fraud/identity-scan`, internal service secret, never a browser) because KYC and wallets are encrypted and only the API holds the keys; then runs trade correlation. Each step logs counts only and fails on its own. Incremental by watermark with a 10 minute overlap; every write is idempotent.
- **Before every Admin payout step** (APPROVE, MARK PROCESSING, PAID, universal and competition prize): the payout controller runs a synchronous scan for the payout's trader: that trader's own signals are read and linked to the signals the Worker has already observed, then their trade correlation is evaluated over the whole lookback. The flags exist, committed, before the release gate looks. The scan **fails closed**: if it cannot run (for example an unreadable linkage value, or a lock held too long) the step is refused with `RISK_FLAG_SCAN_UNAVAILABLE` (503) rather than approved unscanned.

A counterpart's own signals arrive with the periodic scan, so a payout approved within minutes of the counterpart's first request can pass; the counterpart's own approval then finds the link and holds both traders.

## F-02 trade correlation

Two **opening** executions (`execution_type='OPEN'`) on the same symbol match under the rule for their relationship (inclusive limits, NUMERIC arithmetic, never floats):

| Relationship of the two orders | Window (at most) | Size (within, of the larger) | Matched pairs needed in 30 days |
| ------------------------------ | ---------------: | ---------------------------: | ------------------------------: |
| Opposite sides: hedging        |       60 seconds |                          20% |                               3 |
| Same side: copy trading        |       10 seconds |                          20% |                               5 |

An account pair is flagged when it reaches the count for one kind (one trade matched against many counts once; hedging and copy matches are never added together). A same-side trade 30 seconds later is inside the hedging window but is not copy trading.

| Relationship                                   | Sides    | Result                                         |
| ---------------------------------------------- | -------- | ---------------------------------------------- |
| Same trader, two accounts                      | Opposite | `OWN_ACCOUNT_HEDGING`                          |
| Same trader, two accounts                      | Same     | Not flagged (scaling in)                       |
| Different traders                              | Opposite | `CROSS_ACCOUNT_HEDGING`                        |
| Different traders                              | Same     | `CROSS_ACCOUNT_COPY`                           |

Score: 60, plus 5 for each matched pair above the kind's threshold (at most +20), plus 20 when both accounts belong to one trader or the two traders are strongly linked by F-01, or +10 for a weak link. Evidence lists up to 50 matched trades (ids, times, sizes), the thresholds and the rule applied, the traders' identity link score, and up to 500 covered match keys.

Idempotency: a trade pair named by any earlier flag for the same accounts and type, including one an admin cleared, is never reported again; a new flag needs a full threshold of new unreported pairs (3 hedging, 5 copy). Locks: transaction-scoped advisory locks (`prop-venturas:fraud:TRADE_CORRELATION`, `prop-venturas:fraud:IDENTITY`) keep two scans from racing; periodic runs skip when the lock is held, the synchronous pre-approval scan waits up to 20 seconds and then fails closed.

The scan reads `trade_executions` and `trading_accounts` only. It does not decide anything: copying an outside signal or EA is allowed (D-40), and the detector cannot tell a signal service from a person, which is why a flag is reviewed by a human.

### Runtime

Measured with [`tools/test-harness/fraud`](../../tools/test-harness/fraud/cli.ts) on a disposable PostgreSQL 17 container, 1,000,000 closed trades (2,000,122 executions) over 29 days, 10,000 traders, 20,028 accounts, six symbols, random times and lot sizes, plus the planted scenarios. The background trading is random and unrelated: nobody copies or hedges anyone.

| Measure                                                        | Standard rules (D-50, in force)                                      |
| -------------------------------------------------------------- | -------------------------------------------------------------------- |
| First scan over the whole 30-day window                        | 30.6 s in one transaction; peak memory of the scanning process 169 MB |
| Next incremental scan                                          | 0.32 s                                                               |
| Candidate account pairs carried into the second phase          | 6 (a first scan keeps only pairs that can still reach a threshold of their kind) |
| Planted hedging and copy scenarios (6 flagged, 8 controls)     | 14 of 14 behave as planned                                           |
| Flags created in the random background                         | 0                                                                    |

Why Standard: the same data under the earlier D-39 "Strict" rule (5 minutes, 35%, 2 matched pairs, one rule for both kinds) raised **13,018 flags by chance** (6,434 cross-account hedging, 6,587 copy trading, 1 own-account hedging; first scan 172.6 s) and each flag holds two traders' payouts. Strict with 3 or more pairs still gave 137. Under Standard the chance count is 0. The founder replaced Strict with Standard (D-50) on that evidence.

Before the first scan kept only pairs that can still reach a threshold, the same scan under Strict carried 3.3 million account pairs into the second phase and was stopped after 21 minutes. The migration adds an index on the flags already recorded per account pair so the lookup stays cheap. Run `pnpm --filter @propfirm/test-harness fraud -- runtime` on a disposable database to reproduce; the numbers grow with the square of trading density, and real traders cluster around market opens, so re-measure on real volume before relying on them.

## Payout hold and release

1. A flag with `holds_payouts` that is `OPEN` or `CONFIRMED` names its traders (subject and related). The payout release gate ([`payout-release-gate.ts`](../../apps/api/src/modules/payouts/infrastructure/payout-release-gate.ts)) runs inside the payout's locked transaction at **APPROVE, MARK PROCESSING and PAID** and refuses with `PAYOUT_RISK_FLAG_HOLD` (HTTP 409). Rejecting or cancelling a payout is never blocked. The hold covers every trader named in the flag, not only the one asking for money.
2. An admin with `RISK_FLAGS_REVIEW` reviews the flag in Admin (`/risk-flags`): **Clear** releases the hold; **Confirm** records a violation and keeps it. The review needs CSRF and a reason of at least 20 characters, carries the flag version (a stale review is refused), is final, and writes the admin audit record (`RISK_FLAG_REVIEW` on `RISK_FLAG`, with the reason) in the same transaction. `RISK_FLAGS_READ` lists and shows flags; the payout screen needs `PAYOUTS_READ`.
3. The release gate then also runs the F-03 compliance checks; clearing a risk flag does not bypass them.

The Admin payout screen lists the flags that currently hold the selected payout's trader, says plainly that the payout is on hold, and links to the evidence. If the flags cannot be loaded it says so and does not imply the trader is clean.

## Operations

### Key rotation

`IDENTITY_LINKAGE_HMAC_KEY_BASE64` is not a keyring. To rotate it: set the new key on API and Worker, then delete every row of `identity_signals` and the `IDENTITY_SIGNAL_SYNC` and `IDENTITY_LINKAGE` rows of `fraud_scan_state`. The next identity scan rebuilds every hash from the source data. Until it finishes, linkage is blind, so run it before approving payouts. Existing flags keep their old truncated hashes as history; they are evidence of what was found, not an index.

The key must be 32 canonical base64 bytes, must not equal an encryption key, and must be set explicitly outside `local` and `test`.

### Erasure

`identity_signals` rows contain only blind-indexed hashes and carry no immutability trigger, so the data-subject erasure function can delete a subject's rows.

### Where to look

| Question                                  | Where                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Why is this trader's payout held?         | Admin, Payouts: the "Risk flags" panel; Admin, Risk flags                                                          |
| Did the Worker scan run?                  | Worker log events `fraud_identity_scan_completed`, `fraud_trade_correlation_completed` (and `_failed`); `fraud_scan_state` |
| Did the pre-approval scan fail?           | API log `FRAUD_USER_SCAN_FAILED`, API error `RISK_FLAG_SCAN_UNAVAILABLE`                                           |
| Which signals could not be decrypted?     | API log `IDENTITY_SIGNAL_DECRYPT_FAILED` (a count; no value, no user id)                                          |

## Known limits

- **Chance matches grow with trading volume.** Standard raised no chance flag on one million random trades, but the number rises with the square of trading density and real traders trade in bursts. Watch the number of new `CROSS_ACCOUNT_*` flags per day after launch; a thin signal-service following will always look like copy trading and is the admin's call (D-40).
- No IP geolocation or ASN source (D-43); no automatic action beyond the payout hold (no auto-fail, no account lock).
- The detector cannot distinguish a shared signal provider from copy trading between friends; the admin decides.
- Hedging within one account (opening opposite positions on the same account) is an Engine rule, not part of this module.
- Competition accounts are read like any other account.

## Tests

| Area                             | File                                                                                                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normalisation, scoring, clusters | [`normalize.test.ts`](../../packages/database/src/operations/fraud/normalize.test.ts), [`identity-linkage.test.ts`](../../packages/database/src/operations/fraud/identity-linkage.test.ts), [`trade-correlation.test.ts`](../../packages/database/src/operations/fraud/trade-correlation.test.ts) |
| Detectors on PostgreSQL          | [`fraud-detection.integration.test.ts`](../../packages/database/src/fraud-detection.integration.test.ts), [`risk-flags.integration.test.ts`](../../packages/database/src/risk-flags.integration.test.ts)                 |
| API: sync, hold, review, audit   | [`fraud.integration.test.ts`](../../apps/api/src/modules/fraud/fraud.integration.test.ts), [`risk-flags.schemas.test.ts`](../../apps/api/src/modules/fraud/risk-flags.schemas.test.ts)                                    |
| Worker                           | [`fraud-detection-worker.test.ts`](../../apps/worker/src/fraud-detection-worker.test.ts), [`fraud-detection-worker.integration.test.ts`](../../apps/worker/src/fraud-detection-worker.integration.test.ts)                |
| Planted scenarios and runtime    | [`tools/test-harness/fraud`](../../tools/test-harness/fraud/): `pnpm --filter @propfirm/test-harness fraud -- scenarios`                                                  |
| Admin                            | [`risk-flags-routes.test.tsx`](../../apps/admin/src/test/risk-flags-routes.test.tsx), [`payout-reconciliation-routes.test.tsx`](../../apps/admin/src/test/payout-reconciliation-routes.test.tsx)                          |
