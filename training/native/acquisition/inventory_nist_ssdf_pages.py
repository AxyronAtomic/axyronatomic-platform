#!/usr/bin/env python3
"""Extract page-level NIST SP 800-218 text into a review-only inventory.

This is not corpus preparation. It preserves PDF page locators and hashes,
does not follow links, does not approve content, and never authorizes training.
Requires pypdf (install separately in the existing environment if absent).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path

EXPECTED_FORMAT = "axyron-pinned-source-acquisition-v1"
EXPECTED_FILENAME = "NIST.SP.800-218.pdf"
EXPECTED_ARTIFACT = "nist_sp_800_218_v1_1_pdf"
OUTPUT_FORMAT = "axyron-nist-ssdf-page-review-v1"


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def normalize_text(value: str) -> str:
    value = value.replace("\x00", "")
    value = re.sub(r"[ \t]+", " ", value)
    value = re.sub(r"\n{3,}", "\n\n", value)
    return value.strip()


def load_source(snapshot: Path) -> tuple[dict, Path, str]:
    manifest_path = snapshot / "source_snapshot_manifest.json"
    if not manifest_path.is_file():
        raise ValueError("source_snapshot_manifest_missing")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != EXPECTED_FORMAT:
        raise ValueError("unsupported_source_snapshot_manifest")
    if manifest.get("decision") != "REVIEW_SNAPSHOT_DOWNLOADED_NOT_APPROVED":
        raise ValueError("snapshot_not_complete_review_download")
    if manifest.get("training_authorized") is not False:
        raise ValueError("unexpected_training_authorization_state")
    matches = [
        item for item in manifest.get("artifacts", [])
        if item.get("name") == EXPECTED_ARTIFACT
    ]
    if len(matches) != 1 or matches[0].get("status") != "DOWNLOADED_REVIEW_ONLY":
        raise ValueError("nist_pdf_artifact_not_downloaded_exactly_once")
    item = matches[0]
    if item.get("filename") != EXPECTED_FILENAME:
        raise ValueError("unexpected_nist_pdf_filename")
    source = snapshot / EXPECTED_FILENAME
    if not source.is_file():
        raise ValueError("nist_pdf_missing")
    data = source.read_bytes()
    actual_hash = sha256(data)
    if len(data) != item.get("bytes") or actual_hash != item.get("sha256"):
        raise ValueError("nist_pdf_snapshot_integrity_mismatch")
    if not data.startswith(b"%PDF-"):
        raise ValueError("nist_source_is_not_pdf")
    return manifest, source, actual_hash


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    args = parser.parse_args()

    snapshot = args.snapshot_dir.expanduser().resolve(strict=True)
    output = args.output_dir.expanduser().resolve()
    if output == snapshot or snapshot in output.parents:
        raise SystemExit("output_must_not_be_inside_source_snapshot")
    if output.exists() and any(output.iterdir()):
        raise SystemExit(f"refusing_nonempty_output_directory:{output}")

    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise SystemExit(
            "missing_dependency:pypdf; install with: python -m pip install pypdf"
        ) from exc

    manifest, source, source_hash = load_source(snapshot)
    reader = PdfReader(str(source), strict=True)
    if reader.is_encrypted:
        raise SystemExit("encrypted_pdf_not_supported_for_review_extraction")

    output.mkdir(parents=True, exist_ok=True)
    records = []
    empty_pages = []
    for index, page in enumerate(reader.pages):
        raw = page.extract_text() or ""
        text = normalize_text(raw)
        if not text:
            empty_pages.append(index + 1)
            continue
        records.append({
            "format": OUTPUT_FORMAT,
            "record_id": f"nist-sp-800-218-v1.1-page-{index + 1:04d}",
            "source": "NIST SP 800-218 SSDF v1.1 final",
            "source_revision": "February 2022",
            "source_url": next(
                item["final_url"] for item in manifest["artifacts"]
                if item["name"] == EXPECTED_ARTIFACT
            ),
            "source_pdf_filename": source.name,
            "source_pdf_sha256": source_hash,
            "pdf_page_index": index,
            "pdf_page_number": index + 1,
            "text": text,
            "text_sha256": sha256(text.encode("utf-8")),
            "review_status": "HUMAN_REVIEW_REQUIRED_NOT_APPROVED",
            "training_eligible": False,
            "third_party_content_review_required": True,
            "approval_reference": None,
            "evidence_uri": None,
            "evidence_sha256": None,
        })

    jsonl_path = output / "nist_ssdf_page_review.jsonl"
    digest = hashlib.sha256()
    with jsonl_path.open("wb") as stream:
        for record in records:
            line = (json.dumps(record, ensure_ascii=False, sort_keys=True) + "\n").encode("utf-8")
            stream.write(line)
            digest.update(line)

    report = {
        "format": OUTPUT_FORMAT,
        "created_at_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "PAGE_LEVEL_CONTENT_REVIEW_ONLY",
        "source_pdf_sha256": source_hash,
        "pdf_page_count": len(reader.pages),
        "pages_with_extractable_text": len(records),
        "empty_or_image_only_pages": empty_pages,
        "output_file": jsonl_path.name,
        "output_sha256": digest.hexdigest(),
        "training_authorized": False,
        "human_approval_created": False,
        "corpus_modified": False,
        "external_links_followed": False,
        "decision": "PAGE_INVENTORY_CREATED_NOT_APPROVED",
        "limitations": [
            "PDF text extraction may omit layout, tables, figures, and scanned text.",
            "Each page may contain third-party material that requires separate rights review.",
            "Page-level records are review units, not automatically suitable training examples.",
            "No human approval, legal determination, or training authorization is created.",
        ],
    }
    report_path = output / "nist_ssdf_page_review_manifest.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    print(f"REVIEW_QUEUE: {jsonl_path}")
    print(f"MANIFEST: {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
