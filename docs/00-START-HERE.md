# PIPZORA documentation

PIPZORA is a simulated proprietary trading evaluation platform. This documentation describes the source at `27ea7d8466d40cf6207bb75cc9687e4ee891eead`, fetched from `origin/main` on 2026-10-09. It does not certify production readiness.

The founder identifies [pipzora.online](https://pipzora.online) as the public marketing website. Marketing is a standalone static application; its publication does not establish deployment of the API, Engine, Worker, PostgreSQL, Redis, or trader applications. DOCS-001 authorizes documentation work only and freezes production changes.

## Choose a starting point

| Need                              | Read                                                                                                                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Understand the product            | [Product overview](01-product/product-overview.md), [business model](01-product/business-model.md)                                                                                                                                        |
| Check purchased trading rules     | [Evaluation rules](01-product/evaluation-rules.md), [funded rules](01-product/funded-rules.md)                                                                                                                                            |
| Understand runtime authority      | [System overview](02-architecture/system-overview.md), [service boundaries](02-architecture/service-boundaries.md)                                                                                                                        |
| Develop locally                   | [Local setup](03-development/local-setup.md), [environment variables](03-development/environment-variables.md), [testing](03-development/testing-guide.md)                                                                                |
| Find endpoints and persistence    | [API](04-backend/api-overview.md), [database](04-backend/database.md), [ledger](04-backend/ledger-model.md)                                                                                                                               |
| Work on trading                   | [Engine](05-trading-engine/engine-overview.md), [risk](05-trading-engine/risk-management.md), [realtime](05-trading-engine/realtime-protocol.md)                                                                                          |
| Work on a UI                      | [Trader](06-frontend/trader-dashboard.md), [terminal](06-frontend/trading-terminal.md), [Admin](06-frontend/admin-dashboard.md), [Support](06-frontend/support-dashboard.md)                                                              |
| Work on marketing                 | [Marketing website](06-frontend/marketing-website.md)                                                                                                                                                                                     |
| Trace money and fulfillment       | [Catalog](07-commerce/product-catalog.md), [checkout](07-commerce/checkout-bundles.md), [payments](07-commerce/payment-processing.md), [payouts](07-commerce/payout-processing.md), [no-refund behavior](07-commerce/no-refund-policy.md) |
| Operate an approved release       | [Deployment](08-infrastructure/deployment-overview.md), [monitoring](08-infrastructure/monitoring.md), [incidents](08-infrastructure/incident-runbooks.md)                                                                                |
| Review security                   | [Security architecture](09-security/security-architecture.md), [secrets](09-security/secrets-management.md), [data protection](09-security/data-protection.md)                                                                            |
| Review history and scope          | [Changelog](10-reference/changelog.md), [historical design notes](10-reference/historical-design-notes.md), [current state](11-roadmap/current-state.md)                                                                                  |
| Use repository agent guidance     | [Compatibility and all 13 skills](03-development/agent-skills.md), [Git and review workflow](03-development/development-workflow.md)                                                                                                      |
| Review this documentation rebuild | [Inventory and migration matrix](10-reference/documentation-inventory.md), [DOCS-001 report](10-reference/docs-001-implementation-report.md)                                                                                              |

## Evidence labels

- **IMPLEMENTED**: a reachable source path was inspected. This alone proves neither correctness nor deployment.
- **TESTED WITH EVIDENCE**: name the command, date, environment, result, and limitations. A test file alone is only coverage present.
- **PARTIALLY IMPLEMENTED**: identify the implemented path and the missing boundary.
- **PLANNED**, **DEPRECATED**, **HISTORICAL**, **UNKNOWN**: distinguish proposals, disabled integrations, preserved purchased contracts, and unverified facts.

Executable DOCS-001 results are recorded only in the implementation report. Commands elsewhere are instructions for future development, not claims that they were run.

## Authority and maintenance

Source, purchased rule versions, immutable purchase snapshots, and durable database evidence define implemented behavior. These docs explain that behavior. Report any conflict with an approved business requirement; documentation must never silently authorize a code or historical-contract change.

New sales use One-Step v2 with 40% consistency. Purchased One-Step v1 keeps 50%; earlier multi-phase contracts keep their purchased rules. Financial calculations stay in deterministic backend services using Decimal and PostgreSQL NUMERIC. Browser number conversion is limited to visual chart coordinates.

The protected [third-party notices](../THIRD_PARTY_NOTICES.md), [release audit](../PropFirm-V2-Release-CI-Test-Reliability-Audit.docx), and [same-origin deployment guide](../deploy/SAME-ORIGIN-API.md) remain unchanged. The two old marketing-referenced paths are compatibility records, not competing specifications.

## Consolidated development review

GIT-UNIFY-001 combines structured documentation, accepted marketing hardening, Admin metric evidence navigation and Engine lifecycle refresh. It retains [legacy specifications](10-reference/legacy-specifications.md) and [full shortened contracts](10-reference/retained-contracts/README.md). The [unfinished daily rollover Worker](10-reference/blocked-development/p2-006/README.md) is preserved as source evidence and remains blocked from executable startup. This working tree awaits independent review and CTO acceptance; no commit, push, main merge or deployment is authorized.
