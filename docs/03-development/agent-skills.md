# Repository agent skills and compatibility

**Status:** 13 source-specific skills in `.agents/skills/<name>/SKILL.md`, plus one verified-format workspace standards rule. Only Markdown files are created; no agent configuration, package or runtime permission is changed.

## Compatibility evidence

On 2026-10-09 the installed CLI reports `codex-cli 0.150.1`. Its installed native executable contains repository discovery references to `.agents/skills` and `SKILL.md`. Official [OpenAI local skill documentation](https://learn.chatgpt.com/docs/build-skills) confirms repository discovery and required name/description frontmatter.

Installed Antigravity product metadata identifies IDE 2.5.5 (editor base 1.107.0; extension 0.2.0). Its language server includes `.agents/skills`, hierarchical `.agents/rules/*.md`, SKILL.md and rule-trigger support; its editor registers the rule path. Official [Antigravity skills](https://antigravity.google/docs/skills?app=antigravity-ide) and [rules](https://www.antigravity.google/docs/rules/) describe these discovery locations and required trigger frontmatter.

The standards rule uses `trigger: always_on` with description. Skills use only required `name` and `description` fields. Runtime startup/discovery in a newly opened Antigravity workspace was **NOT RUN**; path/parser support evidence must not be called an observed activation. Open this documentation worktree as the workspace and inspect Customizations during independent review.

Codex's `.agents/skills` discovery does not by itself imply loading Antigravity's `.agents/rules`. Codex-compatible safety instructions therefore remain independently present in each relevant skill and linked workflow. Other agents can read the Markdown explicitly; automatic discovery is tool/version-dependent.

## Skill catalog

| Skill                                                                                        | Trigger and canonical entry                                        |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [pipzora-repository-navigation](../../.agents/skills/pipzora-repository-navigation/SKILL.md) | Locate implementation, docs and ownership before bounded work      |
| [pipzora-architecture](../../.agents/skills/pipzora-architecture/SKILL.md)                   | Service boundaries, communication and architectural changes/review |
| [pipzora-trading-engine](../../.agents/skills/pipzora-trading-engine/SKILL.md)               | Orders, execution, hot state and restart/recovery                  |
| [pipzora-risk-management](../../.agents/skills/pipzora-risk-management/SKILL.md)             | Drawdown, breaches, qualification and purchased-rule semantics     |
| [pipzora-database](../../.agents/skills/pipzora-database/SKILL.md)                           | Schemas, migrations, transactions and durable history              |
| [pipzora-api-development](../../.agents/skills/pipzora-api-development/SKILL.md)             | Actual controllers/contracts, ownership and mutation security      |
| [pipzora-frontend](../../.agents/skills/pipzora-frontend/SKILL.md)                           | Trader/Admin/Support/marketing UI with exact authority boundaries  |
| [pipzora-design-system](../../.agents/skills/pipzora-design-system/SKILL.md)                 | Shared tokens/primitives/brand and interface states                |
| [pipzora-testing](../../.agents/skills/pipzora-testing/SKILL.md)                             | Scoped executable verification and evidence reporting              |
| [pipzora-security](../../.agents/skills/pipzora-security/SKILL.md)                           | Auth, permissions, secrets, sensitive data and security review     |
| [pipzora-deployment](../../.agents/skills/pipzora-deployment/SKILL.md)                       | Deployment review/preparation under explicit release scope         |
| [pipzora-documentation](../../.agents/skills/pipzora-documentation/SKILL.md)                 | Source-grounded docs migration, links and historical preservation  |
| [pipzora-git-workflow](../../.agents/skills/pipzora-git-workflow/SKILL.md)                   | Authorized exact commit/push/PR/merge and worktree preservation    |

Read [workspace standards](../../.agents/rules/pipzora-standards.md) for source authority, historical/financial invariants and review/freeze policy. These files do not authorize new actions or override the user's explicit scope.

## Validation and handoff

Validate frontmatter names/descriptions against folder names, all canonical links/source paths, concise triggers and domain-specific procedures. The installed skill-creator quick validator checks metadata/scaffold hygiene; it does not prove behavior. Record actual validator/link/format/scope results in [DOCS-001 report](../10-reference/docs-001-implementation-report.md).

No generated agent YAML, script, asset, install, global skill/config change or dependency is needed for this library. If an agent fails discovery, inspect its version/workspace root and report the limitation before changing unsupported configuration.
