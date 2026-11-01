---
name: graphify
description: Discover Prop Venturas code symbols, source locations and cross-module relationships using the current worktree's local Graphify graph; verify findings in implementation and tests.
---

# Prop Venturas Graphify discovery

Read the [project Graphify policy](../../../AGENTS.md) and preserve the existing Prop Venturas standards and task authorization. Use the installed `graphify` executable (this machine: `/home/prime24/.local/bin/graphify`, isolated Python environment).

Before discovery, establish task scope and complexity, then check the graph's repository/worktree, HEAD and source freshness. `graphify-out/PROP_VENTURAS_PROVENANCE.json` records the initial build identity; compare its root and HEAD with `pwd -P` and `git rev-parse HEAD`, inspect source changes, and run the provenance check below for content freshness. The initial provenance is historical after a refresh; update it when rebuilding. A graph belonging to another checkout or stale source cannot establish current behavior.

Run focused `GRAPHIFY_BACKEND=none graphify query "<question>" --budget <chosen-budget>` queries. Choose budgets dynamically using AGENTS.md; reuse results and inspect actual output size. Use discovered exact node IDs with `graphify explain "<id>"` and `graphify path "<id-A>" "<id-B>"`; try `--undirected` only when that interpretation is useful and label it. Resolve ambiguous names rather than guessing. Read actual files/tests to verify important claims, and use ordinary source inspection whenever graph evidence is insufficient.

Build with `GRAPHIFY_BACKEND=none graphify extract . --code-only`. Standing founder instruction: refresh after every completed repository change (code, tests, documentation, configuration or discovery instructions) with `GRAPHIFY_BACKEND=none graphify update .` before reporting completion; this version supports both commands. Validate the refreshed graph against the changed implementation, renew provenance with `graph_state.py record`, then require `graph_state.py check` to report `CURRENT`. If source changes during extraction, refresh again before recording. Generated ignored Graphify output does not trigger another refresh. If refresh fails or a strict read-only task prohibits writes, report the stale state and inspect source directly. Honor `.gitignore` and `.graphifyignore`; never include secrets, private KYC, dumps, dependency/build output, logs or temporary files. Keep graph outputs local and ignored. Do not enable LLM backends, hosted services, automatic hooks, watchers or strict search blocking. Graph failure must not block coding, review, testing or security work. No system Python changes, application mutation or Git publication is authorized by this skill.

Graphify 0.9.92 exposes detailed options in `graphify --help`; several subcommand `--help` forms are placeholders or interpret `--help` as a query. Use the global help when subcommand help is insufficient. Query budgets are output limits, distinct from extraction `--token-budget`. TypeScript AST relationships can be incomplete or ambiguous; SQL tables/FKs are parsed with the installed `sql` extra, without a database connection.

### Provenance check

From the current worktree root run:

```bash
/home/prime24/.local/share/graphify/venv/bin/python .agents/skills/graphify/scripts/graph_state.py check
```

This compares the absolute root, HEAD, Graphify version, graph hash, all detected code/document SHA256 hashes (including new/deleted files), and exclusion files with `graphify-out/PROP_VENTURAS_PROVENANCE.json`. A missing record or mismatch means refresh or inspect source directly. After a successful local extraction/update and validation, run the same command with `record` to renew provenance. Recording alone does not validate a build. Do not use `graphify check-update` as a freshness check: in 0.9.92 it only reads a watcher flag and cannot detect source drift without a watcher.

Graphify 0.9.92 `update` also parses Markdown headings locally, even after an initial code-only extraction. This uses no LLM; provenance therefore hashes detected documents as well as code. A focused 1,200-token query was observed to emit about 5,727 Graphify-estimated tokens when all nodes fit and edges were retained. Treat budgets as approximate: narrow seed/context or use `explain` when output grows.
