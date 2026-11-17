import hashlib
import json
from pathlib import Path

import pytest

from atomic_native.corpus_cli import build_corpus, review_report
from atomic_native.tokenizer_cli import build_tokenizer, verify_tokenizer

DOMAINS = ("software_engineering", "cybersecurity_defensive", "reasoning")


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _write_rows(path: Path, domain: str, count: int, prefix: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for index in range(count):
            row = {
                "id": f"{prefix}-{index}",
                "domain": domain,
                "text": f"{prefix} {domain} record {index}: deterministic approved training material.",
                "prompt": f"{prefix} {domain} question {index}?",
                "completion": f"approved answer {index}",
                "source": f"{prefix}-source",
                "license": "CC0-1.0",
                "provenance": f"{prefix}:{index}",
                "authorization": f"record:owner-approval-{prefix}",
                "review_status": "APPROVED",
                "group_id": f"{prefix}-group-{index}",
            }
            handle.write(json.dumps(row, sort_keys=True) + "\n")


def _approved_registry(root: Path):
    sources = []
    corpus_files = []
    for domain in DOMAINS:
        source_id = f"{domain}-source"
        train_path = root / "staging" / f"{domain}_train.jsonl"
        eval_path = root / "staging" / f"{domain}_eval.jsonl"
        _write_rows(train_path, domain, 100, source_id)
        _write_rows(eval_path, domain, 50, f"{source_id}-eval")
        source_files = [
            {"path": str(train_path), "role": "training", "domain": domain, "sha256": _sha(train_path)},
            {"path": str(eval_path), "role": "evaluation", "domain": domain, "sha256": _sha(eval_path)},
        ]
        snapshot_path = root / "snapshots" / f"{source_id}.jsonl"
        snapshot_path.parent.mkdir(parents=True, exist_ok=True)
        snapshot_path.write_bytes(train_path.read_bytes())
        snapshot_digest = _sha(snapshot_path)
        sources.append({
            "id": source_id,
            "status": "APPROVED",
            "name": source_id,
            "domain": domain,
            "source_url": f"https://example.invalid/{source_id}",
            "provenance": f"fixture:{source_id}",
            "license": "CC0-1.0",
            "license_evidence_url": f"https://example.invalid/{source_id}/license",
            "training_use_allowed": True,
            "commercial_use_allowed": True,
            "rights_review_status": "CLEARED",
            "authorization_reference": f"record:owner-approval-{source_id}",
            "attribution_requirements": "retain fixture provenance",
            "redistribution_restrictions": "fixture-only",
            "reviewed_by": "fixture-owner",
            "approval_evidence": f"fixture-approval:{source_id}",
            "snapshot_sha256": snapshot_digest,
            "snapshot_path": f"snapshots/{source_id}.jsonl",
            "source_version": "fixture-v1",
            "captured_at": "2026-11-13",
            "corpus_files": source_files,
        })
        corpus_files.extend(source_files)
    registry = {
        "format": "axyron-domain-corpus-source-registry-v1",
        "status": "APPROVED_FIXTURE",
        "sources": sources,
        "candidate_sources": [],
        "excluded_sources": [],
    }
    registry_path = root / "registry.json"
    registry_path.write_text(json.dumps(registry), encoding="utf-8")
    return registry_path


def _tokenizer_authorization_status(root: Path):
    sources = {}
    for domain in DOMAINS:
        source_id = domain + '-source'
        sources[source_id] = {
            'source_id': source_id, 'domain': domain,
            'investigation_completed': True, 'legal_review_completed': True,
            'technical_review_completed': True, 'owner_authorization': True,
            'snapshot_verified': True, 'incorporation_authorized': True,
            'hard_block': False, 'block_reason': None, 'owner_decision': 'APPROVED',
            'owner_authorization_reference': 'record:owner-approval-' + source_id,
            'ingestion_execution_authorized': True,
            'ingestion_execution_authorization_reference': 'record:ingestion-grant-' + source_id,
            'tokenizer_execution_authorized': True,
            'tokenizer_execution_authorization_reference': 'record:tokenizer-grant-' + source_id,
        }
    path = root / 'authorization.json'
    path.write_text(json.dumps({
        'format': 'axyron-source-authorization-status-v1',
        'execution_allowed': True, 'sources': sources,
    }), encoding='utf-8')
    return path

def test_blocked_registry_reports_no_approval(tmp_path):
    registry = {
        "format": "axyron-domain-corpus-source-registry-v1",
        "status": "CANDIDATES_IDENTIFIED_HUMAN_REVIEW_REQUIRED",
        "sources": [],
        "candidate_sources": [{
            "id": "candidate",
            "domain": "reasoning",
            "license": "MIT",
            "status": "CANDIDATE_NOT_APPROVED",
        }],
        "excluded_sources": [{"id": "bad", "status": "EXCLUDED", "reason": "no rights"}],
    }
    registry_path = tmp_path / "registry.json"
    registry_path.write_text(json.dumps(registry), encoding="utf-8")
    staging = tmp_path / "staging"
    staging.mkdir()
    report = review_report(str(registry_path), str(staging))
    assert report["registry_counts"]["approved"] == 0
    assert report["classification_counts"] == {
        "A_usable": 0, "B_usable_with_conditions": 0,
        "C_pending_review": 1, "D_excluded": 1,
    }
    assert report["ready_for_corpus_preparation"] is False
    assert "source_registry_has_no_approved_sources" in report["blockers"]
    blocked = build_corpus(str(registry_path), str(staging), str(tmp_path / "out"))
    assert blocked["status"] == "BLOCKED"
    assert "source_registry_has_no_approved_sources" in blocked["blockers"]
    assert not (tmp_path / "out" / "manifest" / "manifest.json").exists()


def test_build_and_tokenizer_only_from_train(tmp_path):
    registry_path = _approved_registry(tmp_path)
    out = tmp_path / "out"
    report = build_corpus(str(registry_path), str(tmp_path / "staging"), str(out), authorization_status=str(_tokenizer_authorization_status(tmp_path)))
    assert report["status"] == "PASS", report
    assert report["evaluation_records"] == 150
    assert report["source_registry_gate"]["status"] == "PASS"
    assert report["test_split_used_for_training"] is False
    authorization_status = _tokenizer_authorization_status(tmp_path)
    manifest = json.loads((out / "manifest" / "manifest.json").read_text())
    assert manifest["counts"]["train"] + manifest["counts"]["validation"] + manifest["counts"]["test"] == 300

    sidecar = build_tokenizer(
        report["manifest_path"], str(out / "tokenizer.json"),
        vocab_size=300, source_registry=str(registry_path),
        authorization_status=str(authorization_status),
    )
    assert sidecar["vocab_size"] == 300
    assert sidecar["trained_on"] == ["train"]
    assert sidecar["train_only"] is True
    assert sidecar["validation_used"] is False
    assert sidecar["test_used"] is False
    assert sidecar["training_documents_used"] == manifest["counts"]["train"]
    assert sidecar["validation_document_count"] == manifest["counts"]["validation"]
    assert sidecar["test_document_count"] == manifest["counts"]["test"]
    assert sidecar["manifest_sha256"] == manifest["manifest_sha256"]
    assert sidecar["training_document_gate"]["status"] == "PASS"
    assert sidecar["source_registry_gate_status"] == "PASS"
    verified = verify_tokenizer(str(out / "tokenizer.json"))
    assert verified["status"] == "PASS", verified


def test_tokenizer_ignores_unincorporated_candidate_and_excluded_sources(tmp_path):
    registry_path = _approved_registry(tmp_path)
    registry = json.loads(registry_path.read_text())
    registry["candidate_sources"] = [{
        "id": "deferred-source", "status": "CANDIDATE_NOT_APPROVED",
        "domain": "software_engineering",
    }]
    registry["excluded_sources"] = [{
        "id": "excluded-source", "status": "EXCLUDED",
        "reason": "not authorized",
    }]
    registry_path.write_text(json.dumps(registry), encoding="utf-8")
    report = build_corpus(
        str(registry_path), str(tmp_path / "staging"), str(tmp_path / "out"),
        authorization_status=str(_tokenizer_authorization_status(tmp_path)),
    )
    assert report["status"] == "PASS", report
    sidecar = build_tokenizer(
        report["manifest_path"], str(tmp_path / "out" / "tokenizer.json"),
        vocab_size=300, source_registry=str(registry_path),
        authorization_status=str(_tokenizer_authorization_status(tmp_path)),
    )
    assert sidecar["source_registry_gate_status"] == "PASS"
    assert sidecar["training_document_gate"]["status"] == "PASS"
    assert sidecar["training_source_ids"] == sorted(
        f"{domain}-source" for domain in DOMAINS
    )


def test_tokenizer_refuses_unapproved_fixture_by_default(tmp_path):
    registry_path = _approved_registry(tmp_path)
    report = build_corpus(str(registry_path), str(tmp_path / "staging"), str(tmp_path / "out"), authorization_status=str(_tokenizer_authorization_status(tmp_path)))
    with pytest.raises(ValueError, match="source_registry_required"):
        build_tokenizer(report["manifest_path"], str(tmp_path / "tokenizer.json"), vocab_size=300)


def test_builder_rejects_tampered_snapshot(tmp_path):
    registry_path = _approved_registry(tmp_path)
    registry = json.loads(registry_path.read_text())
    registry["sources"][0]["corpus_files"][0]["sha256"] = "f" * 64
    registry_path.write_text(json.dumps(registry), encoding="utf-8")
    with pytest.raises(ValueError, match="snapshot_hash_mismatch"):
        build_corpus(str(registry_path), str(tmp_path / "staging"), str(tmp_path / "out"), authorization_status=str(_tokenizer_authorization_status(tmp_path)))


def test_tokenizer_build_rejects_tampered_manifest(tmp_path):
    registry_path = _approved_registry(tmp_path)
    report = build_corpus(str(registry_path), str(tmp_path / "staging"), str(tmp_path / "out"), authorization_status=str(_tokenizer_authorization_status(tmp_path)))
    manifest_path = Path(report["manifest_path"])
    manifest = json.loads(manifest_path.read_text())
    manifest["counts"]["train"] = manifest["counts"]["train"] + 1
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    with pytest.raises(ValueError, match="compact_manifest_hash_mismatch|manifest_verification_failed|compact_split_count_mismatch"):
        build_tokenizer(report["manifest_path"], str(tmp_path / "tokenizer.json"), vocab_size=300, source_registry=str(registry_path))


def test_tokenizer_build_rejects_unapproved_source_document(tmp_path):
    registry_path = _approved_registry(tmp_path)
    report = build_corpus(str(registry_path), str(tmp_path / "staging"), str(tmp_path / "out"), authorization_status=str(_tokenizer_authorization_status(tmp_path)))
    registry = json.loads(registry_path.read_text())
    registry["sources"] = [s for s in registry["sources"] if s["id"] != "software_engineering-source"]
    tampered_registry = tmp_path / "registry_without_sw.json"
    tampered_registry.write_text(json.dumps(registry), encoding="utf-8")
    authorization_status = _tokenizer_authorization_status(tmp_path)
    with pytest.raises(ValueError, match="source_registry_gate_blocked|tokenizer_training_gate_blocked|record_source_not_approved"):
        build_tokenizer(report["manifest_path"], str(tmp_path / "tokenizer.json"), vocab_size=300, source_registry=str(tampered_registry), authorization_status=str(authorization_status))


def test_tokenizer_verify_fails_when_sidecar_claims_validation_used(tmp_path):
    registry_path = _approved_registry(tmp_path)
    report = build_corpus(str(registry_path), str(tmp_path / "staging"), str(tmp_path / "out"), authorization_status=str(_tokenizer_authorization_status(tmp_path)))
    out = tmp_path / "tokenizer.json"
    authorization_status = _tokenizer_authorization_status(tmp_path)
    build_tokenizer(report["manifest_path"], str(out), vocab_size=300, source_registry=str(registry_path), authorization_status=str(authorization_status))
    sidecar_path = Path(str(out) + ".manifest.json")
    sidecar = json.loads(sidecar_path.read_text())
    sidecar["validation_used"] = True
    sidecar["train_only"] = False
    sidecar_path.write_text(json.dumps(sidecar), encoding="utf-8")
    verified = verify_tokenizer(str(out))
    assert verified["status"] == "FAIL"
    assert "tokenizer_used_non_train_split" in verified["blockers"] or "tokenizer_not_train_only" in verified["blockers"]
