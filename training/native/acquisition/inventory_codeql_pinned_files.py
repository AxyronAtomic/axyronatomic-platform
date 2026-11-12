#!/usr/bin/env python3
"""Create a pinned, review-only CodeQL source inventory; do not ingest training data."""
from __future__ import annotations
import argparse, hashlib, json, os, tempfile, urllib.request
from datetime import datetime, timezone
from pathlib import Path

REPOSITORY = "github/codeql"
COMMIT = "d1caf2a1b4e8f0209fa7af81be129278e6dd8f56"
API = "https://api.github.com"
RAW = "https://raw.githubusercontent.com/github/codeql/" + COMMIT
UA = "AXYRON-ATOMIC-CodeQL-review-inventory/1.0"

def request_bytes(url: str, accept: str = "application/vnd.github+json") -> tuple[bytes, dict]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with urllib.request.urlopen(req, timeout=120) as response:
        return response.read(), dict(response.headers.items())

def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def atomic_write(path: Path, data: bytes) -> None:
    fd, temp = tempfile.mkstemp(prefix="." + path.name + ".", suffix=".partial", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data); out.flush(); os.fsync(out.fileno())
        os.replace(temp, path)
    except Exception:
        try: os.unlink(temp)
        except FileNotFoundError: pass
        raise

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()
    out = args.output_dir.expanduser().resolve()
    if out.exists() and any(out.iterdir()):
        raise SystemExit("refusing_nonempty_output_directory:" + str(out))
    out.mkdir(parents=True, exist_ok=True)

    # A recursive Git Trees response can be truncated for large repositories.
    # Walk each subtree separately; reject any individual truncated response.
    root_bytes, _ = request_bytes(f"{API}/repos/{REPOSITORY}/git/trees/{COMMIT}")
    root = json.loads(root_bytes)
    if root.get("truncated") is not False:
        raise SystemExit("root_git_tree_truncated_or_missing")
    stack = [{"sha": root.get("sha"), "prefix": ""}]
    visited_trees = set()
    entries = []
    while stack:
        pending = stack.pop()
        tree_sha = pending.get("sha")
        prefix = pending.get("prefix", "")
        visit_key = (tree_sha, prefix)
        if not tree_sha or visit_key in visited_trees:
            continue
        visited_trees.add(visit_key)
        if tree_sha == root.get("sha") and prefix == "":
            node = root
        else:
            subtree_bytes, _ = request_bytes(f"{API}/repos/{REPOSITORY}/git/trees/{tree_sha}")
            node = json.loads(subtree_bytes)
            if node.get("truncated") is not False:
                raise SystemExit("subtree_git_tree_truncated:" + str(tree_sha))
        for item in node.get("tree", []):
            item_path = item.get("path", "")
            item_type = item.get("type")
            if item_type == "tree":
                stack.append({"sha": item.get("sha"), "prefix": prefix + item_path + "/"})
            else:
                entries.append({**item, "path": prefix + item_path})
    candidates = []
    excluded = {"test", "tests", "example", "examples", "benchmark", "benchmarks"}
    for item in entries:
        path = item.get("path", "")
        if item.get("type") != "blob" or not path.endswith((".ql", ".qll")):
            continue
        parts = path.lower().split("/")
        in_core_tree = "ql" in parts and any(p in {"src", "lib"} for p in parts)
        category = "CORE_QUERY_OR_LIBRARY_CANDIDATE" if in_core_tree else "NON_CORE_REVIEW_REQUIRED"
        if any(p in excluded for p in parts):
            category = "TEST_OR_EXAMPLE_EXCLUDED_PENDING_SEPARATE_REVIEW"
        candidates.append({
            "path": path, "git_blob_sha": item.get("sha"), "bytes": item.get("size"),
            "category": category, "human_review_required": True,
            "training_eligible": False
        })
    candidates.sort(key=lambda x: x["path"])

    license_bytes, headers = request_bytes(f"{RAW}/LICENSE", "text/plain")
    if not license_bytes.strip():
        raise SystemExit("empty_license_file")
    license_path = out / "LICENSE"
    atomic_write(license_path, license_bytes)
    inventory = {
        "format": "axyron-codeql-pinned-file-inventory-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "REVIEW_ONLY_NO_SOURCE_CODE_DOWNLOAD_NO_TRAINING_INGESTION",
        "repository": REPOSITORY, "commit_sha": COMMIT,
        "tree_sha": root.get("sha"), "tree_truncated": False,
        "tree_entry_count": len(entries),\n        "subtree_count": len(visited_trees),
        "candidate_file_count": len(candidates),
        "category_counts": {
            name: sum(1 for x in candidates if x["category"] == name)
            for name in sorted({x["category"] for x in candidates})
        },
        "license": {
            "path": "LICENSE", "bytes": len(license_bytes),
            "sha256": sha256(license_bytes),
            "source_url": f"{RAW}/LICENSE"
        },
        "files": candidates,
        "all_human_review_required": True,
        "human_approval_created": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "limitations": [
            "A repository-level MIT statement is not proof that every file or dependency is covered.",
            "The inventory does not fetch source files, inspect file headers, resolve vendored code, or establish legal eligibility.",
            "Review LICENSE and each candidate file, including notices and provenance, before any later acquisition.",
            "CodeQL CLI and engine are separately licensed and are not included."
        ]
    }
    payload = (json.dumps(inventory, ensure_ascii=False, indent=2) + "\n").encode()
    atomic_write(out / "codeql_file_inventory.json", payload)
    manifest = {
        "format": "axyron-codeql-review-snapshot-manifest-v1",
        "repository": REPOSITORY, "commit_sha": COMMIT,
        "inventory_sha256": sha256(payload),
        "license_sha256": sha256(license_bytes),
        "candidate_file_count": len(candidates),
        "human_approval_created": False, "training_authorized": False,
        "corpus_modified": False,
        "decision": "PINNED_FILE_INVENTORY_CREATED_NOT_APPROVED"
    }
    atomic_write(out / "manifest.json", (json.dumps(manifest, indent=2) + "\n").encode())
    print(json.dumps(manifest, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
