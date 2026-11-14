from __future__ import annotations

import hashlib
from datetime import date
from pathlib import Path

from atomic_native.phase13_launch_protocol import _sha256_file
from atomic_native.phase14_evidence_registry import EvidenceRegistry, make_evidence_record
from atomic_native.phase15_training_orchestrator import plan_training_orchestration

ROOT = Path(__file__).resolve().parents[2]
CFG = ROOT / "configs/training_axyron_first_real_training_v1.json"
CFG_HASH = hashlib.sha256(CFG.read_bytes()).hexdigest()


def _auth(op, revoked=False):
    return {
        "owner_decision_explicit": True, "authorization_id": f"AUTH-{op}", "authorized_operation": op,
        "scope_exact": f"scope-{op}", "issued_at": "2026-12-02", "revocation_or_validity": "valid" if not revoked else "revoked",
        "revoked": revoked, "revocable": True,
    }


def test_revoked_auth_hash_mismatch_and_incompatible_operational_evidence_block(tmp_path):
    reg = EvidenceRegistry(ROOT)
    rec = make_evidence_record("owner_authorization", "training_execution", _auth("training_execution"), scope="scope-training", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02")
    reg.register(rec, today=date(2026, 12, 2))
    reg.revoke(rec["evidence_id"], "revoked", "2026-12-02T00:00:00Z")
    plan = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02", "expected_canonical_config_sha256": CFG_HASH}, registry=reg)
    assert plan["stages"]["authorizations_independent"]["status"] == "BLOCKED"
    assert plan["execution_allowed"] is False

    # hash-mismatched evidence blocked on load
    good = make_evidence_record("budget_approval", "budget", {"owner_approved": True}, scope="budget-scope", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02")
    reg2 = EvidenceRegistry(ROOT)
    reg2.register(good)
    data = reg2.to_dict()
    data["records"][0]["content_hash"] = "0" * 64
    reg3 = EvidenceRegistry.from_dict(data, root=ROOT)
    assert len(reg3.get_valid("budget_approval")) == 0

    # incompatible hardware/preflight context
    reg4 = EvidenceRegistry(ROOT)
    for op in ["training_execution", "gpu_acquisition_use", "source_incorporation_corpus_build", "tokenizer_build"]:
        reg4.register(make_evidence_record("owner_authorization", op, _auth(op), scope=f"scope-{op}", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    reg4.register(make_evidence_record("budget_approval", "budget", {
        "owner_approved": True, "max_budget_authorized": 100, "currency": "USD", "spend_limit": 50,
        "real_price_confirmed_by_onlinegpu": True, "documented_estimated_cost": 40,
        "estimated_or_confirmed_total": 45, "recurring_charges_unauthorized_absent": True, "provider": "OnlineGPU", "operation": "gpu_acquisition_use",
    }, scope="budget-scope", provenance={"source": "owner", "method": "doc"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    hw = {
        "measurement_class": "MEASURED", "provider": "OnlineGPU", "gpu_model_exact": "A100",
        "vram_available": "80GB", "cuda_version": "12.1", "bf16_compatible": True,
        "pytorch_versions": "2.3", "ram_available": "200GB", "storage_mnt_vol_available": "500GB",
        "space_needed_corpus_tokenizer_checkpoints_recovery": "200GB",
        "connectivity_status": "OK", "preflight_result": "PASS", "measurement_date": "2026-12-02",
        "measurement_provenance": "measured", "instance_reference": "i1", "operation_context": "c1",
    }
    pf = dict(hw, instance_reference="i2", operation_context="c2")
    reg4.register(make_evidence_record("hardware_evidence", "gpu_acquisition_use", hw, scope="hw-scope", provenance={"source": "onlinegpu", "method": "probe"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    reg4.register(make_evidence_record("preflight_real", "gpu_acquisition_use", pf, scope="pf-scope", provenance={"source": "onlinegpu", "method": "probe"}, issued_at="2026-12-02"), today=date(2026, 12, 2))
    plan4 = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02", "expected_canonical_config_sha256": CFG_HASH}, registry=reg4)
    assert plan4["stages"]["hardware_preflight_real"]["status"] == "BLOCKED"
    assert "hardware_preflight_context_mismatch" in plan4["stages"]["hardware_preflight_real"]["blockers"]


def test_canonical_config_modified_expected_hash_blocks():
    reg = EvidenceRegistry(ROOT)
    plan = plan_training_orchestration(ROOT, today=date(2026, 12, 2), context={"target_launch_date": "2026-12-02", "expected_canonical_config_sha256": "0" * 64}, registry=reg)
    assert plan["stages"]["canonical_config"]["status"] == "BLOCKED"
    assert "canonical_config_hash_mismatch_vs_expected" in plan["stages"]["canonical_config"]["blockers"]
