#!/usr/bin/env python3
"""Create human-review CSV packets from the NIST SSDF page inventory.

Packets preserve the source page text and hashes. Human decision/evidence
columns remain blank. This tool never approves content or authorizes training.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

FORMAT = "axyron-nist-ssdf-human-review-packets-v1"
FIELDS = [
    "batch_number", "record_number", "record_id", "source", "source_revision",
    "source_url", "source_pdf_filename", "source_pdf_sha256",
    "pdf_page_number", "text_sha256", "text",
    "third_party_content_review_required", "reviewer", "reviewed_at",
    "human_decision", "rights_basis", "third_party_review_notes",
    "quality_notes", "disposition", "approval_reference", "evidence_uri",
    "evidence_sha256",
]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_queue(path: Path) -> list[dict]:
    rows = []
    page_numbers = set()
    record_ids = set()
    with path.open(encoding="utf-8") as stream:
        for line_no, line in enumerate(stream, 1):
            if not line.strip():
                raise ValueError(f"blank_jsonl_line:{line_no}")
            row = json.loads(line)
            if not isinstance(row, dict):
                raise ValueError(f"record_not_object:{line_no}")
            if row.get("format") != "axyron-nist-ssdf-page-review-v1":
                raise ValueError(f"unexpected_record_format:{line_no}")
            if row.get("training_eligible") is not False:
                raise ValueError(f"unexpected_training_eligibility:{line_no}")
            if row.get("review_status") != "HUMAN_REVIEW_REQUIRED_NOT_APPROVED":
                raise ValueError(f"unexpected_review_status:{line_no}")
            page = row.get("pdf_page_number")
            if not isinstance(page, int) or page < 1 or page in page_numbers:
                raise ValueError(f"invalid_or_duplicate_page_number:{line_no}:{page}")
            record_id = row.get("record_id")
            if not isinstance(record_id, str) or not record_id or record_id in record_ids:
                raise ValueError(f"invalid_or_duplicate_record_id:{line_no}")
            text = row.get("text")
            if not isinstance(text, str) or not text.strip():
                raise ValueError(f"empty_page_text:{line_no}")
            actual_text_hash = hashlib.sha256(text.encode("utf-8")).hexdigest()
            if actual_text_hash != row.get("text_sha256"):
                raise ValueError(f"page_text_hash_mismatch:{line_no}")
            if not isinstance(row.get("source_pdf_sha256"), str) or len(row["source_pdf_sha256"]) != 64:
                raise ValueError(f"invalid_source_pdf_sha256:{line_no}")
            page_numbers.add(page)
            record_ids.add(record_id)
            rows.append(row)
    if not rows:
        raise ValueError("empty_nist_review_queue")
    source_hashes = {row["source_pdf_sha256"] for row in rows}
    if len(source_hashes) != 1:
        raise ValueError("multiple_source_pdf_hashes_in_one_queue")
    rows.sort(key=lambda row: row["pdf_page_number"])
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--queue", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--batch-size", type=int, default=10)
    args = parser.parse_args()

    queue_path = args.queue.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if not 1 <= args.batch_size <= 50:
        raise SystemExit("batch_size_must_be_between_1_and_50")
    if output == queue_path.parent or queue_path.parent in output.parents:
        raise SystemExit("output_must_not_be_inside_queue_source_directory")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    records = load_queue(queue_path)
    output.mkdir(parents=True, exist_ok=True)
    batches = []
    for offset in range(0, len(records), args.batch_size):
        batch_no = offset // args.batch_size + 1
        chunk = records[offset:offset + args.batch_size]
        filename = f"nist_ssdf_human_review_batch_{batch_no:03d}.csv"
        path = output / filename
        with path.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.DictWriter(stream, fieldnames=FIELDS, extrasaction="ignore")
            writer.writeheader()
            for local_index, row in enumerate(chunk, 1):
                writer.writerow({
                    "batch_number": batch_no,
                    "record_number": offset + local_index,
                    "record_id": row["record_id"],
                    "source": row.get("source"),
                    "source_revision": row.get("source_revision"),
                    "source_url": row.get("source_url"),
                    "source_pdf_filename": row.get("source_pdf_filename"),
                    "source_pdf_sha256": row.get("source_pdf_sha256"),
                    "pdf_page_number": row.get("pdf_page_number"),
                    "text_sha256": row.get("text_sha256"),
                    "text": row.get("text"),
                    "third_party_content_review_required": True,
                    # All human decision and evidence fields intentionally blank.
                })
        batches.append({
            "batch_number": batch_no,
            "file": filename,
            "records": len(chunk),
            "sha256": sha256_file(path),
            "first_page": chunk[0]["pdf_page_number"],
            "last_page": chunk[-1]["pdf_page_number"],
        })

    manifest = {
        "format": FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "HUMAN_REVIEW_WORK_PACKETS_ONLY",
        "input_queue": str(queue_path),
        "input_queue_sha256": sha256_file(queue_path),
        "input_records": len(records),
        "source_pdf_sha256": records[0]["source_pdf_sha256"],
        "batch_size": args.batch_size,
        "batch_count": len(batches),
        "batches": batches,
        "human_decisions_populated": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "corpus_modified": False,
        "decision": "REVIEW_PACKETS_CREATED_NOT_APPROVED",
        "instructions": [
            "Review each exact page against the NIST publication notices and source rights guidance.",
            "Identify and separately rights-clear third-party quotations, figures, tables, and embedded material.",
            "Assess technical accuracy, defensive relevance, duplication, privacy, and suitability.",
            "Do not treat page approval as automatic approval of extracted or transformed training examples.",
            "Only a real accountable human may complete decision and evidence fields after review.",
            "The generated CSV is not an approval ledger; retain actual review evidence independently.",
        ],
    }
    manifest_path = output / "nist_ssdf_human_review_batches_manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({
        "format": FORMAT,
        "input_records": len(records),
        "batch_size": args.batch_size,
        "batch_count": len(batches),
        "input_queue_sha256": manifest["input_queue_sha256"],
        "source_pdf_sha256": manifest["source_pdf_sha256"],
        "human_decisions_populated": False,
        "approval_ledger_created": False,
        "training_authorized": False,
        "decision": manifest["decision"],
        "manifest": str(manifest_path),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
