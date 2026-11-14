from __future__ import annotations

import json

from atomic_native.source_registry import REGISTRY_FORMAT, verify_source_registry


def _write_registry(tmp_path, sources):
    path = tmp_path / "sources.registry.json"
    path.write_text(json.dumps({"format": REGISTRY_FORMAT, "sources": sources}), encoding="utf-8")
    return path


def _approved_source(**overrides):
    entry = {
        "id": "fixture-source",
        "status": "APPROVED",
        "name": "Fixture source",
        "source_url": "https://example.org/data",
        "domain": "software_engineering",
        "provenance": "Pinned fixture release",
        "license_evidence_url": "https://example.org/license",
        "license": "MIT",
        "training_use_allowed": True,
        "commercial_use_allowed": True,
        "rights_review_status": "CLEARED",
        "authorization_reference": "owner-approval-fixture-2026",
        "attribution_requirements": "Preserve copyright and license notice",
        "redistribution_restrictions": "No source redistribution",
        "snapshot_sha256": "a" * 64,
        "captured_at": "2026-11-14",
        "reviewed_by": "owner-review-record",
        "approval_evidence": "owner-decision-record",
        "source_version": "v1",
    }
    entry.update(overrides)
    return entry


def test_duplicate_source_ids_block_registry_even_if_one_entry_is_pending(tmp_path):
    registry = _write_registry(tmp_path, [
        _approved_source(),
        {"id": "fixture-source", "status": "PENDING"},
    ])
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert result["status"] == "BLOCKED"
    assert "duplicate_source_id:fixture-source" in result["blockers"]


def test_revoked_approved_source_is_rejected_before_manifest_read(tmp_path):
    registry = _write_registry(tmp_path, [
        _approved_source(revocation_status="REVOKED"),
    ])
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert result["status"] == "BLOCKED"
    assert "approved_source_fixture-source_revoked" in result["blockers"]


def test_nested_suspension_blocks_approved_source(tmp_path):
    registry = _write_registry(tmp_path, [
        _approved_source(revocation={"status": "SUSPENDED", "reference": "review-123"}),
    ])
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert result["status"] == "BLOCKED"
    assert "approved_source_fixture-source_revoked" in result["blockers"]
