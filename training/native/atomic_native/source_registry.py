"""Fail-closed source-registry gate for production corpus manifests.

This verifies recorded owner approvals and exact source/license bindings. It is
not a legal opinion and cannot create or infer authorization from a public license.
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from urllib.parse import urlparse

from .compact_manifest import is_compact_manifest, iter_compact_split
from .corpus import load_manifest

REGISTRY_FORMAT = "axyron-domain-corpus-source-registry-v1"
SPLITS = ("train", "validation", "test")


def _https_url(value: object) -> bool:
    if not isinstance(value, str):
        return False
    parsed = urlparse(value)
    return parsed.scheme == "https" and bool(parsed.netloc)

def _requires_copyleft_review(license_expression: str) -> bool:
    """Recognize GPL-family SPDX identifiers, including version suffixes/expressions."""
    normalized = license_expression.upper()
    return re.search(r"(?<![A-Z0-9])(?:AGPL|LGPL|GPL)(?:-[0-9][A-Z0-9.+-]*|\\+)(?![A-Z0-9])",
                     normalized) is not None


def verify_source_registry(manifest_path: str, registry_path: str) -> dict:
    """Require owner-approved source records for every row in all three splits."""
    registry_file = Path(registry_path)
    if not registry_file.is_file():
        return {"status": "BLOCKED", "blockers": ["source_registry_missing"],
                "approved_sources": 0, "records_checked": 0}
    try:
        registry = json.loads(registry_file.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {"status": "FAIL", "blockers": ["source_registry_unreadable"],
                "approved_sources": 0, "records_checked": 0}
    if not isinstance(registry, dict) or registry.get("format") != REGISTRY_FORMAT:
        return {"status": "FAIL", "blockers": ["source_registry_format_invalid"],
                "approved_sources": 0, "records_checked": 0}
    sources = registry.get("sources")
    if not isinstance(sources, list):
        return {"status": "FAIL", "blockers": ["source_registry_sources_must_be_list"],
                "approved_sources": 0, "records_checked": 0}

    approved = {}
    blockers = []
    for entry in sources:
        if not isinstance(entry, dict) or entry.get("status") != "APPROVED":
            continue
        source_id = entry.get("id")
        if not isinstance(source_id, str) or not source_id.strip():
            blockers.append("approved_source_id_missing")
            continue
        required = (
            ("source_url", _https_url(entry.get("source_url"))),
            ("license_evidence_url", _https_url(entry.get("license_evidence_url"))),
            ("license", isinstance(entry.get("license"), str) and bool(entry.get("license", "").strip())),
            ("training_use_allowed", entry.get("training_use_allowed") is True),
            ("commercial_use_allowed", entry.get("commercial_use_allowed") is True),
            ("rights_review_status", entry.get("rights_review_status") == "CLEARED"),
            ("authorization_reference", isinstance(entry.get("authorization_reference"), str)
             and len(entry.get("authorization_reference", "").strip()) >= 8),
        )
        missing = [name for name, valid in required if not valid]
        if missing:
            blockers.extend(f"approved_source_{source_id}_invalid_{name}" for name in missing)
            continue
        if source_id in approved:
            blockers.append(f"duplicate_approved_source_id:{source_id}")
            continue
        license_name = entry["license"].strip()
        if _requires_copyleft_review(license_name):
            if entry.get("copyleft_review_status") != "CLEARED":
                blockers.append(f"approved_source_{source_id}_copyleft_review_not_cleared")
                continue
        approved[source_id] = entry

    if not approved and not blockers:
        blockers.append("source_registry_has_no_approved_sources")
    if blockers:
        return {"status": "BLOCKED", "blockers": sorted(set(blockers)),
                "approved_sources": len(approved), "records_checked": 0}

    try:
        if is_compact_manifest(manifest_path):
            rows = (row for split in SPLITS for row in iter_compact_split(manifest_path, split))
        else:
            manifest = load_manifest(manifest_path)
            rows = (row for split in SPLITS for row in manifest.get(split, []))
        records_checked = 0
        for row in rows:
            records_checked += 1
            source_value = row.get("source")
            entry = approved.get(source_value)
            if entry is None:
                entry = next((item for item in approved.values()
                              if source_value == item.get("source_url")), None)
            if entry is None:
                blockers.append(f"record_source_not_approved:{row.get('id', 'unknown')}")
                continue
            if row.get("license") != entry.get("license"):
                blockers.append(f"record_license_mismatch:{row.get('id', 'unknown')}")
            if row.get("authorization") != entry.get("authorization_reference"):
                blockers.append(f"record_authorization_reference_mismatch:{row.get('id', 'unknown')}")
    except (OSError, ValueError, KeyError, TypeError):
        return {"status": "FAIL", "blockers": ["source_registry_manifest_verification_failed"],
                "approved_sources": len(approved), "records_checked": 0}

    return {"status": "PASS" if not blockers else "BLOCKED",
            "blockers": sorted(set(blockers)), "approved_sources": len(approved),
            "records_checked": records_checked,
            "disclaimer": "Recorded approval metadata only; not independent legal verification."}
