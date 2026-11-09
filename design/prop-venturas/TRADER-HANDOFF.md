# Trader Portal handoff

> **2026-11-08: historical prototype brief; current policy: [rolling model policy](../../docs/01-product/rolling-model-policy.md), [evaluation rules](../../docs/01-product/evaluation-rules.md), [funded rules](../../docs/01-product/funded-rules.md) and [business model](../../docs/01-product/business-model.md).** This brief records design intent for a prototype. Where it names the earlier calendar-billing window, the $9 to $99 prices, flat unlock charges, the 30-day inactivity rule or the unlimited-duration label, that text is retired and the current documents govern. No prototype value is a product, price or policy claim.

Local standalone design artifact. All accounts, events, records, prices, documents,
communications and performance series are **SAMPLE DATA**. No API, credential,
provider, email, order, database or publication operation is performed.

## Page coverage

| Brief   | Prototype route(s)                                                                                           | Interaction and states                                                                                                                                                                                                                                                                                |
| ------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1–A2   | `#/trader/overview`                                                                                          | Shared account selector; distinct equity, floating and realized results; evaluation-state selector; funded account switches to static-risk obligations and omits evaluation targets/daily/trailing rules.                                                                                             |
| A3      | `#/trader/challenges`                                                                                        | Five selectable tiers; weekly prices and exact initial objective amounts; comparison; detailed rules drawer; terms; open/closed/ineligible/unavailable scenarios.                                                                                                                                     |
| A4      | `#/trader/checkout`                                                                                          | Tier-specific order summary; sample valid/invalid/expired/inapplicable/pending coupons; referral context; acknowledgement; eligibility gates. Sample coupon `VENTURA10` applies an illustrative 10% discount.                                                                                         |
| A5      | `#/trader/invoice`                                                                                           | Twelve individually selectable invoice states; nonpayable QR/address placeholder; settlement and account activation explicitly separate. Refresh retains selected demo outcome.                                                                                                                       |
| A6      | `#/trader/subscriptions`                                                                                     | Account-specific plan prices; entitlement and risk separation; selected renewal; Funded activation eligibility dialog; invoice/history links.                                                                                                                                                         |
| A7      | `#/trader/terminal`                                                                                          | Five source-supported symbols; symbol/timeframe controls; side/type/volume/protection ticket; mapped position levels; selected-account positions; pending orders; history/account tabs; modify, partial/full close, cancel; explicit pending/acknowledged/rejected/uncertain/confirmed demo outcomes. |
| A8      | `#/trader/history`                                                                                           | Account-specific selected previews; dates/symbol/side; filtered totals; pagination; execution-detail drawer.                                                                                                                                                                                          |
| A9      | `#/trader/analytics`                                                                                         | Account/time/symbol filters; chart/value toggle; equity distinguished from selected realized series; exact-cent sample totals; daily, cumulative, distribution, symbol and direction breakdowns; history drilldown.                                                                                   |
| A10     | `#/trader/funded`                                                                                            | Static 2% floor; no daily/trailing/target; inactivity clock; billing/KYC/payout/restriction states; lifecycle.                                                                                                                                                                                        |
| A11     | `#/trader/payouts`                                                                                           | KYC-gated request; captured sample eligibility share and minimum; gross/net selection; fixed asset/network; nonpayable wallet confirmation; fixed masked demo password; final review; request/history states.                                                                                         |
| A12     | `#/trader/kyc`                                                                                               | Five-step sample workflow; exact identity/contact contract fields; three canonical sample document slots; format/size errors; shared review state and customer-safe reviewer feedback.                                                                                                                |
| A13     | `#/trader/competitions`, `competition/:id`, `leaderboard/:id`                                                | Discovery/status filter; configured rule/reward map; registration confirmation; live versus finalized rankings; KYC-gated sample reward destination.                                                                                                                                                  |
| A14     | `#/trader/affiliates`                                                                                        | Code copy; recorded commission history; pagination; attribution explanation.                                                                                                                                                                                                                          |
| A15     | `#/trader/support`, `new-ticket`, `ticket/:id`                                                               | Category/subject/description creation; account/payment reference included as description context; shared public replies; owner isolation; resolved/reopen.                                                                                                                                            |
| A16–A17 | `#/trader/profile`, `security`                                                                               | Supported profile fields and validation; session list/activity; individual revoke and all-session confirmation; recovery links.                                                                                                                                                                       |
| A18     | `login`, `register`, `verify-email`, `forgot-password`, `reset-password`, `invalid-reset`, `session-expired` | Complete standalone sample forms and success/error/expiry navigation. Password inputs contain fixed fictional values and never accept or store a real password.                                                                                                                                       |

## Source mappings inspected

