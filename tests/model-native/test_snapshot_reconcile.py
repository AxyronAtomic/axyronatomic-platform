from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "training" / "native"))

from atomic_native.snapshot_reconcile import reconcile_approved_snapshots


def _fixture(root: Path):
    staging = root / "data/domain/staging/initial_sources_v1"
    staging.mkdir(parents=True)
    snapshots = root / "data/domain/snapshots"
    snapshots.mkdir(parents=True)
    rows = {
        "cisa-kev": ("cisa_kev_candidate.jsonl", b'{"id":"CVE-1","text":"defensive metadata"}\\n',
                     "snapshots/cisa-kev.jsonl", "owner-decision:phase6:2026-11-13:cisa-kev:APPROVE"),
        "openai-gsm8k": ("gsm8k_train_candidate.jsonl", b'{"id":"gsm8k-train-1","text":"math train"}\\n',
                         "snapshots/gsm8k-train.jsonl", "owner-decision:phase6:2026-11-13:openai-gsm8k:APPROVE"),
    }
    registry_sources = []
    auth_sources = {}
    for source_id, (filename, payload, snapshot_path, owner_ref) in rows.items():
        (staging / filename).write_bytes(payload)
        digest = hashlib.sha256(payload).hexdigest()
        registry_sources.append({
            "id": source_id, "status": "APPROVED", "snapshot_sha256": digest,
            "snapshot_path": snapshot_path, "authorization_reference": owner_ref,
        })
        auth_sources[source_id] = {
            "source_id": source_id, "investigation_completed": True,
            "legal_review_completed": True, "technical_review_completed": True,
            "owner_authorization": True, "owner_authorization_reference": owner_ref,
            "owner_decision": "APPROVED", "snapshot_verified": True,
            "incorporation_authorized": True, "hard_block": False,
            "ingestion_execution_authorized": True,
            "ingestion_execution_authorization_reference": "owner-ingestion-grant",
            "tokenizer_execution_authorized": True,
            "tokenizer_execution_authorization_reference": "owner-tokenizer-grant",
        }
    (root / "data/domain/sources.registry.json").write_text(json.dumps({
        "format": "axyron-domain-corpus-source-registry-v1",
        "sources": registry_sources,
    }), encoding="utf-8")
    (root / "data/domain/reviews/owner_decisions").mkdir(parents=True)
    (root / "data/domain/reviews/owner_decisions/source_authorization_status.json").write_text(
        json.dumps({"format": "axyron-source-authorization-status-v1",
                    "execution_allowed": True, "sources": auth_sources}),
        encoding="utf-8",
    )
    return rows


def test_check_only_verifies_hashes_without_copying(tmp_path):
    _fixture(tmp_path)
    report = reconcile_approved_snapshots(tmp_path)
    assert report["status"] == "READY"
    assert report["sources_checked"] == 2
    assert all(item["status"] == "verified_ready_to_copy" for item in report["sources"])
    assert not (tmp_path / "data/domain/snapshots/cisa-kev.jsonl").exists()
    assert report["safety"]["gsm8k_test_touched"] is False


def test_apply_materializes_only_approved_train_snapshots(tmp_path):
    _fixture(tmp_path)
    report = reconcile_approved_snapshots(tmp_path, apply=True)
    assert report["status"] == "PASS"
    assert all(item["status"] == "materialized_and_verified" for item in report["sources"])
    assert (tmp_path / "data/domain/snapshots/cisa-kev.jsonl").is_file()
    assert (tmp_path / "data/domain/snapshots/gsm8k-train.jsonl").is_file()
    assert not (tmp_path / "data/domain/snapshots/gsm8k-test.jsonl").exists()


def test_hash_mismatch_fails_closed(tmp_path):
    _fixture(tmp_path)
    candidate = tmp_path / "data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl"
    candidate.write_bytes(b"tampered")
    report = reconcile_approved_snapshots(tmp_path, apply=True)
    assert report["status"] == "BLOCKED"
    assert any("cisa-kev:staging_candidate_hash_mismatch" in item for item in report["blockers"])
    assert not (tmp_path / "data/domain/snapshots/cisa-kev.jsonl").exists()


def test_missing_operation_authorization_blocks_copy(tmp_path):
    _fixture(tmp_path)
    path = tmp_path / "data/domain/reviews/owner_decisions/source_authorization_status.json"
    state = json.loads(path.read_text(encoding="utf-8"))
    state["execution_allowed"] = False
    path.write_text(json.dumps(state), encoding="utf-8")
    report = reconcile_approved_snapshots(tmp_path, apply=True)
    assert report["status"] == "BLOCKED"
    assert "ingestion_authorization_gate_blocked" in report["blockers"]
    assert not (tmp_path / "data/domain/snapshots/cisa-kev.jsonl").exists()
