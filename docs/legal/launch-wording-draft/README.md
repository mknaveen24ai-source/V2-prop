# Launch wording for the legal pages — draft folder

**DRAFT for counsel review — not live, not legal advice.** Prepared under founder decision D-83 (2026-11-12), plan row LEGAL-DRAFT. Nothing here goes live until counsel signs off (L-01) and the founder says so. No live page, app file or decision was changed. The wording only restates rules already in `DECISIONS.md`.

## Pages

| Page | Live file | What changes from the pre-launch text |
| --- | --- | --- |
| [terms.md](terms.md) | `apps/marketing/src/routes/terms-route.tsx` | Drops "no purchase, checkout or login", "establishes no purchase, refund, payout, arbitration or jurisdiction terms" and the email-only early-access section. Adds eligibility, products and prices, subscription and closure rules, conduct bans, crypto payments, payout pointer, governing-law placeholders. |
| [privacy.md](privacy.md) | `apps/marketing/src/routes/privacy-route.tsx` | Drops "static pre-launch website" and "does not describe a future trading service". Adds KYC, payment, trading, fraud-signal and acceptance data, processors, retention (D-11), rights (D-46, D-54, D-55). |
| [risk-disclosure.md](risk-disclosure.md) | `apps/marketing/src/routes/risk-disclosure-route.tsx` | Drops the pre-launch notice and "does not offer purchases". Keeps every simulation and risk statement. Adds drawdown limits, forfeiture, payout hold and crypto risk. |
| [refund.md](refund.md) | `apps/marketing/src/routes/refund-route.tsx` | Replaces "not published yet" with the no-refund text and forfeiture rule. |
| [payout-terms.md](payout-terms.md) | `apps/marketing/src/routes/payout-terms-route.tsx` | Replaces "not published yet" with eligibility, split, amounts, rails and hold rules. |

Not drafted: affiliate terms and competition terms (LEGAL_REVIEW.md D7, D8). No live page exists for them. Affiliate figures are in DECISIONS.md D-73 if counsel wants a page. Other marketing pages that still say pre-launch or "in development" (`platform-route.tsx:48,111`, `editorial.tsx:96-140`, `metadata.tsx:16`, `site.ts:10,74,79`, `evaluation-catalog.ts` availability, `early-access-dialog.tsx:60`) are product copy, not legal pages. They need a launch edit by the founder at go-live. Also `apps/marketing/src/data/policies.ts` replaces the built-in text with published versions (D-52). The final text goes live through the policy-document publish flow, not by editing the route files.

## Placeholders for counsel or the founder (19)

| Id | Needed |
| --- | --- |
| P01 | Operating entity legal name (D-09: "offshore entity", not named) |
| P02 | Registered address |
| P03 | Governing law and jurisdiction (D-09 gives none) |
| P04 | Dispute forum or arbitration |
| P05 | Limitation of liability |
| P06 | Confirm contact mailbox `founder@propventuras.com` (value from `apps/marketing/src/data/site.ts:1`, live pages say "subject to mailbox setup") |
| P07 | Data protection or grievance officer, response times, regulator complaint route |
| P08 | Retention for support email, security logs, hosting logs, marketing consent (D-11 sets only KYC and ledger) |
| P09 | Named processors, hosting provider and region (D-16 type only, provider not chosen) |
| P10 | Version and effective date of each page |
| P11 | Statutory consumer and cooling-off rights that survive "no refund" |
| P12 | Tax responsibility on payouts |
| P13 | Regulator, crypto-risk and breach-notification statements |
| P14 | Counsel confirmation of the restricted-country list and occupied-Ukraine wording (D-41 says counsel confirms) |
| P15 | Wrong-amount or late-payment outcome and payout processing time |
| P16 | Suspension, termination, hold and refusal discretion, notice and appeal; forfeiture on closure after a rule breach |
| P17 | Lawful basis per purpose, automated-hold wording, cross-border transfers |
| P18 | EU or UK representative, if EU or UK users are accepted |
| P19 | Confirm no automatic charging exists (LEGAL_REVIEW.md M1 says "auto-renewing"; the draft describes manual renewal) |