- `apps/web/src/app/app.tsx`: complete existing Trader route inventory. The standalone hash names `terminal` and `history` map to source `/app/trading` and `/app/trade-history`.
- `packages/shared/src/challenge-products/index.ts` and `rolling-prices.ts`: five account sizes and the ten approved weekly prices (see the [business model](../../docs/01-product/business-model.md)); the prototype's sample values are not prices.
- `docs/01-product/evaluation-rules.md` plus its source references: current rolling rules (targets, daily and maximum floors, inclusive 35% consistency, no maximum duration, qualification and review authority). The prototype was drawn against an earlier revision; the rolling model policy governs.
- `apps/web/src/routes/weekly-checkout-route.tsx`, `payment-status-route.tsx`, `subscriptions-route.tsx`, `billing-payment-route.tsx`: checkout and billing route boundaries; provider-returned destination; payment/provisioning separation.
- `apps/web/src/lib/trading-api.ts`, `routes/trading-terminal-route.tsx`, `routes/trade-history-route.tsx`, `routes/analytics-route.tsx`: supported market symbols, execution outcomes, decimal-string history and analytics shapes.
- `apps/api/src/modules/compliance/presentation/kyc-api.schemas.ts`, `domain/kyc-upload-limits.ts`, `apps/web/src/routes/kyc-route.tsx`: `firstName`, `lastName`, `dateOfBirth`, `residentialAddress`, two-letter `countryCode`, international `phone`; `GOVERNMENT_ID`, `SELFIE`, `PROOF_OF_ADDRESS`; maximum 10 MB each; UI limits selfie to JPEG/PNG, ID/address JPEG/PNG/PDF.
- `apps/web/src/routes/payouts-route.tsx`, `apps/api/src/modules/payouts/presentation/payout-api.schemas.ts`: requested amount, password confirmation, wallet confirmation; current source UI USDT / TRON_TRC20. Share is labelled a captured eligibility response, with no future sequence inferred.
- `apps/web/src/routes/competition-detail-route.tsx`, `competition-leaderboard-route.tsx`, `lib/competition-api.ts`: configured event rules, official standings and reward boundaries. Values are synthetic event configuration.
- `apps/web/src/lib/trader-settings-api.ts`, `routes/support-new-route.tsx`, `profile-route.tsx`, `security-route.tsx`: supported ticket categories, customer-visible messages, first/last name, country code, marketing consent, read-only email, security events/session controls.
- `apps/api/src/modules/auth/trader/trader-auth.schemas.ts`: registration agreements and fields, email/reset flows and 12–256 character password policy.

## Connected-state contract

- `state.accountId` chooses distinct fixtures. Root account `pnl` is floating;
  `realized` is separate. Position fixture sums are +$92.50, −$130.00 and $0.00
  for PV-25018, PV-10042 and PV-F5008 respectively.
- Shared payment canonical states use `Confirmed`, `Expired`, `Failed`,
  `Settlement uncertain` for Admin compatibility. Trader displays their longer,
  customer-facing invoice equivalents.
- `state.reviewStatus`, `kycStatus` and `payoutStatus` remain shared. KYC uses
  case KYC-481; payout uses PO-1098 on funded account PV-F5008.
- On sample payout submission `state.payoutRequest` captures `gross`, `net`,
  `share`, `asset`, `network` and `destination`. Gross/net are formatted USD
  strings; no financial authority is derived from them.
- New tickets include `traderId:'PV-1042'`, `customer:'Maya Chen'`. Trader list,
  detail, reply and reopen enforce that owner. Messages with `internal:true`
  or `visibility:'INTERNAL_NOTE'` never render in the customer thread.
- A pending/acknowledged/uncertain terminal request sets a persistent local
  unresolved marker. New-order, protection, close and cancel mutation controls
  are disabled and guarded. Explicit sample reconciliation with an unknown
  result keeps the marker blocked; only a final confirmed/rejected observation
  resolves it. The fixture snapshot is not represented as a live ledger.

## Numeric and interaction limits

History and realized analytics are selected **sample previews**, not a complete
account ledger. Selected account fixtures contain 8, 3 and 3 preview trades.
Full-account equity is labelled separately. Preview financial display sums use
exact integer cents (`BigInt`) from decimal strings. Numeric conversion occurs
only for chart geometry. Chart data tables expose all plotted sample points.

Source support was not established for CSV export, affiliate withdrawals,
public affiliate leaderboards, email mutation, trader two-factor setup, automated
indicator configuration or live volume data. These are omitted or visibly
unavailable. Margin/exposure require symbol contracts and a server estimate;
the ticket displays unavailable rather than a fabricated margin amount.

Sample KYC evidence selectors replace actual file uploads. Sample credentials
and nonpayable destination strings replace real secrets and wallet addresses.
No fabricated legal/provider certification or refund promise is present.

`trader.css` uses shared semantic tokens, tablet layout adaptations, a separate
mobile order sheet, stacked detail layouts, responsive tables and reduced-motion
support. The root owns the shared shell, themes, dialogs and keyboard focus.

## Verification performed by Trader implementation agent

- `node --check design/prop-venturas/trader.js` passed.
- Existing local Prettier formatted only `trader.js` and `trader.css`; no install.
- An ephemeral Node smoke rendered all 27 routes across all three accounts
  (81 render combinations), checked internal/foreign ticket exclusion, foreign
  ticket detail denial, disabled modify controls and the unresolved submit guard.
- Static action-name check found no unmatched action in the generated controls.
- Root agent owns rendered browser, responsive/theme and complete cross-portal
  flow verification. The above results are source/local design evidence only.
