"""Fail-closed source-registry gate for production corpus manifests.

This verifies recorded owner approvals and exact source/license bindings. It is
not a legal opinion and cannot create or infer authorization from a public license.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import urlparse

from .compact_manifest import is_compact_manifest, iter_compact_split
from .corpus import load_manifest

REGISTRY_FORMAT = "axyron-domain-corpus-source-registry-v1"
SPLITS = ("train", "validation", "test")
ALLOWED_DOMAINS = {"cybersecurity_defensive", "software_engineering", "advanced_reasoning", "reasoning"}
_SPDX_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9.+-]*$")


def _https_url(value: object) -> bool:
    if not isinstance(value, str):
        return False
    parsed = urlparse(value)
    return parsed.scheme == "https" and bool(parsed.netloc)


def _non_empty(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _sha256_hex(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) == 64
        and all(character in "0123456789abcdef" for character in value.lower())
    )


def _iso_date(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        date.fromisoformat(value)
    except ValueError:
        return False
    return True


def valid_spdx_expression(expression: str) -> bool:
    """Validate SPDX expression syntax without claiming legal sufficiency."""
    if not isinstance(expression, str) or not expression.strip():
        return False
    upper = expression.strip().upper()
    if "MIXED_PER_ROW" in upper or "UNKNOWN" in upper:
        return False
    tokens = re.findall(r"\(|\)|AND|OR|WITH|[A-Za-z0-9][A-Za-z0-9.+-]*", expression)
    compact = re.sub(r"\s+", "", expression)
    if "".join(tokens) != compact:
        return False
    position = 0

    def peek():
        return tokens[position] if position < len(tokens) else None

    def take():
        nonlocal position
        token = peek()
        position += 1
        return token

    def factor():
        token = peek()
        if token == "(":
            take()
            parse_or()
            if peek() != ")":
                raise ValueError("unbalanced_parentheses")
            take()
            return
        if token and _SPDX_ID.match(token) and token.upper() not in ("AND", "OR", "WITH"):
            take()
            return
        raise ValueError("license_id_required")

    def term():
        factor()
        if peek() == "WITH":
            take()
            token = take()
            if not token or not _SPDX_ID.match(token):
                raise ValueError("exception_id_required")

    def parse_or():
        term()
        while peek() in ("AND", "OR"):
            take()
            term()

    try:
        parse_or()
    except ValueError:
        return False
    return position == len(tokens)


def _requires_copyleft_review(license_expression: str) -> bool:
    """Recognize GPL-family SPDX identifiers, including version suffixes/expressions."""
    normalized = license_expression.upper()
    return re.search(r"(?<![A-Z0-9])(?:AGPL|LGPL|GPL)(?:-[0-9][A-Z0-9.+-]*|\+)(?![A-Z0-9])",
                     normalized) is not None


def license_conditions(expression: str) -> dict:
    """Detect material conditions that cannot be inferred as blanket commercial approval."""
    upper = str(expression).upper()
    return {
        "noncommercial": re.search(
            r"(?:^|[- ])(?:NC|NONCOMMERCIAL|NON-COMMERCIAL|RESEARCH-ONLY)(?:[- ]|$)", upper
        ) is not None,
        "sharealike": re.search(r"(?:^|[- ])SA(?:[- ]|$)", upper) is not None
        or "SHARE-ALIKE" in upper or "SHAREALIKE" in upper,
        "attribution": "CC-BY" in upper,
        "copyleft": _requires_copyleft_review(expression),
    }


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
    seen_source_ids: set[str] = set()
    for entry in sources:
        if not isinstance(entry, dict):
            blockers.append("source_registry_entry_must_be_object")
            continue
        raw_source_id = entry.get("id")
        if not isinstance(raw_source_id, str) or not raw_source_id.strip():
            if entry.get("status") == "APPROVED":
                blockers.append("approved_source_id_missing")
            continue
        source_id = raw_source_id.strip()
        if source_id in seen_source_ids:
            blockers.append(f"duplicate_source_id:{source_id}")
            continue
        seen_source_ids.add(source_id)
        if entry.get("status") != "APPROVED":
            continue
        revocation = entry.get("revocation")
        revocation_status = str(entry.get("revocation_status") or "").strip().upper()
        if entry.get("revoked") is True or revocation_status in {
            "REVOKED", "REVOKED_PENDING", "SUSPENDED", "WITHDRAWN"
        }:
            blockers.append(f"approved_source_{source_id}_revoked")
            continue
        if isinstance(revocation, dict) and (
            revocation.get("revoked") is True
            or str(revocation.get("status") or "").strip().upper()
            in {"REVOKED", "REVOKED_PENDING", "SUSPENDED", "WITHDRAWN"}
        ):
            blockers.append(f"approved_source_{source_id}_revoked")
            continue
        required = (
            ("name", _non_empty(entry.get("name"))),
            ("source_url", _https_url(entry.get("source_url"))),
            ("domain", entry.get("domain") in ALLOWED_DOMAINS),
            ("source_version", _non_empty(entry.get("source_version") or entry.get("version"))),
            ("provenance", _non_empty(entry.get("provenance"))),
            ("license_evidence_url", _https_url(entry.get("license_evidence_url"))),
            ("license", _non_empty(entry.get("license"))),
            ("training_use_allowed", entry.get("training_use_allowed") is True),
            ("commercial_use_allowed", entry.get("commercial_use_allowed") is True),
            ("rights_review_status", entry.get("rights_review_status") == "CLEARED"),
            ("authorization_reference", isinstance(entry.get("authorization_reference"), str)
             and len(entry.get("authorization_reference", "").strip()) >= 8),
            ("attribution_requirements", _non_empty(entry.get("attribution_requirements"))),
            ("redistribution_restrictions", _non_empty(entry.get("redistribution_restrictions"))),
            ("snapshot_sha256", _sha256_hex(entry.get("snapshot_sha256"))),
            ("snapshot_path", _non_empty(entry.get("snapshot_path"))),
            ("captured_at", _iso_date(entry.get("captured_at"))),
            ("reviewed_by", _non_empty(entry.get("reviewed_by"))),
            ("approval_evidence", _non_empty(entry.get("approval_evidence"))),
        )
        missing = [name for name, valid in required if not valid]
        if missing:
            blockers.extend(f"approved_source_{source_id}_invalid_{name}" for name in missing)
            continue
        if source_id in approved:
            blockers.append(f"duplicate_approved_source_id:{source_id}")
            continue
        license_name = entry["license"].strip()
        if not valid_spdx_expression(license_name):
            blockers.append(f"approved_source_{source_id}_license_expression_invalid")
            continue
        conditions = license_conditions(license_name)
        if conditions["copyleft"] and entry.get("copyleft_review_status") != "CLEARED":
            blockers.append(f"approved_source_{source_id}_copyleft_review_not_cleared")
            continue
        if conditions["noncommercial"] and entry.get("commercial_use_review_status") != "CLEARED":
            blockers.append(f"approved_source_{source_id}_noncommercial_conditions_require_review")
            continue
        if conditions["sharealike"] and entry.get("redistribution_review_status") != "CLEARED":
            blockers.append(f"approved_source_{source_id}_sharealike_conditions_require_review")
            continue
        if conditions["attribution"] and str(entry.get("attribution_requirements", "")).strip().upper() in ("", "NONE"):
            blockers.append(f"approved_source_{source_id}_attribution_requirements_missing")
            continue
        snapshot_rel = Path(entry["snapshot_path"])
        if snapshot_rel.is_absolute() or ".." in snapshot_rel.parts:
            blockers.append(f"approved_source_{source_id}_snapshot_path_unsafe")
            continue
        snapshot_root_path = registry_file.parent / "snapshots"
        snapshot_candidate = registry_file.parent / snapshot_rel
        if snapshot_candidate.is_symlink():
            blockers.append(f"approved_source_{source_id}_snapshot_path_unsafe")
            continue
        snapshot_root = snapshot_root_path.resolve()
        snapshot_file = snapshot_candidate.resolve()
        if snapshot_root not in snapshot_file.parents:
            blockers.append(f"approved_source_{source_id}_snapshot_path_outside_root")
            continue
        if not snapshot_file.is_file() or snapshot_file.is_symlink():
            blockers.append(f"approved_source_{source_id}_snapshot_file_missing_or_unsafe")
            continue
        digest = hashlib.sha256()
        try:
            with snapshot_file.open("rb") as snapshot_handle:
                for chunk in iter(lambda: snapshot_handle.read(1024 * 1024), b""):
                    digest.update(chunk)
        except OSError:
            blockers.append(f"approved_source_{source_id}_snapshot_unreadable")
            continue
        if digest.hexdigest() != entry["snapshot_sha256"]:
            blockers.append(f"approved_source_{source_id}_snapshot_hash_mismatch")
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
            # Never infer source identity from a display name or URL. The
            # immutable source_id is the binding key for each corpus record.
            source_id = row.get("source_id")
            entry = approved.get(source_id) if isinstance(source_id, str) else None
            if entry is None:
                blockers.append(f"record_source_id_not_approved:{row.get('id', 'unknown')}")
                continue
            expected_version = entry.get("source_version") or entry.get("version")
            if row.get("source_version") != expected_version:
                blockers.append(f"record_source_version_mismatch:{row.get('id', 'unknown')}")
            if row.get("snapshot_sha256") != entry.get("snapshot_sha256"):
                blockers.append(f"record_snapshot_sha256_mismatch:{row.get('id', 'unknown')}")
            if row.get("domain") != entry.get("domain"):
                blockers.append(f"record_domain_mismatch:{row.get('id', 'unknown')}")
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


def source_registry_report(registry_path: str) -> dict:
    """Summarize approved, pending and excluded sources without approving anything."""
    registry_file = Path(registry_path)
    report = {
        "format": "axyron-domain-corpus-source-report-v1",
        "registry_path": str(registry_file),
        "status": "UNREADABLE",
        "counts": {"total": 0, "approved": 0, "pending": 0, "excluded": 0},
        "approved_sources": [],
        "pending_sources": [],
        "excluded_sources": [],
        "domain_distribution": {},
        "blockers": [],
    }
    try:
        registry = json.loads(registry_file.read_text(encoding="utf-8"))
    except FileNotFoundError:
        report["blockers"] = ["source_registry_missing"]
        return report
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        report["blockers"] = ["source_registry_unreadable"]
        return report
    if not isinstance(registry, dict) or registry.get("format") != REGISTRY_FORMAT:
        report["blockers"] = ["source_registry_format_invalid"]
        return report
    sources = registry.get("sources")
    candidates = registry.get("candidate_sources", [])
    excluded = registry.get("excluded_sources", [])
    if (not isinstance(sources, list) or not isinstance(candidates, list)
            or not isinstance(excluded, list)):
        report["blockers"] = ["source_registry_sources_must_be_list"]
        return report

    report["status"] = registry.get("status", "UNKNOWN")
    domains: dict[str, int] = {}
    seen_ids: set[str] = set()
    for entry in sources:
        if not isinstance(entry, dict):
            report["blockers"].append("source_entry_must_be_object")
            continue
        source_id = str(entry.get("id", "unknown"))
        seen_ids.add(source_id)
        status = str(entry.get("status", "UNKNOWN"))
        domain = str(entry.get("domain") or "unspecified")
        domains[domain] = domains.get(domain, 0) + 1
        if status == "APPROVED":
            report["counts"]["approved"] += 1
            report["approved_sources"].append({
                "id": source_id,
                "domain": domain,
                "license": entry.get("license"),
                "authorization_reference": entry.get("authorization_reference"),
                "captured_at": entry.get("captured_at"),
            })
        else:
            report["counts"]["pending"] += 1
            report["pending_sources"].append({
                "id": source_id,
                "domain": domain,
                "status": status,
                "audit_status": entry.get("audit_status"),
                "constraints": entry.get("constraints", []),
            })
    for entry in candidates:
        if not isinstance(entry, dict):
            report["blockers"].append("candidate_source_entry_must_be_object")
            continue
        source_id = str(entry.get("id", "unknown"))
        if source_id in seen_ids:
            continue
        seen_ids.add(source_id)
        domain = str(entry.get("domain") or "unspecified")
        domains[domain] = domains.get(domain, 0) + 1
        report["counts"]["pending"] += 1
        report["pending_sources"].append({
            "id": source_id,
            "domain": domain,
            "status": str(entry.get("status", "CANDIDATE_NOT_APPROVED")),
            "audit_status": entry.get("audit_status"),
            "constraints": entry.get("constraints", []),
        })
    for entry in excluded:
        if not isinstance(entry, dict):
            report["blockers"].append("excluded_source_entry_must_be_object")
            continue
        report["counts"]["excluded"] += 1
        report["excluded_sources"].append({
            "id": str(entry.get("id", "unknown")),
            "source_url": entry.get("source_url"),
            "status": str(entry.get("status", "EXCLUDED")),
            "reason": entry.get("reason"),
        })
    report["counts"]["total"] = (
        report["counts"]["approved"] + report["counts"]["pending"] + report["counts"]["excluded"]
    )
    report["domain_distribution"] = dict(sorted(domains.items()))
    report["blockers"] = sorted(set(report["blockers"]))
    return report
