"""Phase 7 parallel readiness helpers for Rust Book, Go Docs, GitHub CodeQL.

Advances AEE-compatible readiness reporting without re-collecting verified
evidence and without modifying packages/aee/src interfaces. Read-only/planning
utilities only (no acquisition, no incorporation, no execution).
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

PARALLEL_SOURCES = ("rust-book-official", "go-official-docs-examples", "github-codeql-query-source")
DOSSIER_DIR = "data/domain/reviews/owner_decisions/phase7"
PHASE5_INV_DIR = "data/domain/corpus_real/inventories/phase5"


def load_json(path: str | Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def summarize_parallel_readiness(root: str | Path = ".") -> dict[str, Any]:
    root = Path(root)
    out = {"format": "axyron-phase7-parallel-readiness-v1", "sources": {}, "aee_src_modified": False}
    for sid in PARALLEL_SOURCES:
        dossier = root / DOSSIER_DIR / f"{sid}.readiness_dossier.json"
        inv = root / PHASE5_INV_DIR / f"{sid}.phase5.inventory.json"
        item = {"dossier": str(dossier), "dossier_exists": dossier.exists(), "inventory_exists": inv.exists(), "inventory_summary": None}
        if inv.exists():
            try:
                data = load_json(inv)
                item["inventory_summary"] = {
                    "format": data.get("format"),
                    "completeness": data.get("completeness"),
                    "summary": data.get("summary"),
                    "immutable_snapshot": {k: v for k, v in (data.get("immutable_snapshot") or {}).items() if k in ("type", "commit", "repository", "api_tree_truncated", "blob_files_total", "tree_entries_total")},
                }
            except Exception as e:
                item["inventory_summary"] = {"error": str(e)}
        if dossier.exists():
            try:
                d = load_json(dossier)
                item["decision_state"] = d.get("decision_state")
                item["owner_authorization"] = d.get("owner_authorization")
                item["incorporation_authorized"] = d.get("incorporation_authorized")
                item["pending"] = d.get("pending", [])
                item["estimated_progress_percent"] = d.get("estimated_progress_percent", {})
            except Exception as e:
                item["dossier_error"] = str(e)
        out["sources"][sid] = item
    return out


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-phase7-parallel-readiness")
    p.add_argument("--root", default=".")
    p.add_argument("--out", default=None)
    args = p.parse_args(argv)
    out = summarize_parallel_readiness(args.root)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(out, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
