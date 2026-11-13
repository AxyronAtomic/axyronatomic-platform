#!/usr/bin/env python3
"""Verify a CodeQL review-only inventory and its manifest without approving data."""
from __future__ import annotations
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
GIT_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
EXPECTED_FORMAT = "axyron-codeql-pinned-file-inventory-v1"
EXPECTED_MANIFEST = "axyron-codeql-review-snapshot-manifest-v1"

def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory-dir", required=True, type=Path)
    args = parser.parse_args()
    root = args.inventory_dir.expanduser().resolve()
    errors: list[str] = []
    required = ("LICENSE", "codeql_file_inventory.json", "manifest.json")
    missing = [name for name in required if not (root / name).is_file()]
    if missing:
        print(json.dumps({"decision": "AUDIT_FAILED", "missing_files": missing}, indent=2))
        return 2

    license_bytes = (root / "LICENSE").read_bytes()
    inventory_bytes = (root / "codeql_file_inventory.json").read_bytes()
    manifest_bytes = (root / "manifest.json").read_bytes()
    try:
        inventory = json.loads(inventory_bytes)
        manifest = json.loads(manifest_bytes)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        print(json.dumps({"decision": "AUDIT_FAILED", "error": str(exc)}, indent=2))
        return 2

    if manifest.get("format") != EXPECTED_MANIFEST:
        errors.append("manifest_format_mismatch")
    if inventory.get("format") != EXPECTED_FORMAT:
        errors.append("inventory_format_mismatch")
    if manifest.get("inventory_sha256") != digest(inventory_bytes):
        errors.append("inventory_sha256_mismatch")
    if manifest.get("license_sha256") != digest(license_bytes):
        errors.append("license_sha256_mismatch")
    if inventory.get("license", {}).get("sha256") != digest(license_bytes):
        errors.append("inventory_license_sha256_mismatch")
    if inventory.get("license", {}).get("bytes") != len(license_bytes):
        errors.append("license_size_mismatch")
    if manifest.get("repository") != inventory.get("repository"):
        errors.append("repository_mismatch")
    if manifest.get("commit_sha") != inventory.get("commit_sha"):
        errors.append("commit_mismatch")
    if manifest.get("tree_sha") != inventory.get("tree_sha"):
        errors.append("tree_mismatch")
    if not GIT_SHA_RE.fullmatch(str(inventory.get("commit_sha", ""))):
        errors.append("invalid_commit_sha")
    if not GIT_SHA_RE.fullmatch(str(inventory.get("tree_sha", ""))):
        errors.append("invalid_tree_sha")
    if inventory.get("tree_truncated") is not False:
        errors.append("tree_not_confirmed_complete")

    files = inventory.get("files")
    if not isinstance(files, list):
        files = []
        errors.append("files_not_a_list")
    paths = [x.get("path") for x in files if isinstance(x, dict)]
    if len(paths) != len(files):
        errors.append("malformed_file_record")
    if len(paths) != len(set(paths)):
        errors.append("duplicate_paths")
    for item in files:
        if not isinstance(item, dict):
            continue
        path = item.get("path")
        if not isinstance(path, str) or not path.endswith((".ql", ".qll")):
            errors.append("invalid_candidate_path")
        if not GIT_SHA_RE.fullmatch(str(item.get("git_blob_sha", ""))):
            errors.append("invalid_git_blob_sha")
        if item.get("bytes") is not None:
            errors.append("source_blob_bytes_present")
        if item.get("human_review_required") is not True:
            errors.append("human_review_not_required")
        if item.get("training_eligible") is not False:
            errors.append("candidate_marked_training_eligible")
    actual_counts: dict[str, int] = {}
    for item in files:
        if isinstance(item, dict):
            category = item.get("category")
            actual_counts[category] = actual_counts.get(category, 0) + 1
    if inventory.get("candidate_file_count") != len(files):
        errors.append("candidate_file_count_mismatch")
    if manifest.get("candidate_file_count") != len(files):
        errors.append("manifest_candidate_count_mismatch")
    if inventory.get("category_counts") != actual_counts:
        errors.append("category_counts_mismatch")
    if not isinstance(inventory.get("tree_entry_count"), int) or inventory["tree_entry_count"] < len(files):
        errors.append("tree_entry_count_invalid")
    if not isinstance(inventory.get("visited_tree_count"), int) or inventory["visited_tree_count"] < 1:
        errors.append("visited_tree_count_invalid")

    # These are hard safety invariants: this audit must never approve or mutate corpus state.
    for key in ("human_approval_created", "approval_ledger_created", "training_authorized", "corpus_modified"):
        if inventory.get(key) is not False:
            errors.append(f"unsafe_inventory_flag:{key}")
    for key in ("human_approval_created", "training_authorized", "corpus_modified"):
        if manifest.get(key) is not False:
            errors.append(f"unsafe_manifest_flag:{key}")
    if manifest.get("decision") != "PINNED_FILE_INVENTORY_CREATED_NOT_APPROVED":
        errors.append("manifest_decision_mismatch")

    report = {
        "format": "axyron-codeql-inventory-integrity-audit-v1",
        "repository": inventory.get("repository"),
        "commit_sha": inventory.get("commit_sha"),
        "candidate_file_count": len(files),
        "tree_entry_count": inventory.get("tree_entry_count"),
        "visited_tree_count": inventory.get("visited_tree_count"),
        "inventory_sha256": digest(inventory_bytes),
        "license_sha256": digest(license_bytes),
        "category_counts": actual_counts,
        "errors": errors,
        "human_review_completed": False,
        "human_approval_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": "INTEGRITY_AUDIT_PASSED_REVIEW_STILL_REQUIRED" if not errors else "AUDIT_FAILED"
    }
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if not errors else 1

if __name__ == "__main__":
    raise SystemExit(main())
