from __future__ import annotations

import hashlib
import json
from datetime import date
from pathlib import Path

from atomic_native.phase13_launch_protocol import check_gsm8k_test_isolation, evaluate_launch_gates
from atomic_native.phase14_evidence_registry import (
    EvidenceRegistry,
    build_owner_approval_package,
    build_readiness_report,
    evaluate_evidence_for_phase13,
    make_evidence_record,
    validate_budget_evidence,
    validate_corpus_tokenizer_evidence,
    validate_evidence_record,
    validate_hardware_evidence,
    validate_owner_authorization_evidence,
)

ROOT = Path(__file__).resolve().parents[2]
CFG = ROOT / "configs/training_axyron_first_real_training_v1.json"


def _base_record(**overrides):
    payload = overrides.pop("payload", {"note": "ok"})
    rec = make_evidence_record(
        evidence_type=overrides.pop("evidence_type", "owner_authorization"),
        operation=overrides.pop("operation", "training_execution"),
        payload=payload,
        scope=overrides.pop("scope", "phase14-test-scope"),
        owner_authorization_id=overrides.pop("owner_authorization_id", "auth-001"),
        issued_at=overrides.pop("issued_at", "2026-11-13"),
        expires_at=overrides.pop("expires_at", None),
        provenance=overrides.pop("provenance", {"source": "owner", "method": "explicit_document"}),
    )
    rec.update(overrides)
    # recompute hash if payload/identity changed
    body = {k: rec[k] for k in ["evidence_type", "operation", "scope", "owner_authorization_id", "issued_at", "expires_at", "payload", "provenance"] if rec.get(k) is not None}
    rec["content_hash"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    return rec


def test_valid_evidence_registered_and_incomplete_rejected():
    reg = EvidenceRegistry(ROOT)
    rec = _base_record()
    res = reg.register(rec, today=date(2026, 11, 13))
    assert res["valid"] is True and res["registered"] is True and res["execution_allowed"] is False
    assert rec["evidence_id"] in reg.records
    # incomplete
    bad = _base_record()
    bad["scope"] = ""
    body = {k: bad[k] for k in ["evidence_type", "operation", "scope", "owner_authorization_id", "issued_at", "expires_at", "payload", "provenance"] if bad.get(k) is not None}
    bad["content_hash"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    v = validate_evidence_record(bad)
    assert v["valid"] is False and "missing_scope" in v["blockers"]


def test_hash_mismatch_revoked_and_inherited_authorization_rejected():
    rec = _base_record()
    rec["content_hash"] = "0" * 64
    v = validate_evidence_record(rec)
    assert v["valid"] is False and "content_hash_mismatch" in v["blockers"]
    # revoked
    rec2 = _base_record(revocation={"revoked": True, "reason": "owner_revoked"})
    v = validate_evidence_record(rec2)
    assert v["valid"] is False and v["status"] == "REVOKED"
    # inherited owner auth rejected
    va = validate_owner_authorization_evidence({
        "owner_decision_explicit": True, "authorization_id": "A1", "authorized_operation": "training_execution",
        "scope_exact": "train", "revoked": False, "revocation_or_validity": "valid", "revocable": True,
        "inherited_from": "corpus",
    })
    assert va["valid"] is False and "authorization_inheritance_forbidden" in va["blockers"]
    va2 = validate_owner_authorization_evidence({
        "owner_decision_explicit": False, "authorization_id": "A1", "authorized_operation": "training_execution",
        "scope_exact": "train", "revoked": False, "revocation_or_validity": "valid", "revocable": True,
        "technical_approval_promoted": True,
    })
    assert va2["valid"] is False


def test_budget_rejected_without_approval_or_real_price():
    bad = {
        "owner_approved": False, "max_budget_authorized": 100, "currency": "USD", "spend_limit": 50,
        "real_price_confirmed_by_onlinegpu": False, "documented_estimated_cost": 40,
        "recurring_charges_unauthorized_absent": True,
    }
    v = validate_budget_evidence(bad)
    assert v["valid"] is False
    assert "budget_owner_approval_missing" in v["blockers"]
    assert "real_price_not_confirmed_by_onlinegpu" in v["blockers"]
    ok = {
        "owner_approved": True, "max_budget_authorized": 100, "currency": "USD", "spend_limit": 50,
        "real_price_confirmed_by_onlinegpu": True, "documented_estimated_cost": 40,
        "estimated_or_confirmed_total": 45, "recurring_charges_unauthorized_absent": True,
    }
    assert validate_budget_evidence(ok)["valid"] is True


def test_hardware_simulated_rejected_for_measured_preflight_not_verified():
    sim = {
        "measurement_class": "SIMULATED", "provider": "OnlineGPU", "gpu_model_exact": "A4000",
        "vram_available": "16GB", "cuda_version": "12.1", "bf16_compatible": True,
        "pytorch_versions": "2.3+cu121", "ram_available": "64GB", "storage_mnt_vol_available": "200GB",
        "connectivity_status": "OK", "preflight_result": "PASS", "measurement_date": "2026-11-13",
        "measurement_provenance": "simulated",
    }
    v = validate_hardware_evidence(sim, require_real_measurement=True)
    assert v["valid"] is False
    assert "simulation_or_estimate_not_allowed_for_real_hardware_gate" in v["blockers"]
    bad_pf = dict(sim, measurement_class="MEASURED", preflight_result="FAIL")
    assert "preflight_not_verified_pass" in validate_hardware_evidence(bad_pf, require_real_measurement=True)["blockers"]
    good = dict(sim, measurement_class="MEASURED", measurement_provenance="real_probe")
    assert validate_hardware_evidence(good, require_real_measurement=True)["valid"] is True


def test_gsm8k_test_contamination_rejected_and_corpus_tokenizer_controls():
    v = validate_corpus_tokenizer_evidence({
        "tokenizer_algorithm": "ByteBPE", "tokenizer_vocab_size": 8192, "tokenizer_train_only": True,
        "isolation_inputs": {"training_paths": ["data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl"]},
    }, root=ROOT)
    assert v["valid"] is False and any("gsm8k" in b for b in v["blockers"])
    ok = validate_corpus_tokenizer_evidence({
        "tokenizer_algorithm": "ByteBPE", "tokenizer_vocab_size": 8192, "tokenizer_train_only": True,
        "isolation_inputs": {}, "gsm8k_test_records": 1319,
    }, root=ROOT)
    assert ok["gsm8k_isolation"]["isolated"] is True
    built = validate_corpus_tokenizer_evidence({"corpus_built": True, "tokenizer_built": True}, root=ROOT)
    assert "corpus_or_tokenizer_execution_not_allowed_in_phase14" in built["blockers"]


def test_canonical_config_integrity_execution_allowed_false_and_phase13_integration():
    before = hashlib.sha256(CFG.read_bytes()).hexdigest()
    reg = EvidenceRegistry(ROOT)
    ev = evaluate_evidence_for_phase13(reg)
    assert ev["execution_allowed"] is False and ev["activates_operations"] is False
    assert ev["canonical_config_sha256"] == before
    assert hashlib.sha256(CFG.read_bytes()).hexdigest() == before
    # simulated hardware evidence registered but should produce blocker findings
    hw = make_evidence_record("hardware_evidence", "gpu_acquisition_use", {
        "measurement_class": "SIMULATED", "provider": "OnlineGPU", "gpu_model_exact": "A4000",
        "vram_available": "16GB", "cuda_version": "12.1", "bf16_compatible": True,
        "pytorch_versions": "2.3", "ram_available": "64GB", "storage_mnt_vol_available": "200GB",
        "connectivity_status": "OK", "preflight_result": "PASS", "measurement_date": "2026-11-13",
        "measurement_provenance": "sim",
    }, scope="hw", provenance={"source": "test"})
    reg.register(hw)
    gates = evaluate_launch_gates(ROOT, context={"evidence_registry": reg})
    assert gates["execution_allowed"] is False
    assert gates["gates"]["hardware_onlinegpu_verified"]["status"] == "BLOCKED"
    assert "source_snapshots_hashes" in [g["id"] for g in gates["ordered_gates"]]
    assert check_gsm8k_test_isolation({})["isolated"] is True

    pkg = build_owner_approval_package()
    assert pkg["approvals_recorded"] is False and pkg["execution_allowed"] is False
    assert len(pkg["items"]) == 6 and all(i["independent"] and i["inheritable"] is False for i in pkg["items"])
    rr = build_readiness_report(ROOT, reg)
    assert rr["execution_allowed"] is False and rr["training_completed_percent"] == 0
    assert rr["technical_preparation_note"].startswith("Porcentaje técnico")
