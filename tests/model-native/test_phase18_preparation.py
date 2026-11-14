from __future__ import annotations

import hashlib
import json
import os
from datetime import date
from pathlib import Path

import pytest

from atomic_native.corpus import CorpusDocument, build_manifest
from atomic_native.phase13_launch_protocol import evaluate_launch_gates
from atomic_native.phase14_evidence_registry import EvidenceRegistry, make_evidence_record
from atomic_native.phase15_checkpoint_integrity import build_checkpoint_manifest, sha256_file
from atomic_native.phase15_recovery_protocol import plan_recovery
from atomic_native.phase17_integration import EXPECTED_CANONICAL_CONFIG_SHA256, integrated_readiness_assessment
from atomic_native.phase18_execution_contract import build_contract_template, contract_fingerprint, validate_execution_contract
from atomic_native.phase18_portability import (
    assert_persistent_volume_ready,
    build_portability_report,
    check_persistent_volume,
    find_non_portable_absolute_paths,
    resolve_portable_paths,
)
from atomic_native.phase18_preparation import (
    build_phase18_readiness,
    compute_cost_state,
    validate_execution_security_preconditions,
    validate_gsm8k_test_isolation_strict,
    validate_source_hash_and_invalidate,
    verify_corpus_determinism,
    verify_storage_preconditions,
)

ROOT = Path(__file__).resolve().parents[2]


def _docs(n=3):
    out = []
    for i in range(n):
        out.append({
            "id": f"d{i}", "text": f"texto {i} suficiente para manifest", "source": f"src-{i}",
            "license": "CC0-1.0", "provenance": f"prov-{i}", "authorization": f"record:auth-{i}",
        })
    return out


def _owner_payload(op, auth_id):
    return {
        "owner_decision_explicit": True,
        "authorization_id": auth_id,
        "authorized_operation": op,
        "scope_exact": f"scope-{op}",
        "issued_at": "2026-12-02",
        "revocation_or_validity": "valid",
        "revoked": False,
        "revocable": True,
    }


