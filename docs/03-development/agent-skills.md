# Repository agent skills and compatibility

**Status:** 14 PIPZORA skills in `.agents/skills/<name>/SKILL.md`: the 13 DOCS-001 skills plus the DOCS-002 payment skill. The separately installed upstream shadcn skill remains intact, giving 15 repository SKILL.md files in total. The standards rule is Markdown; no runtime agent configuration changed.

## Scope and discovery evidence

Skills have required `name` and `description` frontmatter, explicit domain triggers, authoritative source paths, safety limits and validation guidance. Compatible agents can read these files from the opened repository/worktree. This task verifies file placement/metadata/links; **automatic discovery or activation in a freshly opened Codex/Antigravity workspace was NOT RUN**.

The [DOCS-001 report](../10-reference/docs-001-implementation-report.md) records earlier CLI/IDE discovery investigations. Those dated observations are historical, not a DOCS-002 check of installed versions or a guarantee for every agent. Antigravity's `.agents/rules` mechanism is separate from Codex skill loading; each skill therefore carries its relevant source/scope invariants independently. No invented installer, unsupported agent YAML or global configuration is needed here.

## Skill catalog

| Skill                                                                                        | Trigger and canonical entry                                                                         |
| -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [pipzora-repository-navigation](../../.agents/skills/pipzora-repository-navigation/SKILL.md) | Locate implementation, docs and ownership before bounded work.                                      |
| [pipzora-architecture](../../.agents/skills/pipzora-architecture/SKILL.md)                   | Service boundaries, data flow and architecture.                                                     |
| [pipzora-trading-engine](../../.agents/skills/pipzora-trading-engine/SKILL.md)               | Execution, hot state, restart and liquidation recovery.                                             |
| [pipzora-risk-management](../../.agents/skills/pipzora-risk-management/SKILL.md)             | Drawdown, qualification and purchased rules.                                                        |
| [pipzora-database](../../.agents/skills/pipzora-database/SKILL.md)                           | Schema, migrations, transactions and durable history.                                               |
| [pipzora-api-development](../../.agents/skills/pipzora-api-development/SKILL.md)             | Controller/contracts, ownership and mutation security.                                              |
| [pipzora-payment-integration](../../.agents/skills/pipzora-payment-integration/SKILL.md)     | Plisio callbacks, exact payment binding, settlement and recovery; CTO review before source changes. |
| [pipzora-frontend](../../.agents/skills/pipzora-frontend/SKILL.md)                           | Trader/Admin/Support/static marketing interfaces.                                                   |
| [pipzora-design-system](../../.agents/skills/pipzora-design-system/SKILL.md)                 | Shared primitives/tokens/brand and interface states.                                                |
| [pipzora-testing](../../.agents/skills/pipzora-testing/SKILL.md)                             | Bounded verification and evidence reporting.                                                        |
| [pipzora-security](../../.agents/skills/pipzora-security/SKILL.md)                           | Auth, secrets, private data and security review.                                                    |
| [pipzora-deployment](../../.agents/skills/pipzora-deployment/SKILL.md)                       | Source/deployment preparation under explicit release scope.                                         |
| [pipzora-documentation](../../.agents/skills/pipzora-documentation/SKILL.md)                 | Source-grounded migration, navigation and preservation.                                             |
| [pipzora-git-workflow](../../.agents/skills/pipzora-git-workflow/SKILL.md)                   | Explicitly authorized exact Git delivery and worktree preservation.                                 |

Read [workspace standards](../../.agents/rules/pipzora-standards.md) and [review/Git workflow](development-workflow.md). Skills/rules do not override the user's instructions or grant new authorization. The upstream [shadcn skill](../../.agents/skills/shadcn/SKILL.md) is separate and unchanged.

## Validation and handoff

Audit every PIPZORA entry for source paths, provider/policy contradictions and discriminating triggers. Run the installed skill-creator `quick_validate.py` when available, then check source links, formatting and scope. Metadata validation cannot prove agent behavior; inspect actual workspace discovery during Antigravity review. DOCS-002 results are in the [handoff report](../10-reference/docs-002-implementation-report.md).
