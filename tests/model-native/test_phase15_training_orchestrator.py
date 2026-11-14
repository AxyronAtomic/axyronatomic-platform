from __future__ import annotations

import hashlib
from datetime import date
from pathlib import Path

from atomic_native.phase14_evidence_registry import EvidenceRegistry, make_evidence_record
from atomic_native.phase15_training_orchestrator import plan_training_orchestration

ROOT = Path(__file__).resolve().parents[2]
CFG = ROOT / "configs/training_axyron_first_real_training_v1.json"
CFG_HASH = hashlib.sha256(CFG.read_bytes()).hexdigest()


def _auth(op):
    return {
        "owner_decision_explicit": True, "authorization_id": f"AUTH-{op}", "authorized_operation": op,
        "scope_exact": f"scope-{op}", "issued_at": "2026-12-02", "revocation_or_validity": "valid",
        "revoked": False, "revocable": True,
    }


def _reg_base():
    reg = EvidenceRegistry(ROOT)
    for op in ["training_execution", "gpu_acquisition_use", "source_incorporation_corpus_build", "tokenizer_build"]:
        rec = make_evidence_record("owner_authorization", op, _auth(op), scope=f"scope-{op}", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02")
        reg.register(rec, today=date(2026, 12, 2))
    bud = make_evidence_record("budget_approval", "budget", {
        "owner_approved": True, "max_budget_authorized": 100, "currency": "USD", "spend_limit": 50,
        "real_price_confirmed_by_onlinegpu": True, "documented_estimated_cost": 40,
        "estimated_or_confirmed_total": 45, "recurring_charges_unauthorized_absent": True, "provider": "OnlineGPU", "operation": "gpu_acquisition_use",
    }, scope="budget", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02")
    reg.register(bud, today=date(2026, 12, 2))
    hw_payload = {
        "measurement_class": "MEASURED", "provider": "OnlineGPU", "gpu_model_exact": "A100",
        "vram_available": "80GB", "cuda_version": "12.1", "bf16_compatible": True,
        "pytorch_versions": "2.3+cu121", "ram_available": "200GB", "storage_mnt_vol_available": "500GB",
        "connectivity_status": "OK", "preflight_result": "PASS", "measurement_date": "2026-12-02",
        "measurement_provenance": "measured", "instance_reference": "inst-1", "operation_context": "ctx-1",
    }
    reg.register(make_evidence_record("hardware_evidence", "gpu_acquisition_use", hw_payload, scope="hw", provenance={"source": "onlinegpu", "method": "probe"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    reg.register(make_evidence_record("preflight_real", "gpu_acquisition_use", hw_payload, scope="pf", provenance={"source": "onlinegpu", "method": "probe"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    return reg


def test_blocked_without_authorization_and_before_date():
    reg = EvidenceRegistry(ROOT)
    plan = plan_training_orchestration(ROOT, today=date(2026, 11, 30), context={}, registry=reg)
    assert plan["execution_allowed"] is False
    assert plan["stages"]["date_allowed"]["status"] == "BLOCKED"
    assert plan["stages"]["authorizations_independent"]["status"] == "BLOCKED"
    reg2 = EvidenceRegistry(ROOT)
    plan2 = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02"}, registry=reg2)
    assert plan2["stages"]["authorizations_independent"]["status"] == "BLOCKED"


def test_blocked_without_budget_hardware_preflight_corpus_tokenizer_and_expected_hash():
    reg2 = EvidenceRegistry(ROOT)
    for op in ["training_execution", "gpu_acquisition_use", "source_incorporation_corpus_build", "tokenizer_build"]:
        reg2.register(make_evidence_record("owner_authorization", op, _auth(op), scope=f"scope-{op}", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    plan = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02"}, registry=reg2)
    assert plan["stages"]["budget_approved"]["status"] == "BLOCKED"
    assert plan["stages"]["hardware_preflight_real"]["status"] == "BLOCKED"
    assert plan["stages"]["corpus_authorized_validated"]["status"] == "BLOCKED"
    assert plan["stages"]["tokenizer_authorized_validated"]["status"] == "BLOCKED"
    assert plan["stages"]["canonical_config"]["status"] == "BLOCKED"  # expected hash required

    reg3 = EvidenceRegistry(ROOT)
    for op in ["training_execution", "gpu_acquisition_use", "source_incorporation_corpus_build", "tokenizer_build"]:
        reg3.register(make_evidence_record("owner_authorization", op, _auth(op), scope=f"scope-{op}", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    sim = {
        "measurement_class": "SIMULATED", "provider": "OnlineGPU", "gpu_model_exact": "A100",
        "vram_available": "80GB", "cuda_version": "12.1", "bf16_compatible": True,
        "pytorch_versions": "2.3", "ram_available": "200GB", "storage_mnt_vol_available": "500GB",
        "connectivity_status": "OK", "preflight_result": "PASS", "measurement_date": "2026-12-02",
        "measurement_provenance": "sim", "instance_reference": "inst-1", "operation_context": "ctx-1",
    }
    reg3.register(make_evidence_record("hardware_evidence", "gpu_acquisition_use", sim, scope="hw", provenance={"source": "onlinegpu", "method": "sim"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    plan3 = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02"}, registry=reg3)
    assert plan3["stages"]["hardware_preflight_real"]["status"] == "BLOCKED"


def test_never_auto_activates_and_execution_false():
    reg = _reg_base()
    plan = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02", "expected_canonical_config_sha256": CFG_HASH}, registry=reg)
    assert plan["execution_allowed"] is False
    assert plan["activates_next_stage_automatically"] is False
    assert all(s["status"] == "BLOCKED" for s in plan["ordered_stages"] if s["id"] in ["random_initialization", "training_real"])
    assert all(s.get("execution_allowed") is False for s in plan["ordered_stages"])
