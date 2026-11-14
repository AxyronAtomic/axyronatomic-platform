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
    body = {k: rec[k] for k in ["evidence_type", "operation", "scope", "owner_authorization_id", "issued_at", "expires_at", "payload", "provenance"] if rec.get(k) is not None}
    rec["content_hash"] = hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")).hexdigest()
    return rec


def _owner_payload(**overrides):
    p = {
        "owner_decision_explicit": True,
        "authorization_id": "AUTH-001",
        "authorized_operation": "training_execution",
        "scope_exact": "train-v1",
        "issued_at": "2026-11-13",
        "revocation_or_validity": "valid",
        "revoked": False,
        "revocable": True,
    }
    p.update(overrides)
    return p


def test_valid_evidence_registered_and_incomplete_rejected():
    reg = EvidenceRegistry(ROOT)
    rec = _base_record()
    res = reg.register(rec, today=date(2026, 11, 13))
    assert res["valid"] is True and res["registered"] is True and res["execution_allowed"] is False
    assert rec["evidence_id"] in reg.records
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
    rec2 = _base_record(revocation={"revoked": True, "reason": "owner_revoked", "revoked_at": "2026-11-13"})
    v = validate_evidence_record(rec2)
    assert v["valid"] is False and v["status"] == "REVOKED"
    va = validate_owner_authorization_evidence(_owner_payload(inherited_from="corpus"), {"source": "owner", "method": "doc"})
    assert va["valid"] is False and "authorization_inheritance_forbidden" in va["blockers"]
    va2 = validate_owner_authorization_evidence(_owner_payload(owner_decision_explicit=False, technical_approval_promoted=True), {"source": "owner", "method": "doc"})
    assert va2["valid"] is False and "owner_decision_not_explicit" in va2["blockers"]


def test_authorization_missing_revocation_state_rejected():
    p = _owner_payload()
    p.pop("revocation_or_validity")
    v = validate_owner_authorization_evidence(p, {"source": "owner", "method": "doc"})
    assert v["valid"] is False and "revocation_or_validity_missing" in v["blockers"]


def test_tampered_registry_duplicate_and_reload_revoked_blocked():
    rec = _base_record(evidence_id="ev-fixed-1", payload=_owner_payload(), provenance={"source": "owner", "method": "doc"})
    reg = EvidenceRegistry(ROOT)
    assert reg.register(rec)["registered"] is True
    dup = _base_record(evidence_id="ev-fixed-1", payload=_owner_payload(authorization_id="AUTH-002"), provenance={"source": "owner", "method": "doc"})
    rdup = reg.register(dup)
    assert rdup["registered"] is False and "duplicate_evidence_id" in rdup["blockers"]
    data = reg.to_dict()
    data["records"][0]["content_hash"] = "f" * 64  # tamper
    reg2 = EvidenceRegistry.from_dict(data, root=ROOT)
    assert "ev-fixed-1" not in reg2.records and "ev-fixed-1" in reg2.blocked_records
    # revoked stays revoked on reload
    reg3 = EvidenceRegistry(ROOT)
    rec3 = _base_record(evidence_id="ev-rev", payload=_owner_payload(), provenance={"source": "owner", "method": "doc"})
    reg3.register(rec3)
    reg3.revoke("ev-rev", "owner decision", "2026-11-13T00:00:00Z")
    reloaded = EvidenceRegistry.from_dict(reg3.to_dict(), root=ROOT)
    assert "ev-rev" not in reloaded.records
    assert reloaded.blocked_records["ev-rev"]["status"] == "REVOKED"
    assert len(reloaded.get_valid("owner_authorization")) == 0


def test_invalid_audit_rejected_on_load_and_save_persistence(tmp_path):
    reg = EvidenceRegistry(ROOT)
    rec = _base_record(payload=_owner_payload(), provenance={"source": "owner", "method": "doc"})
    reg.register(rec)
    path = tmp_path / "reg.json"
    reg.save(path)
    obj = json.loads(path.read_text())
    obj["audit"] = [{"action": "x"}]  # invalid timestamp/status
    path.write_text(json.dumps(obj))
    reg2 = EvidenceRegistry.load(path, root=ROOT)
    assert any("audit" in b for b in [d.get("details", {}).get("blockers", []) for d in reg2.audit] for b in b)
    # corruption/integrity mismatch blocks trust
    obj2 = json.loads((tmp_path / "reg.json").read_text())
    obj2["records"] = []
    obj2["audit"] = []
    (tmp_path / "bad.json").write_text(json.dumps({**reg.to_dict(), "records": [] , "audit": [] , "integrity_sha256": "bad"}))
    reg3 = EvidenceRegistry.load(tmp_path / "bad.json", root=ROOT)
    assert len(reg3.records) == 0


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
        "evidence_stage": "preparation_no_execution",
        "tokenizer_algorithm": "ByteBPE", "tokenizer_vocab_size": 8192, "tokenizer_train_only": True,
        "isolation_inputs": {"training_paths": ["data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl"]},
    }, root=ROOT)
    assert v["valid"] is False and any("gsm8k" in b for b in v["blockers"])
    ok = validate_corpus_tokenizer_evidence({
        "evidence_stage": "preparation_no_execution",
        "tokenizer_algorithm": "ByteBPE", "tokenizer_vocab_size": 8192, "tokenizer_train_only": True,
        "isolation_inputs": {}, "gsm8k_test_records": 1319,
    }, root=ROOT)
    assert ok["gsm8k_isolation"]["isolated"] is True
    # future/executed build without independent authorization must fail
    built = validate_corpus_tokenizer_evidence({
        "evidence_stage": "executed_build_verified", "corpus_built": True, "tokenizer_built": False,
        "tokenizer_algorithm": "ByteBPE", "tokenizer_vocab_size": 8192, "tokenizer_train_only": True,
        "integrity_verified": True,
    }, root=ROOT, evidence_type="corpus_integrity")
    assert built["valid"] is False and "independent_corpus_build_authorization_missing" in built["blockers"]


def test_generic_valid_record_does_not_count_as_operational_approval():
    reg = EvidenceRegistry(ROOT)
    rec = _base_record(evidence_type="budget_approval", operation="budget", payload={"note": "valid-ish"}, provenance={"source": "x", "method": "y"})
    assert reg.register(rec)["registered"] is True
    rr = build_readiness_report(ROOT, reg)
    assert rr["evidences_available"]["budget_valid"] == 0
    assert rr["evidences_available"]["owner_authorizations_valid"] == 0


def test_canonical_config_integrity_execution_allowed_false_and_phase13_integration():
    before = hashlib.sha256(CFG.read_bytes()).hexdigest()
    reg = EvidenceRegistry(ROOT)
    ev = evaluate_evidence_for_phase13(reg)
    assert ev["execution_allowed"] is False and ev["activates_operations"] is False
    assert ev["canonical_config_sha256"] == before
    assert hashlib.sha256(CFG.read_bytes()).hexdigest() == before
    hw = make_evidence_record("hardware_evidence", "gpu_acquisition_use", {
        "measurement_class": "SIMULATED", "provider": "OnlineGPU", "gpu_model_exact": "A4000",
        "vram_available": "16GB", "cuda_version": "12.1", "bf16_compatible": True,
        "pytorch_versions": "2.3", "ram_available": "64GB", "storage_mnt_vol_available": "200GB",
        "connectivity_status": "OK", "preflight_result": "PASS", "measurement_date": "2026-11-13",
        "measurement_provenance": "sim",
    }, scope="hw", provenance={"source": "test", "method": "doc"})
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