def _base_registry_with_training_auth():
    reg = EvidenceRegistry(ROOT)
    rec = make_evidence_record("owner_authorization", "training_execution", _owner_payload("training_execution", "AUTH-T"), scope="scope-training_execution", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02")
    reg.register(rec, today=date(2026, 12, 2))
    return reg, rec["evidence_id"]


def test_portable_paths_from_different_roots_and_no_vps_dependency(tmp_path, monkeypatch):
    env = {"AXYRON_REPO_ROOT": str(tmp_path), "AXYRON_PERSISTENT_VOLUME": str(tmp_path / "vol"), "AXYRON_TEMP_DIR": str(tmp_path / "tmp"), "AXYRON_ARTIFACT_DIR": str(tmp_path / "art")}
    paths = resolve_portable_paths(env=env)
    assert paths.repo_root == str(tmp_path.resolve())
    assert str(tmp_path / "vol") in paths.persistent_volume
    issues = find_non_portable_absolute_paths(paths.to_dict(), allow_persistent_volume=paths.persistent_volume)
    assert not any(i["path"].startswith("/home/korzadi") for i in issues)
    report = build_portability_report(tmp_path, env=env)
    assert report["vps_home_dependency_eliminated"] is True
    assert report["execution_allowed"] is False


def test_persistent_volume_absent_or_unverified_blocks_required_ops(tmp_path):
    missing = tmp_path / "missing-vol"
    chk = check_persistent_volume(missing, require_verified=True)
    assert chk["status"] == "BLOCKED" and "persistent_volume_missing" in chk["blockers"]
    with pytest.raises(PermissionError):
        assert_persistent_volume_ready(missing, operation="future_checkpoint_write")
    st = verify_storage_preconditions(tmp_path / "missing-vol" / "runs", require_persistent=True, persistent_volume=missing)
    assert st["ok"] is False and st["status"] == "BLOCKED"


def test_persistent_volume_full_or_unverified_blocks(tmp_path):
    vol = tmp_path / "vol"
    vol.mkdir()
    # simulate insufficient space / full condition via min_free_bytes larger than available
    huge = 10 ** 18
    chk = check_persistent_volume(vol, min_free_bytes=huge, require_verified=True)
    assert chk["status"] == "BLOCKED" and "persistent_volume_insufficient_space" in chk["blockers"]
    # unverified/inaccessible: symlink persistent volume must be blocked (fail-closed)
    link = tmp_path / "vol_link"
    link.symlink_to(vol, target_is_directory=True)
    chk2 = check_persistent_volume(link, require_verified=True)
    assert chk2["status"] == "BLOCKED" and "persistent_volume_symlink_not_allowed" in chk2["blockers"]
    st = verify_storage_preconditions(link / "runs", require_persistent=True, persistent_volume=link)
    assert st["ok"] is False and st["status"] == "BLOCKED"


def test_reproducible_contract_fingerprint_and_incompatible_contract(tmp_path):
    env = {"AXYRON_REPO_ROOT": str(ROOT), "AXYRON_PERSISTENT_VOLUME": str(tmp_path / "vol")}
    c1 = build_contract_template(ROOT, env=env)
    c2 = build_contract_template(ROOT, env=env)
    c1["corpus_identity"] = c2["corpus_identity"] = "cid"
    c1["corpus_hash"] = c2["corpus_hash"] = "a" * 64
    c1["tokenizer_identity"] = c2["tokenizer_identity"] = "tid"
    c1["tokenizer_hash"] = c2["tokenizer_hash"] = "b" * 64
    assert contract_fingerprint(c1) == contract_fingerprint(c2)
    c2["corpus_hash"] = "c" * 64
    assert contract_fingerprint(c1) != contract_fingerprint(c2)
    v = validate_execution_contract(c1, root=ROOT)
    assert v["valid"] is False and v["execution_allowed"] is False  # missing linkage/auth/budget/price


def test_contract_linked_to_f14_evidence_and_rejects_revoked_hash_mismatch(tmp_path):
    reg, eid = _base_registry_with_training_auth()
    c = build_contract_template(ROOT, env={"AXYRON_PERSISTENT_VOLUME": str(tmp_path / "vol")})
    c.update({
        "corpus_identity": "corpus-x", "corpus_hash": "a" * 64,
        "tokenizer_identity": "tok-x", "tokenizer_hash": "b" * 64,
        "authorized_budget": 100.0, "spend_limit": 50.0,
        "onlinegpu_real_price_confirmed": True,
        "owner_authorization_id": "AUTH-T",
        "owner_authorization_evidence_id": eid,
        "execution_date": "2026-12-02",
        "linked_evidence_ids": [eid],
    })
    v = validate_execution_contract(c, root=ROOT, registry=reg, today=date(2026, 12, 2))
    # still blocked by other real-world preconditions (hardware/preflight/corpus build etc may be absent in contract scope) but linkage must be valid
    assert "f14_linked_evidence_ids_missing" not in v["blockers"]
    assert not any("linked_evidence_not_found" in b for b in v["blockers"])
    assert not any(b.startswith(f"{eid}:") and "content_hash_mismatch" in b for b in v["blockers"])

    # revoked evidence
    reg2 = EvidenceRegistry(ROOT)
    rec = make_evidence_record("owner_authorization", "training_execution", {**_owner_payload("training_execution", "AUTH-R"), "revoked": True, "revocation_or_validity": "revoked"}, scope="scope-training_execution", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02", revocation={"revoked": True, "reason": "r", "revoked_at": "2026-12-02"})
    reg2.register(rec, today=date(2026, 12, 2), allow_replace_revoked=True)
    c2 = dict(c)
    c2["owner_authorization_evidence_id"] = rec["evidence_id"]
    c2["linked_evidence_ids"] = [rec["evidence_id"]]
    v2 = validate_execution_contract(c2, root=ROOT, registry=reg2, today=date(2026, 12, 2))
    assert v2["valid"] is False and any("revoked" in b or "not_valid" in b or "evidence_not_valid" in b or "blocked" in b.lower() or rec["evidence_id"] in b for b in v2["blockers"]) or any("f14" in b for b in v2["blockers"])

    # hash altered in registry
    reg3, eid3 = _base_registry_with_training_auth()
    data = reg3.to_dict()
    data["records"][0]["payload"]["scope_exact"] = "tampered"
    tampered = EvidenceRegistry.from_dict(data, root=ROOT)
    c3 = dict(c); c3["owner_authorization_evidence_id"] = eid3; c3["linked_evidence_ids"] = [eid3]
    v3 = validate_execution_contract(c3, root=ROOT, registry=tampered, today=date(2026, 12, 2))
    assert v3["valid"] is False


def test_data_pipeline_determinism_split_separation_and_gsm8k_exclusion():
    rows = _docs(6)
    det = verify_corpus_determinism(rows, seed=7, split=(0.5, 0.25, 0.25))
    assert det["ok"] is True and det["execution_allowed"] is False
    docs = [CorpusDocument(id=r["id"], text=r["text"], source=r["source"], license=r["license"], provenance=r["provenance"], authorization=r["authorization"]) for r in rows]
    m = build_manifest(docs, seed=7, split=(0.5, 0.25, 0.25))
    assert set(r["id"] for r in m["train"]).isdisjoint(set(r["id"] for r in m["validation"]))
    assert set(r["id"] for r in m["train"]).isdisjoint(set(r["id"] for r in m["test"]))
    assert set(r["id"] for r in m["validation"]).isdisjoint(set(r["id"] for r in m["test"]))
    gsm = validate_gsm8k_test_isolation_strict()
    assert gsm["ok"] is True and gsm["records"] == 1319
    assert "c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6" == gsm["sha256"]
    assert "tokenizer" in gsm["forbidden_uses"] and "training" in gsm["forbidden_uses"]


def test_source_hash_change_invalidates_derived_evidence():
    res = validate_source_hash_and_invalidate({"id": "e"}, current_hash="b" * 64, expected_hash="a" * 64)
    assert res["ok"] is False and res["derived_evidence_invalidated"] is True
    assert "source_revision_or_hash_changed_evidence_invalidated" in res["blockers"]


def test_storage_integrity_partial_corrupt_and_recovery_guards(tmp_path):
    base = tmp_path / "runs"
    base.mkdir()
    p = base / "m.bin"
    p.write_bytes(b"data")
    manifest = build_checkpoint_manifest("c1", "configs/training_axyron_first_real_training_v1.json", EXPECTED_CANONICAL_CONFIG_SHA256, 1,
        [{"path": "m.bin", "sha256": sha256_file(p), "size_bytes": p.stat().st_size, "role": "model", "atomic_write": True}],
        execution_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    ok = plan_recovery("unexpected_termination", [manifest], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=True, storage_integrity_verified=True, compatibility_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert ok["selected_checkpoint"]["checkpoint_id"] == "c1" and ok["execution_allowed"] is False
    # corrupt
    p.write_bytes(b"corrupt")
    bad = plan_recovery("file_corruption", [manifest], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=True, storage_integrity_verified=True, compatibility_context={"run_id": "r1", "corpus_hash": "ch", "tokenizer_hash": "th", "config_path": "cfg"})
    assert bad["selected_checkpoint"] is None
    # storage not verified
    nov = plan_recovery("storage_failure", [manifest], expected_config_sha256=EXPECTED_CANONICAL_CONFIG_SHA256, base_dir=base, verify_files=True, storage_integrity_verified=False)
    assert nov["selected_checkpoint"] is None and "storage_integrity_not_verified" in nov["blockers"]


def test_cost_unknown_or_exceeded_blocks_and_security_double_activation():
    unknown = compute_cost_state(onlinegpu_real_price_confirmed=False, authorized_budget=100)
    assert unknown["measurement_class"] == "UNKNOWN" and unknown["ok"] is False
    assert "onlinegpu_real_price_not_confirmed" in unknown["blockers"]
    exceeded = compute_cost_state(onlinegpu_real_price_confirmed=True, price_per_hour=10, estimated_hours=20, authorized_budget=100)
    assert exceeded["stop_required"] is True and "budget_exceeded_or_would_exceed" in exceeded["blockers"]
    sec = validate_execution_security_preconditions(contract_valid=True, authorizations_valid=True, not_revoked=True, hashes_compatible=True, contexts_compatible=True, active_run_lock=True)
    assert sec["preconditions_satisfied"] is False and "double_execution_prevented_active_lock" in sec["blockers"]
    assert sec["allow_transition_to_execution_boundary"] is False and sec["execution_allowed"] is False


def test_attempted_execution_without_authorization_and_no_auto_activation(tmp_path):
    reg = EvidenceRegistry(ROOT)
    c = build_contract_template(ROOT, env={"AXYRON_PERSISTENT_VOLUME": str(tmp_path / "vol")})
    c.update({"corpus_identity": "c", "corpus_hash": "a" * 64, "tokenizer_identity": "t", "tokenizer_hash": "b" * 64, "authorized_budget": 10, "spend_limit": 5, "onlinegpu_real_price_confirmed": True, "execution_date": "2026-12-02", "linked_evidence_ids": ["missing"]})
    v = validate_execution_contract(c, root=ROOT, registry=reg, today=date(2026, 12, 2))
    assert v["valid"] is False and v["execution_allowed"] is False
    gates = evaluate_launch_gates(ROOT)
    assert gates["execution_allowed"] is False
    assert integrated_readiness_assessment(ROOT, reg, today=date(2026, 12, 2))["execution_allowed"] is False


def test_phase18_readiness_advances_without_double_counting_and_zero_training(tmp_path):
    r = build_phase18_readiness(ROOT, today=date(2026, 12, 2))
    assert r["execution_allowed"] is False
    assert r["training_completed_percent"] == 0
    assert r["technical_preparation_estimate_percent"] == 51.0
    assert r["software_data_preparation_percent"] == 78.46
    assert r["gsm8k_test_isolation"]["ok"] is True
    assert r["cost_preparation"]["measurement_class"] == "UNKNOWN"

    scorecard = r["readiness_scorecard"]
    assert scorecard["total"]["max"] == 100
    assert scorecard["total"]["score"] == 51.0
    assert sum(d["max"] for d in scorecard["dimensions"].values()) == 100
    assert sum(d["score"] for d in scorecard["dimensions"].values()) == 51.0
    assert scorecard["dimensions"]["software_control_plane"]["score"] == 36
    assert scorecard["dimensions"]["data_preparation"]["score"] == 15
    assert scorecard["dimensions"]["operational_availability"]["score"] == 0
    assert scorecard["dimensions"]["launch_authorization"]["score"] == 0
    assert scorecard["no_double_counting"] is True

    assert r["component_checks"]["software_canonical_config_identity"] is True
    assert r["component_checks"]["software_phase17_dependency_traceability"] is True
    assert r["component_checks"]["software_phase19_integration_tests"] is True
    assert r["component_checks"]["software_repository_typecheck"] is False
    assert r["component_checks"]["data_authorized_source_snapshots"] is True
    assert r["component_checks"]["data_corpus_built_verified"] is False
    assert r["component_checks"]["data_tokenizer_built_verified"] is False
    assert r["component_checks"]["ops_budget_and_real_onlinegpu_price"] is False
    assert r["component_checks"]["auth_independent_operations"] is False

    hypothetical = build_phase18_readiness(ROOT, today=date(2026, 12, 2), repository_typecheck_passed=True)
    assert hypothetical["technical_preparation_estimate_percent"] == 55.0
    assert hypothetical["component_checks"]["software_repository_typecheck"] is True