## Rule or figure to decision

| Rule or figure in the wording | Decision |
| --- | --- |
| Simulated trading, virtual balances | LEGAL_REVIEW.md C1 (live risk page text, kept) |
| One-Step 12%, Two-Step 6% + 6%, 35% inclusive consistency, five sizes | D-73 plan values (spec W4) |
| Daily drawdown 2% of EOD equity at 00:00 UTC, no intraday ratchet | D-73 D1, D2; D-02 (UTC) |
| Trailing maximum drawdown 4%, no lock | D-73 D3; D-03 |
| Two-Step phase 2 resets to original size | D-73 D4 |
| Breach wins over target | D-04; D-73 D15 |
| Ten weekly prices | D-73 "Evaluation prices (§9.1)", values from spec §9.1 |
| Funded fee schedule follows evaluation origin | D-73 D5 |
| New prices apply to next invoice | D-73 D14 |
| 168-hour weeks, 1 to 4, any day, late renewal | Spec W1 (D-73 context; LEGAL_REVIEW.md §1) |
| Expiry stops trading, genuine-price liquidation | Spec W2 |
| 240-hour inactivity and unpaid closure, forfeiture | Spec W3; `docs/07-commerce/no-refund-policy.md` |
| Funded static floor 98% | Spec W6; D-73 D12 |
| Payout eligibility 102%, any day | Spec W7; D-73 payout rules |
| Split 60/70/80/90/100 by PAID count | D-06 |
| Payouts 1-5 all profit, partial from 2% of principal, never below principal | D-73 D12 |
| Accepted payout locks trading, closure keeps approved obligation | Spec W8 |
| Manual USDT (TRC20, ERC20, BEP20) and BTC; no cap | D-05 |
| USDT sent equals net, firm pays fee; BTC rate recorded | D-48 |
| KYC before funding or payout, 18+, restricted countries | D-08 |
| Countries US, CU, IR, KP, SY, MM, RU, BY | D-41 |
| Sanctions and PEP attestation | D-17, D-42 |
| Hedging, cross-person and mirror bans; hold and review | D-07, D-40, D-50 (D-50 revises D-39) |
| News trading allowed on evaluation | `docs/01-product/evaluation-rules.md` NEWS-RULES-001 (no D-number) |
| 10 per checkout, $2M Funded capital cap | D-18 |
| Re-acceptance on material version | D-09, D-74 |
| Checkout accepts Terms, Refund, Risk | D-49 |
| NOWPayments, crypto only | D-78 X15, NP-R3, LEGAL_REVIEW.md Billing row |
| KYC 5 years, ledger 7 years, anonymise on erasure | D-11 |
| Export as encrypted ZIP, 7-day link | D-46 |
| Erasure refused for open risk flag or unpaid Funded profit | D-54, D-55 |
| No error tracking on marketing site | D-32 |

## Found, not changed

- The live terms page says Two-Step is offered, while one earlier commit ("One-Step only", memory note 28abd53) removed it. D-73 and D-78 S7-R2 approve Two-Step prices and sale. The drafts follow D-73. The founder should confirm Two-Step launches.
- The live risk page says daily drawdown rollover and news-data coverage "remain subject to launch verification". That is an engineering readiness claim. The draft drops it. Counsel and founder should confirm it is true at launch.
- Live risk page links to "pre-launch website terms". The draft links to the Terms of Service.
- `no-refund-policy.md` notes a `REFUNDED` payment status still exists in the app. It supports no refund flow (LEGAL_REVIEW.md §1).
- No rule contradiction with DECISIONS.md was found in the five live pages. D-74 notes competitions' daily basis (D-63) is an open founder question. The drafts say nothing about competitions.
