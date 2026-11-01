# Prop Venturas Codex instructions

Read and preserve [.agents/rules/prop-venturas-standards.md](.agents/rules/prop-venturas-standards.md), [the documentation entry](docs/00-START-HERE.md), and the relevant existing [Prop Venturas skills](.agents/skills/). Existing CTO, security, financial and workflow authority remains authoritative. This file adds repository discovery guidance without copying historical business rules.

## Permanent Prop Venturas Graphify-first policy

Use the project [Graphify skill](.agents/skills/graphify/SKILL.md) for local discovery. Verify `graphify-out/PROP_VENTURAS_PROVENANCE.json` against the actual checkout root and HEAD, inspect source changes and run the provenance check below for content freshness. Do not assume the local checkout matches advertised remote main. Refresh stale graphs locally or fall back to source inspection; neither hooks nor strict search blocking are enabled.

### Graphify repository discovery

Graphify is the preferred first tool for understanding the Prop Venturas codebase when a current local graph exists.

Before every engineering investigation:

1. Understand the task and its scope.
2. Estimate its complexity.
3. Choose the smallest sufficient Graphify query budget.
4. Verify that the graph belongs to the current repository/worktree and is sufficiently current.
5. Query relevant symbols and relationships.
6. Use `graphify explain` or `graphify path` where useful.
7. Open actual implementation files and tests to verify important findings.
8. Reuse context already discovered.
9. Fall back to ordinary source inspection when graph evidence is insufficient.

Graphify is a discovery aid, never the final authority for financial, security or trading behavior.

### Dynamic Graphify query budgets

**No fixed universal query budget.**

Select a query budget dynamically:

| Complexity                                  | Indicative budget |
| ------------------------------------------- | ----------------: |
| Quick function, class, file or route lookup |             1,200 |
| Localized bug investigation                 |             2,000 |
| Feature development                         |             4,000 |
| Multi-service dependencies                  |             6,000 |
| Subsystem architecture                      |             8,000 |
| Large cross-system investigation            |           12,000+ |

These values are guidelines, not mandatory defaults, and should be adjusted based on real task needs.

Rules:

- Start with the smallest sufficient budget.
- Increase only when relevant information is missing.
- Decrease for narrow follow-up queries.
- Prefer multiple focused queries over one massive dump.
- Do not repeat substantially identical queries.
- Reuse previously obtained graph results.
- Never use a large budget for trivial lookups.
- Do not restrict complex investigations to an insufficient budget.
- Monitor actual output size because a requested CLI budget may be approximate.
- Never compromise correctness, testing or security to save tokens.
- Never force a specific budget through global configuration.
- Do not confuse Graphify query output budgets with extraction input chunk budgets.

### Example commands

```bash
GRAPHIFY_BACKEND=none graphify query \
  "Locate evaluation drawdown enforcement" \
  --budget 1200

GRAPHIFY_BACKEND=none graphify query \
  "Trace email verification delivery failure" \
  --budget 2000

GRAPHIFY_BACKEND=none graphify query \
  "Identify Resend authentication and purchase notification dependencies" \
  --budget 4000

GRAPHIFY_BACKEND=none graphify query \
  "Trace weekly billing across API Worker and database" \
  --budget 6000

GRAPHIFY_BACKEND=none graphify query \
  "Analyze Engine risk architecture" \
  --budget 8000
```

Use 12,000+ only for genuinely broad investigations when supported.

### Worktree awareness

Prop Venturas uses multiple independent Git worktrees.

- Never assume a graph from one worktree represents another.
- Prefer a separate local graph for each active worktree.
- If a worktree uses a different commit or uncommitted source, build or refresh its graph locally.
- Do not copy stale graphs into another worktree.
- Never switch branches, reset files or overwrite uncommitted work merely to rebuild a graph.

### Refresh policy

After every completed repository change, including code, tests, documentation, configuration and discovery instructions, refresh the current worktree's graph before reporting the change as complete. This is a standing founder instruction. Also refresh whenever the provenance check reports a stale graph:

```bash
GRAPHIFY_BACKEND=none graphify update .
```

Inspect command compatibility with the installed version. After a successful refresh, validate the graph against the changed implementation, renew provenance with `graph_state.py record`, and run `graph_state.py check`; report `CURRENT` only when that check passes. If files change during extraction, refresh again before recording provenance. Generated ignored Graphify output does not trigger another refresh.

If refresh fails, report the failure and use direct source inspection; do not describe the graph as current or silently skip the refresh. A strict read-only task still prohibits writes: report stale state instead of refreshing under that constraint.

Do not install automatic Git hooks or background watchers unless separately authorized.

Graphification failure must never block required coding, code review, testing or security checks.

### CTO workflow preservation

Keep existing Prop Venturas CTO instructions authoritative.

Preserve:

- Founder-approved business rules
- Trading and risk safeguards
- Weekly billing and renewals
- Affiliate and payout requirements
- Financial decimal precision
- Authentication, KYC and privacy protections
- Database migration integrity
- Existing Git branches and worktrees
- Independent review requirements
- Authorized commit/push/merge gates
- Production deployment prohibition without explicit authorization

Graphify grants no additional implementation or publication permissions.

### Local extraction and compatibility

Build only locally: `GRAPHIFY_BACKEND=none graphify extract . --code-only`. Honor `.gitignore` and `.graphifyignore`; generated `graphify-out/` stays ignored. Never send repository content to an external LLM or enable paid/hosted services for this workflow. Refresh with the backend disabled as shown above. Maintain build provenance after refresh, including absolute worktree root, HEAD and source freshness; keep separate graphs in separate worktrees.

Installed Graphify 0.9.92 documents options in `graphify --help`; subcommand help is incomplete. `--budget` controls approximate query output, not extraction chunks. Prefer exact discovered IDs for ambiguous symbols. Existing Prop Venturas skills remain available. No automatic Git hooks, background watchers, strict Graphify search blocking, universal budget configuration or additional implementation/publication permission is introduced.

### Provenance check

From the current worktree root run:

```bash
/home/prime24/.local/share/graphify/venv/bin/python .agents/skills/graphify/scripts/graph_state.py check
```

This compares the absolute root, HEAD, Graphify version, graph hash, all detected code/document SHA256 hashes (including new/deleted files), and exclusion files with `graphify-out/PROP_VENTURAS_PROVENANCE.json`. A missing record or mismatch means refresh or inspect source directly. After a successful local extraction/update and validation, run the same command with `record` to renew provenance. Recording alone does not validate a build. Do not use `graphify check-update` as a freshness check: in 0.9.92 it only reads a watcher flag and cannot detect source drift without a watcher.

Graphify 0.9.92 `update` also parses Markdown headings locally, even after an initial code-only extraction. This uses no LLM; provenance therefore hashes detected documents as well as code. A focused 1,200-token query was observed to emit about 5,727 Graphify-estimated tokens when all nodes fit and edges were retained. Treat budgets as approximate: narrow seed/context or use `explain` when output grows.
