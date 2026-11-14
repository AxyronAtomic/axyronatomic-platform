from __future__ import annotations

import hashlib
import json

from atomic_native.source_registry import REGISTRY_FORMAT, verify_source_registry


def _write_registry(tmp_path, sources):
    snapshot_dir = tmp_path / "snapshots"
    snapshot_dir.mkdir(exist_ok=True)
    snapshot = snapshot_dir / "fixture.jsonl"
    snapshot.write_bytes(b"immutable fixture snapshot\\n")
    digest = hashlib.sha256(snapshot.read_bytes()).hexdigest()
    for source in sources:
        if source.get("status") == "APPROVED":
            source.setdefault("snapshot_path", "snapshots/fixture.jsonl")
            source.setdefault("snapshot_sha256", digest)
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
        "snapshot_sha256": hashlib.sha256(b"immutable fixture snapshot\\n").hexdigest(),
        "captured_at": "2026-11-14",
        "reviewed_by": "owner-review-record",
        "approval_evidence": "owner-decision-record",
        "source_version": "v1",
    }
    entry.update(overrides)
    return entry


def _write_manifest(tmp_path, row_overrides=None):
    row = {
        "id": "record-1",
        "source_id": "fixture-source",
        "domain": "software_engineering",
        "license": "MIT",
        "authorization": "owner-approval-fixture-2026",
        "source_version": "v1",
        "snapshot_sha256": hashlib.sha256(
            (tmp_path / "snapshots" / "fixture.jsonl").read_bytes()
        ).hexdigest(),
    }
    row.update(row_overrides or {})
    manifest = {
        "version": "atomic-corpus-manifest-v1",
        "train": [row],
        "validation": [{**row, "id": "record-2"}],
        "test": [],
    }
    path = tmp_path / "manifest.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    return path


def test_manifest_rows_must_match_approved_source_snapshot_version_and_domain(tmp_path):
    registry = _write_registry(tmp_path, [_approved_source()])
    manifest = _write_manifest(tmp_path)
    result = verify_source_registry(str(manifest), str(registry))
    assert result["status"] == "PASS", result
    assert result["records_checked"] == 2

    altered_manifest = _write_manifest(tmp_path, {"snapshot_sha256": "b" * 64})
    altered = verify_source_registry(str(altered_manifest), str(registry))
    assert altered["status"] == "BLOCKED"
    assert "record_snapshot_sha256_mismatch:record-1" in altered["blockers"]
    assert "record_snapshot_sha256_mismatch:record-2" in altered["blockers"]

    wrong_version = _write_manifest(tmp_path, {"source_version": "v2"})
    version_result = verify_source_registry(str(wrong_version), str(registry))
    assert "record_source_version_mismatch:record-1" in version_result["blockers"]

    wrong_domain = _write_manifest(tmp_path, {"domain": "cybersecurity_defensive"})
    domain_result = verify_source_registry(str(wrong_domain), str(registry))
    assert "record_domain_mismatch:record-1" in domain_result["blockers"]


def test_approved_source_requires_explicit_version_and_supported_domain(tmp_path):
    registry = _write_registry(tmp_path, [
        _approved_source(source_version=None, version=None),
    ])
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert result["status"] == "BLOCKED"
    assert "approved_source_fixture-source_invalid_source_version" in result["blockers"]

    registry = _write_registry(tmp_path, [
        _approved_source(domain="unspecified"),
    ])
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert "approved_source_fixture-source_invalid_domain" in result["blockers"]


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


def test_registry_verifies_actual_snapshot_bytes_and_rejects_tampering(tmp_path):
    registry = _write_registry(tmp_path, [_approved_source()])
    manifest = _write_manifest(tmp_path)
    assert verify_source_registry(str(manifest), str(registry))["status"] == "PASS"

    (tmp_path / "snapshots" / "fixture.jsonl").write_bytes(b"tampered snapshot\\n")
    result = verify_source_registry(str(manifest), str(registry))
    assert result["status"] == "BLOCKED"
    assert "approved_source_fixture-source_snapshot_hash_mismatch" in result["blockers"]


def test_registry_rejects_snapshot_path_traversal(tmp_path):
    registry = _write_registry(tmp_path, [_approved_source(snapshot_path="../outside.jsonl")])
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert result["status"] == "BLOCKED"
    assert "approved_source_fixture-source_snapshot_path_unsafe" in result["blockers"]


def test_registry_rejects_symlinked_snapshot_artifact(tmp_path):
    registry = _write_registry(tmp_path, [_approved_source()])
    target = tmp_path / "outside.jsonl"
    target.write_bytes(b"immutable fixture snapshot\\n")
    link = tmp_path / "snapshots" / "linked.jsonl"
    link.symlink_to(target)
    payload = json.loads(registry.read_text(encoding="utf-8"))
    payload["sources"][0]["snapshot_path"] = "snapshots/linked.jsonl"
    registry.write_text(json.dumps(payload), encoding="utf-8")
    result = verify_source_registry(str(tmp_path / "not-read.json"), str(registry))
    assert result["status"] == "BLOCKED"
    assert "approved_source_fixture-source_snapshot_path_unsafe" in result["blockers"]
