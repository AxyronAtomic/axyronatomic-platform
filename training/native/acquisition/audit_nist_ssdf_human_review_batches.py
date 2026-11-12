#!/usr/bin/env python3
"""Audit completed NIST SSDF review CSV packets without approving records.

Checks packet integrity against the generated batch manifest and verifies
review-field completeness. It never creates or edits an approval ledger.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import re
from collections import Counter
from pathlib import Path

REQUIRED_FIELDS = {
    "reviewer", "reviewed_at", "human_decision", "rights_basis",
    "third_party_review_notes", "quality_notes", "disposition",
    "approval_reference", "evidence_uri", "evidence_sha256",
}
DECISIONS = {"APPROVED", "REJECTED", "HOLD", "NEEDS_FURTHER_REVIEW"}
HEX64 = re.compile(r"^[a-f0-9]{64}$")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--packets-dir", required=True, type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()

    packets_dir = args.packets_dir.expanduser().resolve(strict=True)
    manifest_path = (args.manifest.expanduser().resolve(strict=True)
                     if args.manifest else packets_dir / "nist_ssdf_human_review_batches_manifest.json")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != "axyron-nist-ssdf-human-review-packets-v1":
        raise SystemExit("unsupported_review_batch_manifest")
    if manifest.get("training_authorized") is not False:
        raise SystemExit("unexpected_training_authorization_in_manifest")

    errors = []
    results = []
    totals = Counter()
    seen_pages = set()
    for batch in manifest.get("batches", []):
        filename = batch.get("file")
        if not isinstance(filename, str) or Path(filename).name != filename:
            errors.append(f"invalid_batch_filename:{filename}")
            continue
        path = packets_dir / filename
        if not path.is_file():
            errors.append(f"missing_batch_file:{filename}")
            continue
        actual_file_hash = sha256_file(path)
        if actual_file_hash != batch.get("sha256"):
            errors.append(f"batch_file_sha256_mismatch:{filename}")
        with path.open(encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream)
            if not reader.fieldnames or not REQUIRED_FIELDS.issubset(reader.fieldnames):
                errors.append(f"required_review_columns_missing:{filename}")
                continue
            rows = list(reader)
        if len(rows) != batch.get("records"):
            errors.append(f"batch_record_count_mismatch:{filename}")
        batch_counts = Counter()
        for row_no, row in enumerate(rows, 1):
            page = row.get("pdf_page_number", "")
            if not page.isdigit() or int(page) < 1:
                errors.append(f"invalid_page_number:{filename}:{row_no}")
                continue
            page = int(page)
            if page in seen_pages:
                errors.append(f"duplicate_page_number:{page}")
            seen_pages.add(page)
            totals["records"] += 1
            decision = (row.get("human_decision") or "").strip().upper()
            required_values = {key: (row.get(key) or "").strip() for key in REQUIRED_FIELDS}
            missing = [key for key, value in required_values.items() if not value]
            if not decision:
                batch_counts["pending"] += 1
                totals["pending"] += 1
                continue
            if decision not in DECISIONS:
                errors.append(f"invalid_human_decision:{filename}:{row_no}:{decision}")
                batch_counts["invalid"] += 1
                totals["invalid"] += 1
                continue
            if missing:
                errors.append(f"decision_missing_review_evidence_fields:{filename}:{row_no}:{missing}")
                batch_counts["incomplete_decisions"] += 1
                totals["incomplete_decisions"] += 1
                continue
            if not HEX64.fullmatch(required_values["evidence_sha256"]):
                errors.append(f"invalid_evidence_sha256:{filename}:{row_no}")
                batch_counts["invalid_evidence_hash"] += 1
                totals["invalid_evidence_hash"] += 1
                continue
            if not HEX64.fullmatch((row.get("text_sha256") or "").strip()):
                errors.append(f"invalid_page_text_sha256:{filename}:{row_no}")
            batch_counts["decision_fields_complete"] += 1
            totals["decision_fields_complete"] += 1
            batch_counts[f"decision_{decision.lower()}"] += 1
            totals[f"decision_{decision.lower()}"] += 1
        results.append({
            "file": filename,
            "expected_sha256": batch.get("sha256"),
            "actual_sha256": actual_file_hash,
            "records": len(rows),
            "counts": dict(sorted(batch_counts.items())),
        })

    expected_records = manifest.get("input_records")
    if totals["records"] != expected_records:
        errors.append(f"total_record_count_mismatch:{totals['records']}:{expected_records}")
    report = {
        "format": "axyron-nist-ssdf-review-packet-audit-v1",
        "purpose": "INTEGRITY_AND_REVIEW_COMPLETENESS_AUDIT_ONLY",
        "manifest_sha256": sha256_file(manifest_path),
        "input_queue_sha256": manifest.get("input_queue_sha256"),
        "source_pdf_sha256": manifest.get("source_pdf_sha256"),
        "batch_count": len(results),
        "expected_records": expected_records,
        "totals": dict(sorted(totals.items())),
        "batches": results,
        "errors": errors,
        "approval_ledger_created": False,
        "training_authorized": False,
        "decision": "AUDIT_PASSED_REVIEW_STILL_REQUIRES_SEPARATE_GOVERNANCE" if not errors
                   else "AUDIT_FAILED_REQUIRES_CORRECTION",
        "limitations": [
            "This audit cannot verify reviewer identity, legal sufficiency, truthfulness of decisions, URI accessibility, or the actual contents of evidence artifacts.",
            "A complete APPROVED row is not itself an authorization; the independent approval-ledger and corpus gates remain mandatory.",
        ],
    }
    rendered = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        output_path = args.output.expanduser().resolve()
        if output_path.exists():
            raise SystemExit(f"refusing_to_overwrite_output:{output_path}")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(rendered, encoding="utf-8")
    print(rendered, end="")
    return 0 if not errors else 2


if __name__ == "__main__":
    raise SystemExit(main())
