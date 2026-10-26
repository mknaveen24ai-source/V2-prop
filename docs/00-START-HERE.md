# Prop Venturas documentation

The current public brand is **Prop Venturas**, with the selected website and email domain **propventuras.com**. The [branding notes](03-development/brand-rename.md) describe the completed rename, the historical names it retains as evidence and the external release work it does not cover.

Prop Venturas is a simulated proprietary trading evaluation platform. DOCS-002 reuses the integrated DOCS-001 foundation and describes local main `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187` on 2026-10-11. Local main retains preservation commits and has the same tracked tree as recorded `origin/main`; no fetch was performed. Documentation does not certify production readiness.

The founder reported removing website hosting while retaining the domain of the earlier brand; the Prop Venturas domain is `propventuras.com`. This external action is user-reported; present DNS/Pages/domain operation was not independently verified for either domain. Marketing remains a standalone static source application, separate from API, Engine, Worker, PostgreSQL, Redis and trader deployment. DOCS-002 authorizes local documentation work only and freezes publication/production changes.

**PLISIO — ACTIVE SOURCE IMPLEMENTATION / PRODUCTION OPERATION NOT VERIFIED.** The payment entry path is [processing overview](07-commerce/payment-processing.md) → [Plisio specification](07-commerce/plisio-integration.md) → [security](09-security/payment-security.md) / [fulfillment](07-commerce/order-fulfillment.md). [Provider history](07-commerce/payment-provider-history.md) separates deprecated BTCPay from current incoming payments and outgoing payouts.

## Choose a starting point

| Need                                    | Read                                                                                                                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Understand the product                  | [Product overview](01-product/product-overview.md), [business model](01-product/business-model.md)                                                                                                                                        |
| Check purchased trading rules           | [Evaluation rules](01-product/evaluation-rules.md), [funded rules](01-product/funded-rules.md)                                                                                                                                            |
| Understand runtime authority            | [System overview](02-architecture/system-overview.md), [service boundaries](02-architecture/service-boundaries.md)                                                                                                                        |
| Develop locally                         | [Local setup](03-development/local-setup.md), [environment variables](03-development/environment-variables.md), [testing](03-development/testing-guide.md)                                                                                |
| Find endpoints and persistence          | [API](04-backend/api-overview.md), [database](04-backend/database.md), [ledger](04-backend/ledger-model.md), [KYC and compliance gates](04-backend/compliance-kyc.md), [policy documents](04-backend/policy-documents.md)                                                                                                                               |
| Work on trading                         | [Engine](05-trading-engine/engine-overview.md), [risk](05-trading-engine/risk-management.md), [realtime](05-trading-engine/realtime-protocol.md)                                                                                          |
| Work on a UI                            | [Trader](06-frontend/trader-dashboard.md), [terminal](06-frontend/trading-terminal.md), [Admin](06-frontend/admin-dashboard.md), [Support](06-frontend/support-dashboard.md)                                                              |
| Work on marketing                       | [Marketing website](06-frontend/marketing-website.md)                                                                                                                                                                                     |
| Trace money and fulfillment             | [Catalog](07-commerce/product-catalog.md), [checkout](07-commerce/checkout-bundles.md), [payments](07-commerce/payment-processing.md), [payouts](07-commerce/payout-processing.md), [no-refund behavior](07-commerce/no-refund-policy.md) |
| Operate an approved release             | [Deployment](08-infrastructure/deployment-overview.md), [monitoring](08-infrastructure/monitoring.md), [incidents](08-infrastructure/incident-runbooks.md)                                                                                |
| Review security                         | [Security architecture](09-security/security-architecture.md), [secrets](09-security/secrets-management.md), [data protection](09-security/data-protection.md)                                                                            |
| Review history and scope                | [Changelog](10-reference/changelog.md), [historical design notes](10-reference/historical-design-notes.md), [current state](11-roadmap/current-state.md)                                                                                  |
| Use repository agent guidance           | [Compatibility and all 14 Prop Venturas skills](03-development/agent-skills.md), [Git and review workflow](03-development/development-workflow.md)                                                                                        |
| Review this documentation consolidation | [Inventory and migration matrix](10-reference/documentation-inventory.md), [DOCS-002 report](10-reference/docs-002-implementation-report.md), [historical DOCS-001 report](10-reference/docs-001-implementation-report.md)                |

## Evidence labels

- **IMPLEMENTED**: a reachable source path was inspected. This alone proves neither correctness nor deployment.
- **TESTED WITH EVIDENCE**: name the command, date, environment, result, and limitations. A test file alone is only coverage present.
- **PARTIALLY IMPLEMENTED**: identify the implemented path and the missing boundary.
- **PLANNED**, **DEPRECATED**, **HISTORICAL**, **UNKNOWN**: distinguish proposals, disabled integrations, preserved purchased contracts, and unverified facts.

Executed DOCS-002 results are recorded only in its handoff report. Earlier report counts remain dated historical evidence. Commands elsewhere are instructions for future development, not claims that they were run.

## Authority and maintenance

Source, purchased rule versions, immutable purchase snapshots, and durable database evidence define implemented behavior. These docs explain that behavior. Report any conflict with an approved business requirement; documentation must never silently authorize a code or historical-contract change.

P0-BR-002 uses inclusive 35% consistency for current and existing One-Step development accounts. Universal payouts use six PAID-count tiers (50/60/70/80/90/100%) and a 2% original-funded-size gross minimum. See the [implementation report](10-reference/p0-br-002-implementation-report.md). Financial calculations stay in deterministic backend services using Decimal and PostgreSQL NUMERIC. Browser number conversion is limited to visual chart coordinates.

The protected [third-party notices](../THIRD_PARTY_NOTICES.md), [release audit](../PropFirm-V2-Release-CI-Test-Reliability-Audit.docx), and [same-origin deployment guide](../deploy/SAME-ORIGIN-API.md) remain unchanged. The two old marketing-referenced paths are compatibility records, not competing specifications.

## Consolidated development review

The base integrates structured documentation, accepted marketing hardening, Admin metric evidence navigation and Engine lifecycle refresh. DOCS-002 migrates obsolete specifications through the [54-row disposition matrix](10-reference/documentation-inventory.md), keeping exact original Git history and [full historical compatibility contracts](10-reference/retained-contracts/README.md). The [unfinished daily rollover Worker](10-reference/blocked-development/p2-006/README.md) remains preserved and blocked from executable startup. Only the DOCS-002 documentation worktree awaits Antigravity post-review/CTO acceptance; original main remains unchanged. No commit, push, main merge or deployment is authorized.
