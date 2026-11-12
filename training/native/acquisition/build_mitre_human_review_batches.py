#!/usr/bin/env python3
"""Create bounded CSV work packets for genuine human review of MITRE objects.

Blank decision/evidence columns are intentional. This utility never approves
records, creates an approval ledger, or makes any record training-eligible.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "axyron-mitre-human-review-batches-v1"
FIELDS = [
    "batch_number", "record_number", "source_domain", "source_dataset",
    "source_stix_id", "source_stix_type", "name", "description",
    "source_object_sha256", "attack_external_ids", "external_reference_count",
    "external_reference_source_names", "object_marking_refs", "review_priority",
    "reviewer", "reviewed_at", "human_decision", "rights_basis",
    "quality_notes", "approval_reference", "evidence_uri", "evidence_sha256",
]


def digest_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_jsonl(path: Path) -> list[dict]:
    result = []
    with path.open(encoding="utf-8") as stream:
        for line_no, line in enumerate(stream, 1):
            if not line.strip():
                raise ValueError(f"blank_line:{line_no}")
            item = json.loads(line)
            if not isinstance(item, dict):
                raise ValueError(f"record_not_object:{line_no}")
            if item.get("training_eligible") is not False:
                raise ValueError(f"unexpected_training_eligibility:{line_no}")
            if item.get("review_status") != "HUMAN_REVIEW_REQUIRED_NOT_APPROVED":
                raise ValueError(f"unexpected_review_status:{line_no}")
            result.append(item)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--queue", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--batch-size", type=int, default=100)
    args = parser.parse_args()
    queue_path = args.queue.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if args.batch_size < 1 or args.batch_size > 500:
        raise SystemExit("batch_size_must_be_between_1_and_500")
    if output == queue_path.parent or queue_path.parent in output.parents:
        raise SystemExit("output_must_not_be_inside_queue_source_directory")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    records = load_jsonl(queue_path)
    seen = set()
    for row in records:
        key = (row.get("source_dataset"), row.get("source_stix_id"))
        if not all(key) or key in seen:
            raise ValueError(f"missing_or_duplicate_source_identity:{key}")
        seen.add(key)

    output.mkdir(parents=True, exist_ok=True)
    batches = []
    for offset in range(0, len(records), args.batch_size):
        batch_no = offset // args.batch_size + 1
        chunk = records[offset:offset + args.batch_size]
        filename = f"mitre_human_review_batch_{batch_no:03d}.csv"
        path = output / filename
        with path.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=FIELDS, extrasaction="ignore")
            writer.writeheader()
            for local_index, row in enumerate(chunk, 1):
                writer.writerow({
                    "batch_number": batch_no,
                    "record_number": offset + local_index,
                    "source_domain": row.get("source_domain"),
                    "source_dataset": row.get("source_dataset"),
                    "source_stix_id": row.get("source_stix_id"),
                    "source_stix_type": row.get("source_stix_type"),
                    "name": row.get("name"),
                    "description": row.get("description"),
                    "source_object_sha256": row.get("source_object_sha256"),
                    "attack_external_ids": json.dumps(row.get("attack_external_ids", []), ensure_ascii=False),
                    "external_reference_count": row.get("external_reference_count", 0),
                    "external_reference_source_names": json.dumps(row.get("external_reference_source_names", []), ensure_ascii=False),
                    "object_marking_refs": json.dumps(row.get("object_marking_refs", []), ensure_ascii=False),
                    "review_priority": row.get("review_priority"),
                    # Human-only columns deliberately remain empty.
                })
        batches.append({
            "batch_number": batch_no,
            "file": filename,
            "records": len(chunk),
            "sha256": digest_file(path),
            "first_record_number": offset + 1,
            "last_record_number": offset + len(chunk),
        })

    manifest = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "HUMAN_REVIEW_WORK_PACKETS_ONLY",
        "input_queue": str(queue_path),
        "input_queue_sha256": digest_file(queue_path),
        "input_records": len(records),
        "batch_size": args.batch_size,
        "batch_count": len(batches),
        "batches": batches,
        "human_decisions_populated": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": "REVIEW_PACKETS_CREATED_NOT_APPROVED",
        "instructions": [
            "Review every record against the exact MITRE license and preserved copyright designation.",
            "Resolve markings and review every external reference under its own rights basis.",
            "Evaluate defensive relevance, correctness, duplication, privacy, and quality.",
            "Only a real reviewer may fill decision and evidence fields after completing the review.",
            "Do not treat completed CSVs as an approval ledger; independently validate genuine evidence before any corpus preparation.",
        ],
    }
    manifest_path = output / "mitre_human_review_batches_manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "format": FORMAT,
        "input_records": len(records),
        "batch_size": args.batch_size,
        "batch_count": len(batches),
        "input_queue_sha256": manifest["input_queue_sha256"],
        "human_decisions_populated": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "decision": manifest["decision"],
        "manifest": str(manifest_path),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
