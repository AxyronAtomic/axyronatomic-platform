#!/usr/bin/env python3
"""Create a prioritized, review-only queue from a MITRE STIX object inventory.

No record is approved or made training-eligible. Relationships and marking
definitions are kept out of the content queue but counted in the report.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "axyron-mitre-content-review-queue-v1"
NON_CONTENT_TYPES = {"relationship", "marking-definition"}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inventory", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()

    inventory = args.inventory.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if output == inventory.parent or inventory.parent in output.parents:
        raise SystemExit("output_must_not_be_inside_inventory_source_directory")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    counts = Counter()
    queue_counts = Counter()
    queue = []
    total = 0
    output.mkdir(parents=True, exist_ok=True)

    with inventory.open(encoding="utf-8") as stream:
        for line_no, line in enumerate(stream, 1):
            if not line.strip():
                raise ValueError(f"blank_inventory_line:{line_no}")
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError(f"inventory_row_not_object:{line_no}")
            total += 1
            stix_type = row.get("source_stix_type", "MISSING")
            counts[stix_type] += 1
            if stix_type in NON_CONTENT_TYPES:
                continue

            name = row.get("name") or ""
            description = row.get("description") or ""
            if not name and not description:
                review_priority = "METADATA_ONLY_OR_EMPTY_TEXT"
            elif row.get("external_reference_count", 0):
                review_priority = "CONTENT_WITH_EXTERNAL_REFERENCES_REQUIRES_SEPARATE_REVIEW"
            elif row.get("object_marking_refs"):
                review_priority = "CONTENT_WITH_OBJECT_MARKINGS_REQUIRES_MARKING_REVIEW"
            else:
                review_priority = "CONTENT_REQUIRES_HUMAN_RIGHTS_AND_QUALITY_REVIEW"

            candidate = {
                "queue_format": FORMAT,
                "source_dataset": row.get("source_dataset"),
                "source_domain": row.get("source_domain"),
                "source_stix_id": row.get("source_stix_id"),
                "source_stix_type": stix_type,
                "source_object_sha256": row.get("source_object_sha256"),
                "name": name,
                "description": description,
                "attack_external_ids": row.get("attack_external_ids", []),
                "external_reference_count": row.get("external_reference_count", 0),
                "external_reference_source_names": row.get("external_reference_source_names", []),
                "object_marking_refs": row.get("object_marking_refs", []),
                "review_priority": review_priority,
                "review_status": "HUMAN_REVIEW_REQUIRED_NOT_APPROVED",
                "training_eligible": False,
                "approval_reference": None,
                "evidence_uri": None,
                "evidence_sha256": None,
            }
            queue.append(candidate)
            queue_counts[review_priority] += 1

    queue.sort(key=lambda x: (
        x["source_domain"] or "",
        x["source_stix_type"] or "",
        x["source_stix_id"] or "",
    ))
    queue_path = output / "mitre_content_review_queue.jsonl"
    digest = hashlib.sha256()
    with queue_path.open("wb") as target:
        for row in queue:
            data = (json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
            target.write(data)
            digest.update(data)

    report = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "PRIORITIZED_HUMAN_REVIEW_ONLY",
        "input_inventory": str(inventory),
        "input_inventory_sha256": sha256_file(inventory),
        "input_total_objects": total,
        "input_object_type_counts": dict(sorted(counts.items())),
        "excluded_structural_objects": {
            "types": sorted(NON_CONTENT_TYPES),
            "count": sum(counts[t] for t in NON_CONTENT_TYPES),
            "reason": "Relationships are structural links; marking definitions are handled separately and must be interpreted before reviewing marked content.",
        },
        "content_review_queue_records": len(queue),
        "review_priority_counts": dict(sorted(queue_counts.items())),
        "queue_file": queue_path.name,
        "queue_sha256": digest.hexdigest(),
        "training_authorized": False,
        "human_approval_created": False,
        "corpus_modified": False,
        "decision": "REVIEW_QUEUE_CREATED_NOT_APPROVED",
        "required_controls": [
            "Review the exact MITRE license and preserve its required copyright designation.",
            "Resolve every object_marking_refs entry against the pinned marking definitions before deciding whether content may be used.",
            "Review external reference source names and URLs separately; do not ingest linked third-party content under MITRE's license by assumption.",
            "Evaluate each object's accuracy, defensive relevance, duplication, privacy, and usefulness.",
            "Record genuine human decisions and evidence outside this generated queue; never fill approval fields with placeholders.",
            "Keep all queue records out of training until the approval ledger and corpus gates independently validate them.",
        ],
    }
    report_path = output / "mitre_content_review_queue_manifest.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"QUEUE: {queue_path}")
    print(f"MANIFEST: {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
