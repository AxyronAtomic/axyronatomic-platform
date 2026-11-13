#!/usr/bin/env python3
"""Create a pinned, review-only CodeQL source inventory; do not ingest training data."""
from __future__ import annotations
import argparse, hashlib, json, os, subprocess, tempfile
from datetime import datetime, timezone
from pathlib import Path

REPOSITORY = "github/codeql"
COMMIT = "d1caf2a1b4e8f0209fa7af81be129278e6dd8f56"
REMOTE = "https://github.com/github/codeql.git"

def git(args: list[str], cwd: Path, *, binary: bool = False) -> bytes:
    result = subprocess.run(
        ["git", *args], cwd=cwd, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, timeout=3600, check=False
    )
    if result.returncode:
        detail = result.stderr.decode("utf-8", "replace")[-2000:]
        raise RuntimeError(f"git_command_failed:{args[0]}:{detail}")
    return result.stdout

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

    # Fetch Git objects with blob filtering: commit/tree metadata only, not source files.
    with tempfile.TemporaryDirectory(prefix="axyron-codeql-git-") as temp:
        work = Path(temp)
        git(["init", "-q"], work)
        git(["remote", "add", "origin", REMOTE], work)
        git(["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none",
             "origin", COMMIT], work)
        head = git(["rev-parse", "FETCH_HEAD"], work).decode().strip()
        if head != COMMIT:
            raise RuntimeError(f"pinned_commit_mismatch:expected={COMMIT}:actual={head}")
        tree_sha = git(["rev-parse", f"{COMMIT}^{{tree}}"], work).decode().strip()
        raw = git(["ls-tree", "-r", "-l", "-z", COMMIT, "--",\n                     ":(glob)**/*.ql", ":(glob)**/*.qll"], work)
        entries = []
        for record in raw.split(b"\0"):
            if not record:
                continue
            metadata, raw_path = record.split(b"\t", 1)
            mode, obj_type, blob_sha, size = metadata.decode("ascii").split(" ", 3)
            path = raw_path.decode("utf-8", "surrogateescape")
            entries.append({
                "path": path, "mode": mode, "git_object_type": obj_type,
                "git_blob_sha": blob_sha,
                "bytes": None if size == "-" else int(size)
            })
        license_bytes = git(["show", f"{COMMIT}:LICENSE"], work)
    candidates = []
    excluded = {"test", "tests", "example", "examples", "benchmark", "benchmarks"}
    for item in entries:
        path = item["path"]
        if item["git_object_type"] != "blob" or not path.endswith((".ql", ".qll")):
            continue
        parts = path.lower().split("/")
        in_core_tree = "ql" in parts and any(p in {"src", "lib"} for p in parts)
        category = "CORE_QUERY_OR_LIBRARY_CANDIDATE" if in_core_tree else "NON_CORE_REVIEW_REQUIRED"
        if any(p in excluded for p in parts):
            category = "TEST_OR_EXAMPLE_EXCLUDED_PENDING_SEPARATE_REVIEW"
        candidates.append({
            "path": path, "git_blob_sha": item["git_blob_sha"], "bytes": item["bytes"],
            "category": category, "human_review_required": True,
            "training_eligible": False
        })
    candidates.sort(key=lambda x: x["path"])
    if not license_bytes.strip():
        raise SystemExit("empty_license_file")
    atomic_write(out / "LICENSE", license_bytes)
    inventory = {
        "format": "axyron-codeql-pinned-file-inventory-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "REVIEW_ONLY_NO_SOURCE_CODE_DOWNLOAD_NO_TRAINING_INGESTION",
        "repository": REPOSITORY, "commit_sha": COMMIT,
        "tree_sha": tree_sha, "tree_truncated": False,
        "tree_entry_count": len(entries),\n        "inventory_scope": "ALL_TRACKED_QL_AND_QLL_FILES_MATCHING_GIT_PATHSPECS",
        "candidate_file_count": len(candidates),
        "category_counts": {
            name: sum(1 for x in candidates if x["category"] == name)
            for name in sorted({x["category"] for x in candidates})
        },
        "license": {
            "path": "LICENSE", "bytes": len(license_bytes),
            "sha256": sha256(license_bytes),
            "source_url": f"https://github.com/{REPOSITORY}/blob/{COMMIT}/LICENSE"
        },
        "files": candidates,
        "all_human_review_required": True,
        "human_approval_created": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "limitations": [
            "Git blob filtering is requested; no query/library source file contents are checked out.",
            "A repository-level MIT statement is not proof that every file or dependency is covered.",
            "The inventory does not inspect file headers, resolve vendored code, or establish legal eligibility.",
            "Review LICENSE and each candidate file, including notices and provenance, before any later acquisition.",
            "CodeQL CLI and engine are separately licensed and are not included."
        ]
    }
    payload = (json.dumps(inventory, ensure_ascii=False, indent=2) + "\n").encode()
    atomic_write(out / "codeql_file_inventory.json", payload)
    manifest = {
        "format": "axyron-codeql-review-snapshot-manifest-v1",
        "repository": REPOSITORY, "commit_sha": COMMIT,
        "tree_sha": tree_sha,
        "inventory_sha256": sha256(payload),
        "license_sha256": sha256(license_bytes),
        "candidate_file_count": len(candidates),
        "human_approval_created": False, "training_authorized": False,
        "corpus_modified": False,
        "decision": "PINNED_FILE_INVENTORY_CREATED_NOT_APPROVED"
    }
    atomic_write(out / "manifest.json", (json.dumps(manifest, indent=2) + "\\n").encode())
    print(json.dumps(manifest, indent=2))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
