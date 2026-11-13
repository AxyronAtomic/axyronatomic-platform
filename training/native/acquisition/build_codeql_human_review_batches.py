#!/usr/bin/env python3
"""Build metadata-only, review-required CSV packets for pinned CodeQL candidates.

No CodeQL source blobs are fetched or copied. This tool does not approve files,
create an approval ledger, modify the corpus, or authorize training.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "axyron-codeql-human-review-batches-v1"
FIELDS = [
    "batch_number", "record_number", "repository", "commit_sha", "tree_sha",
    "path", "git_blob_sha", "category", "license_path", "license_sha256",
    "source_content_acquired", "file_notice_review", "third_party_review",
    "license_decision", "defensive_relevance", "quality_notes", "reviewer",
    "reviewed_at", "approval_reference", "evidence_uri", "evidence_sha256",
]


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--batch-size", type=int, default=100)
    args = parser.parse_args()

    source = args.inventory_dir.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if not 1 <= args.batch_size <= 500:
        raise SystemExit("batch_size_must_be_between_1_and_500")
    if output == source or source in output.parents:
        raise SystemExit("output_must_be_separate_from_inventory_directory")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    inventory_path = source / "codeql_file_inventory.json"
    manifest_path = source / "manifest.json"
    license_path = source / "LICENSE"
    for path in (inventory_path, manifest_path, license_path):
        if not path.is_file():
            raise SystemExit(f"required_input_missing:{path.name}")

    inventory_bytes = inventory_path.read_bytes()
    manifest_bytes = manifest_path.read_bytes()
    license_bytes = license_path.read_bytes()
    inventory = json.loads(inventory_bytes)
    manifest = json.loads(manifest_bytes)

    if inventory.get("format") != "axyron-codeql-pinned-file-inventory-v1":
        raise SystemExit("unexpected_inventory_format")
    if manifest.get("format") != "axyron-codeql-review-snapshot-manifest-v1":
        raise SystemExit("unexpected_manifest_format")
    if manifest.get("inventory_sha256") != sha256(inventory_bytes):
        raise SystemExit("inventory_manifest_hash_mismatch")
    if manifest.get("license_sha256") != sha256(license_bytes):
        raise SystemExit("license_manifest_hash_mismatch")
    if inventory.get("license", {}).get("sha256") != sha256(license_bytes):
        raise SystemExit("license_inventory_hash_mismatch")
    if inventory.get("human_approval_created") is not False:
        raise SystemExit("inventory_must_not_claim_human_approval")
    if inventory.get("training_authorized") is not False:
        raise SystemExit("inventory_must_not_claim_training_authorization")
    if inventory.get("corpus_modified") is not False:
        raise SystemExit("inventory_must_not_claim_corpus_modification")

    records = inventory.get("files")
    if not isinstance(records, list) or len(records) != inventory.get("candidate_file_count"):
        raise SystemExit("candidate_file_count_or_files_schema_mismatch")
    seen = set()
    for index, row in enumerate(records, 1):
        if not isinstance(row, dict):
            raise SystemExit(f"record_not_object:{index}")
        path = row.get("path")
        blob = row.get("git_blob_sha")
        if not isinstance(path, str) or not path.endswith((".ql", ".qll")):
            raise SystemExit(f"invalid_candidate_path:{index}")
        if path in seen:
            raise SystemExit(f"duplicate_candidate_path:{path}")
        seen.add(path)
        if not isinstance(blob, str) or len(blob) != 40 or any(c not in "0123456789abcdef" for c in blob):
            raise SystemExit(f"invalid_git_blob_sha:{index}")
        if row.get("bytes") is not None or row.get("training_eligible") is not False:
            raise SystemExit(f"candidate_not_metadata_only_or_not_blocked:{index}")
        if row.get("human_review_required") is not True:
            raise SystemExit(f"human_review_not_required:{index}")

    output.mkdir(parents=True, exist_ok=True)
    batches = []
    for offset in range(0, len(records), args.batch_size):
        number = offset // args.batch_size + 1
        chunk = records[offset:offset + args.batch_size]
        filename = f"codeql_human_review_batch_{number:03d}.csv"
        path = output / filename
        with path.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=FIELDS, extrasaction="ignore")
            writer.writeheader()
            for local_index, row in enumerate(chunk, 1):
                writer.writerow({
                    "batch_number": number,
                    "record_number": offset + local_index,
                    "repository": inventory["repository"],
                    "commit_sha": inventory["commit_sha"],
                    "tree_sha": inventory["tree_sha"],
                    "path": row["path"],
                    "git_blob_sha": row["git_blob_sha"],
                    "category": row["category"],
                    "license_path": "LICENSE",
                    "license_sha256": inventory["license"]["sha256"],
                    "source_content_acquired": "NO_METADATA_ONLY",
                    # All human review and evidence fields intentionally remain blank.
                    "file_notice_review": "",
                    "third_party_review": "",
                    "license_decision": "",
                    "defensive_relevance": "",
                    "quality_notes": "",
                    "reviewer": "",
                    "reviewed_at": "",
                    "approval_reference": "",
                    "evidence_uri": "",
                    "evidence_sha256": "",
                })
        batches.append({
            "file": filename,
            "records": len(chunk),
            "sha256": file_sha256(path),
            "first_record_number": offset + 1,
            "last_record_number": offset + len(chunk),
        })

    batch_manifest = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "METADATA_ONLY_HUMAN_REVIEW_WORK_PACKETS_NOT_APPROVAL",
        "repository": inventory["repository"],
        "commit_sha": inventory["commit_sha"],
        "tree_sha": inventory["tree_sha"],
        "input_inventory_sha256": sha256(inventory_bytes),
        "input_license_sha256": sha256(license_bytes),
        "input_candidate_records": len(records),
        "batch_size": args.batch_size,
        "batch_count": len(batches),
        "batches": batches,
        "source_code_contents_acquired": False,
        "human_decisions_populated": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": "REVIEW_PACKETS_CREATED_NOT_APPROVED",
        "instructions": [
            "These packets contain paths and Git blob identifiers only; they do not contain CodeQL source code.",
            "Before legal review, acquire an individual file only through a separately controlled, hash-verified process.",
            "Review repository license scope, per-file notices, vendored and third-party material, provenance, and intended use.",
            "Review candidate technical content for defensive relevance, correctness, safety, duplication, and quality.",
            "Only a genuine human reviewer may fill decision and evidence fields after examining the actual file and applicable rights evidence.",
            "Do not create an approval ledger or authorize training from packet completion alone."
        ]
    }
    manifest_out = output / "codeql_human_review_batches_manifest.json"
    manifest_out.write_text(json.dumps(batch_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "format": FORMAT,
        "input_candidate_records": len(records),
        "batch_size": args.batch_size,
        "batch_count": len(batches),
        "input_inventory_sha256": batch_manifest["input_inventory_sha256"],
        "source_code_contents_acquired": False,
        "human_decisions_populated": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": batch_manifest["decision"],
        "manifest": str(manifest_out)
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
