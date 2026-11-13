#!/usr/bin/env python3
"""Acquire a small, explicitly selected set of pinned CodeQL blobs for human review.

This retrieves source bytes only for paths listed in a reviewer-created CSV.
It never approves files, writes an approval ledger, modifies the corpus, or
authorizes training. Default limit: 1,000 files, 2 MiB per file, 256 MiB total.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

REPOSITORY = "github/codeql"
COMMIT = "d1caf2a1b4e8f0209fa7af81be129278e6dd8f56"
REMOTE = "https://github.com/github/codeql.git"
SHA_RE = re.compile(r"^[0-9a-f]{40}$")
MAX_FILES_HARD = 1000
MAX_BYTES_HARD = 2 * 1024 * 1024
MAX_TOTAL_BYTES_HARD = 256 * 1024 * 1024


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def git(args: list[str], cwd: Path, *, input_bytes: bytes | None = None,
        timeout: int = 900) -> bytes:
    result = subprocess.run(
        ["git", *args], cwd=cwd, input=input_bytes,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        timeout=timeout, check=False
    )
    if result.returncode:
        detail = result.stderr.decode("utf-8", "replace")[-2000:]
        raise RuntimeError(f"git_command_failed:{args[0]}:{detail}")
    return result.stdout


def safe_relative_path(raw: str) -> Path:
    pure = PurePosixPath(raw)
    if pure.is_absolute() or not pure.parts or any(p in ("", ".", "..") for p in pure.parts):
        raise ValueError(f"unsafe_relative_path:{raw!r}")
    if "\\" in raw or "\x00" in raw:
        raise ValueError(f"unsafe_path_character:{raw!r}")
    if not raw.endswith((".ql", ".qll")):
        raise ValueError(f"unsupported_candidate_extension:{raw!r}")
    return Path(*pure.parts)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory-dir", required=True, type=Path)
    parser.add_argument("--selection-csv", required=True, type=Path,
                        help="CSV with exact path and git_blob_sha columns")
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--max-files", type=int, default=1000)
    parser.add_argument("--max-bytes-per-file", type=int, default=MAX_BYTES_HARD)
    parser.add_argument("--max-total-bytes", type=int, default=MAX_TOTAL_BYTES_HARD)
    args = parser.parse_args()

    if not 1 <= args.max_files <= MAX_FILES_HARD:
        raise SystemExit(f"max_files_must_be_1_to_{MAX_FILES_HARD}")
    if not 1 <= args.max_bytes_per_file <= MAX_BYTES_HARD:
        raise SystemExit(f"max_bytes_per_file_must_be_1_to_{MAX_BYTES_HARD}")
    if not 1 <= args.max_total_bytes <= MAX_TOTAL_BYTES_HARD:
        raise SystemExit(f"max_total_bytes_must_be_1_to_{MAX_TOTAL_BYTES_HARD}")

    inventory_dir = args.inventory_dir.expanduser().resolve(strict=True)
    selection_csv = args.selection_csv.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")
    if output == inventory_dir or inventory_dir in output.parents:
        raise SystemExit("output_must_be_separate_from_inventory")
    if output == selection_csv.parent or selection_csv.parent in output.parents:
        raise SystemExit("output_must_not_be_inside_selection_directory")

    inventory_path = inventory_dir / "codeql_file_inventory.json"
    manifest_path = inventory_dir / "manifest.json"
    license_path = inventory_dir / "LICENSE"
    for p in (inventory_path, manifest_path, license_path):
        if not p.is_file():
            raise SystemExit(f"required_inventory_file_missing:{p.name}")

    inv_bytes = inventory_path.read_bytes()
    inv = json.loads(inv_bytes)
    manifest = json.loads(manifest_path.read_bytes())
    license_bytes = license_path.read_bytes()
    if inv.get("repository") != REPOSITORY or inv.get("commit_sha") != COMMIT:
        raise SystemExit("inventory_repository_or_commit_mismatch")
    if manifest.get("inventory_sha256") != sha256(inv_bytes):
        raise SystemExit("inventory_manifest_hash_mismatch")
    if manifest.get("license_sha256") != sha256(license_bytes):
        raise SystemExit("license_manifest_hash_mismatch")
    if inv.get("license", {}).get("sha256") != sha256(license_bytes):
        raise SystemExit("license_inventory_hash_mismatch")
    if inv.get("human_approval_created") is not False or inv.get("training_authorized") is not False:
        raise SystemExit("inventory_must_remain_unapproved")

    candidates = {}
    for item in inv.get("files", []):
        if isinstance(item, dict) and item.get("category") == "CORE_QUERY_OR_LIBRARY_CANDIDATE":
            candidates[item.get("path")] = item.get("git_blob_sha")

    selected = []
    seen = set()
    with selection_csv.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if not {"path", "git_blob_sha"}.issubset(set(reader.fieldnames or [])):
            raise SystemExit("selection_csv_requires_path_and_git_blob_sha_columns")
        for row_number, row in enumerate(reader, 2):
            path_text = (row.get("path") or "").strip()
            blob = (row.get("git_blob_sha") or "").strip()
            relative = safe_relative_path(path_text)
            normalized = relative.as_posix()
            if normalized in seen:
                raise SystemExit(f"duplicate_selection_path_at_row:{row_number}")
            seen.add(normalized)
            if normalized not in candidates:
                raise SystemExit(f"path_not_in_core_candidate_inventory_at_row:{row_number}")
            if not SHA_RE.fullmatch(blob) or candidates[normalized] != blob:
                raise SystemExit(f"blob_sha_mismatch_at_row:{row_number}")
            selected.append((normalized, blob, relative))
    if not selected:
        raise SystemExit("selection_is_empty")
    if len(selected) > args.max_files:
        raise SystemExit(f"selection_exceeds_max_files:{len(selected)}>{args.max_files}")

    output.mkdir(parents=True, exist_ok=True)
    acquired = []
    total_acquired_bytes = 0
    with tempfile.TemporaryDirectory(prefix="axyron-codeql-selected-") as temp:
        work = Path(temp)
        git(["init", "-q"], work)
        git(["remote", "add", "origin", REMOTE], work)
        # Partial clone: only selected blob objects are requested by cat-file below.
        git(["fetch", "--quiet", "--no-tags", "--depth=1", "--filter=blob:none",
             "origin", COMMIT], work, timeout=3600)
        head = git(["rev-parse", "FETCH_HEAD"], work).decode().strip()
        if head != COMMIT:
            raise RuntimeError("pinned_commit_verification_failed")
        for path_text, expected_blob, relative in selected:
            data = git(["cat-file", "blob", expected_blob], work, timeout=900)
            if len(data) > args.max_bytes_per_file:
                raise SystemExit(f"file_exceeds_size_limit:{path_text}:{len(data)}")
            if total_acquired_bytes + len(data) > args.max_total_bytes:
                raise SystemExit(
                    f"selection_exceeds_total_size_limit:{total_acquired_bytes + len(data)}>{args.max_total_bytes}"
                )
            actual_blob = git(["hash-object", "--stdin"], work, input_bytes=data).decode().strip()
            if actual_blob != expected_blob:
                raise RuntimeError(f"git_blob_sha256_identity_mismatch:{path_text}")
            destination = output / "files" / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.resolve().is_relative_to(output) is False:
                raise RuntimeError(f"destination_path_escape:{path_text}")
            destination.write_bytes(data)
            total_acquired_bytes += len(data)
            acquired.append({
                "path": path_text,
                "git_blob_sha": expected_blob,
                "bytes": len(data),
                "content_sha256": sha256(data),
                "file_notice_reviewed": False,
                "third_party_reviewed": False,
                "license_decision": "PENDING_HUMAN_REVIEW",
                "training_eligible": False
            })

    review_manifest = {
        "format": "axyron-codeql-selected-source-review-snapshot-v1",
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "repository": REPOSITORY,
        "commit_sha": COMMIT,
        "input_inventory_sha256": sha256(inv_bytes),
        "license_sha256": sha256(license_bytes),
        "selection_csv_sha256": sha256(selection_csv.read_bytes()),
        "acquired_file_count": len(acquired),
        "max_bytes_per_file": args.max_bytes_per_file,
        "max_total_bytes": args.max_total_bytes,
        "total_acquired_bytes": total_acquired_bytes,
        "files": acquired,
        "source_files_acquired_for_human_review": True,
        "file_notice_review_completed": False,
        "third_party_review_completed": False,
        "human_approval_created": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": "SELECTED_SOURCE_BYTES_ACQUIRED_PENDING_HUMAN_REVIEW"
    }
    manifest_out = output / "selected_source_review_manifest.json"
    manifest_out.write_text(json.dumps(review_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "format": review_manifest["format"],
        "acquired_file_count": len(acquired),
        "total_acquired_bytes": total_acquired_bytes,
        "selection_csv_sha256": review_manifest["selection_csv_sha256"],
        "files": acquired,
        "human_approval_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": review_manifest["decision"],
        "manifest": str(manifest_out)
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
