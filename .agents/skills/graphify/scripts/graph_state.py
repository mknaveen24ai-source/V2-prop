"""Record a verified local offline build, or check its identity and source hashes.
Run with Graphify's isolated Python. Recording is only valid after a successful
extract/update and source validation; it does not itself prove extraction quality.
"""
import argparse
from datetime import datetime, timezone
import hashlib
import importlib.metadata
import json
from pathlib import Path
import subprocess

from graphify.detect import detect


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def state(root):
    graph = root / "graphify-out/graph.json"
    # Disable Workspace export explicitly; hash code and docs because update also adds local Markdown AST nodes.
    files = detect(root, google_workspace=False)["files"]
    corpus = files.get("code", []) + files.get("document", [])
    sources = {str(Path(p).relative_to(root)): sha(Path(p)) for p in corpus}
    return {
        "root": str(root),
        "head": subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip(),
        "graphify_version": importlib.metadata.version("graphifyy"),
        "graph_sha256": sha(graph),
        "source_sha256": dict(sorted(sources.items())),
        "exclusion_sha256": {p: sha(root / p) for p in [".gitignore", ".graphifyignore"] if (root / p).exists()},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["record", "check"])
    parser.add_argument("--root", type=Path, default=Path.cwd())
    args = parser.parse_args()
    root = args.root.resolve()
    path = root / "graphify-out/PROP_VENTURAS_PROVENANCE.json"
    current = state(root)
    if args.mode == "record":
        current["recorded_at_utc"] = datetime.now(timezone.utc).isoformat()
        path.write_text(json.dumps(current, indent=2) + "\n")
        print(f"RECORDED: {root}, HEAD {current['head']}, {len(current['source_sha256'])} source files")
        return 0
    if not path.exists():
        print(f"MISSING PROVENANCE RECORD: {path.relative_to(root)}; refresh the graph locally, validate it, then run `record`")
        return 1
    previous = json.loads(path.read_text())
    differences = [key for key in current if current[key] != previous.get(key)]
    if differences:
        print("STALE OR DIFFERENT GRAPH: " + ", ".join(differences))
        return 1
    print(f"CURRENT: {root}, HEAD {current['head']}, {len(current['source_sha256'])} source files")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
