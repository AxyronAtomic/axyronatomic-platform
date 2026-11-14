from __future__ import annotations

import hashlib
import json
from pathlib import Path

from atomic_native.publication_gate import (
    CANONICAL_HF_REPOSITORY,
    PUBLICATION_MANIFEST_FORMAT,
    evaluate_publication_gate,
)


def _authorization(path: Path, *, enabled: bool):
    source = {
        "source_id": "approved-model-source",
        "domain": "software_engineering",
        "investigation_completed": True,
        "legal_review_completed": True,
        "technical_review_completed": True,
        "owner_authorization": True,
        "snapshot_verified": True,
        "incorporation_authorized": True,
        "hard_block": False,
        "block_reason": None,
        "owner_decision": "APPROVED",
        "owner_authorization_reference": "record:owner-approval-2026",
        "publication_authorized": True,
        "publication_authorization_reference": "record:publication-approval-2026",
    }
    path.write_text(json.dumps({
        "format": "axyron-source-authorization-status-v1",
        "execution_allowed": enabled,
        "sources": {"approved-model-source": source},
    }), encoding="utf-8")
    return path


def _manifest(root: Path, *, repository=CANONICAL_HF_REPOSITORY):
    artifact = root / "model.safetensors"
    artifact.write_bytes(b"offline fixture only; not model weights")
    payload = {
        "format": PUBLICATION_MANIFEST_FORMAT,
        "repository_id": repository,
        "source_ids": ["approved-model-source"],
        "artifacts": [{
            "path": artifact.name,
            "sha256": hashlib.sha256(artifact.read_bytes()).hexdigest(),
        }],
    }
    manifest = root / "publication-manifest.json"
    manifest.write_text(json.dumps(payload), encoding="utf-8")
    return manifest


def test_publication_gate_is_blocked_when_global_execution_is_disabled(tmp_path):
    authorization = _authorization(tmp_path / "authorization.json", enabled=False)
    manifest = _manifest(tmp_path)
    report = evaluate_publication_gate(
        authorization, manifest, tmp_path, CANONICAL_HF_REPOSITORY
    )
    assert report["status"] == "BLOCKED"
    assert report["allowed"] is False
    assert report["upload_performed"] is False
    assert "publication_owner_authorization_blocked" in report["blockers"]


def test_publication_gate_validates_manifest_and_artifact_offline(tmp_path):
    authorization = _authorization(tmp_path / "authorization.json", enabled=True)
    manifest = _manifest(tmp_path)
    report = evaluate_publication_gate(
        authorization, manifest, tmp_path, CANONICAL_HF_REPOSITORY
    )
    assert report["status"] == "PASS", report
    assert report["artifacts_verified"][0]["path"] == "model.safetensors"
    assert report["network_accessed"] is False
    assert report["upload_performed"] is False


def test_publication_gate_rejects_noncanonical_repository(tmp_path):
    authorization = _authorization(tmp_path / "authorization.json", enabled=True)
    manifest = _manifest(tmp_path)
    report = evaluate_publication_gate(
        authorization, manifest, tmp_path, "someone-else/model"
    )
    assert report["status"] == "BLOCKED"
    assert "publication_repository_not_canonical" in report["blockers"]


def test_publication_gate_rejects_tampered_artifact(tmp_path):
    authorization = _authorization(tmp_path / "authorization.json", enabled=True)
    manifest = _manifest(tmp_path)
    (tmp_path / "model.safetensors").write_bytes(b"tampered")
    report = evaluate_publication_gate(
        authorization, manifest, tmp_path, CANONICAL_HF_REPOSITORY
    )
    assert report["status"] == "BLOCKED"
    assert "publication_artifact_sha256_mismatch" in report["blockers"]


def test_publication_gate_rejects_path_traversal(tmp_path):
    authorization = _authorization(tmp_path / "authorization.json", enabled=True)
    manifest = _manifest(tmp_path)
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    payload["artifacts"][0]["path"] = "../outside.safetensors"
    manifest.write_text(json.dumps(payload), encoding="utf-8")
    report = evaluate_publication_gate(
        authorization, manifest, tmp_path, CANONICAL_HF_REPOSITORY
    )
    assert report["status"] == "BLOCKED"
    assert "publication_artifact_path_outside_root" in report["blockers"]


def test_publication_gate_rejects_symlinked_artifact(tmp_path):
    authorization = _authorization(tmp_path / "authorization.json", enabled=True)
    manifest = _manifest(tmp_path)
    artifact = tmp_path / "model.safetensors"
    target = tmp_path / "actual.bin"
    target.write_bytes(artifact.read_bytes())
    artifact.unlink()
    artifact.symlink_to(target)
    report = evaluate_publication_gate(
        authorization, manifest, tmp_path, CANONICAL_HF_REPOSITORY
    )
    assert report["status"] == "BLOCKED"
    assert "publication_artifact_symlink_forbidden" in report["blockers"]
