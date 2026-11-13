from __future__ import annotations

import hashlib
import json
from pathlib import Path

from atomic_native.phase12_infrastructure_readiness import (
    CANONICAL_CONFIG_PATH,
    SIMULATED,
    build_readiness_report,
    canonical_memory_analysis,
    estimate_onlinegpu_costs,
    scan_for_secret_exposure,
    select_onlinegpu_hardware,
    simulated_onlinegpu_inventory,
    storage_recovery_plan,
    training_optimization_plan,
    validate_hardware_probe,
)

ROOT = Path(__file__).resolve().parents[2]
CFG = ROOT / CANONICAL_CONFIG_PATH


def cfg_sha() -> str:
    return hashlib.sha256(CFG.read_bytes()).hexdigest()


def test_canonical_config_intact_and_memory_analysis():
    before = cfg_sha()
    mem = canonical_memory_analysis(ROOT)
    assert cfg_sha() == before
    assert mem["canonical_config_modified"] is False
    assert mem["canonical_config_sha256"] == before
    a = mem["architecture"]
    assert (a["n_layers"], a["d_model"], a["n_heads"], a["n_kv_heads"], a["d_ff"]) == (12, 512, 8, 4, 1024)
    assert (a["vocab_size"], a["context_length"], a["n_routed_experts"], a["n_shared_experts"], a["n_activated_experts"]) == (8192, 512, 4, 1, 2)
    assert mem["parameter_accounting"]["total_parameters"] == 108040704
    assert mem["parameter_accounting"]["active_parameters_per_token"] == 70291968
    assert mem["theoretical"]["class"] == "THEORETICAL"
    assert mem["estimated"]["class"] == "ESTIMATED"
    assert mem["measured"]["class"] == "NOT_MEASURED" and mem["measured"]["available"] is False
    assert mem["estimated"]["vram_recommended_estimated_gib"] >= mem["estimated"]["vram_min_estimated_gib"] > 0


def test_simulated_hardware_selection_bf16_and_validation():
    inv = simulated_onlinegpu_inventory()
    assert inv["data_class"] == SIMULATED and inv["disclaimer"]
    sel = select_onlinegpu_hardware(inv, required_vram_gib=16.0, require_bf16=True)
    assert sel["data_class"] == SIMULATED
    assert sel["selected"]["gpu_type"] == "RTX A4000"
    assert sel["selected"]["bf16_supported"] is True and sel["selected"]["vram_gib"] >= 16.0
    assert sel["provisioned"] is False and sel["api_called"] is False and sel["spend_incurred"] is False
    sel_big = select_onlinegpu_hardware(inv, required_vram_gib=20.0, require_bf16=True)
    assert sel_big["selected"]["gpu_type"] == "RTX A5000"
    probe = {
        "data_class": SIMULATED, "cuda_available": True, "system_ram_gib": 64, "storage_gib_free": 200,
        "persistent_volume_mount": "/mnt/vol",
        "gpus": [{"vram_gib": 16.0, "bf16_supported": True, "pytorch_cuda_compatible": True}],
    }
    v = validate_hardware_probe(probe)
    assert v["is_simulated"] is True and v["passed"] is True and v["validated_without_provisioning"] is True
    bad = validate_hardware_probe({"data_class": SIMULATED, "cuda_available": False, "gpus": []})
    assert bad["passed"] is False


def test_cost_estimation_limits_and_no_spend():
    costs = estimate_onlinegpu_costs(hourly_price_usd=0.05, gpu_count=1)
    assert costs["price_verified"] is False and costs["spend_incurred"] is False
    assert "no payment" in costs["disclaimer"].lower() or "No payment" in costs["disclaimer"]
    assert len(costs["scenarios"]) >= 3
    for s in costs["scenarios"]:
        assert s["compute"]["estimated_cost_usd"] is not None
        assert s["total_estimated_usd"] is not None
        assert s["data_class"] == "ESTIMATED_UNVERIFIED_PRICE"
    assert costs["configurable_limits"]["enforce_before_execution"] is True
    unknown = estimate_onlinegpu_costs(hourly_price_usd=None)
    assert all(s["compute"]["estimated_cost_usd"] is None for s in unknown["scenarios"])


def test_security_storage_recovery_and_integrity_controls():
    sec = build_readiness_report(ROOT)["security"]
    assert sec["credentials"]["least_privilege"] is True
    assert sec["audit"]["operation_log_required"] is True
    assert sec["publication_safety"]["execution_allowed"] is False
    assert scan_for_secret_exposure("HF_TOKEN=abc123") == ["possible_secret_assignment:HF_TOKEN"]
    assert scan_for_secret_exposure("-----BEGIN PRIVATE KEY-----") == ["possible_private_key_material"]
    assert scan_for_secret_exposure("safe text") == []
    storage = storage_recovery_plan()
    assert storage["integrity"]["sha256_required"] is True
    assert storage["atomicity"]["checkpoint_atomic_rename"] is True
    assert storage["recovery"]["resume_from_newest_verified"] is True
    assert storage["retention_cleanup"]["no_existing_data_deleted"] is True
    opt = training_optimization_plan()
    assert opt["execution_state"] == "PREPARED_NOT_EXECUTED"
    assert opt["steps_executed"] == 0 and opt["checkpoints_generated"] == 0
    assert opt["precision_bf16"]["fp32_fallback_allowed"] is False


def test_execution_blocked_canonical_intact_and_observability():
    report = build_readiness_report(ROOT)
    assert report["execution_allowed"] is False
    assert report["canonical_config_modified"] is False
    assert report["authorizations_scopes_f8_f11_modified"] is False
    assert report["aee_modified"] is False
    for op in ["corpus_build", "tokenizer_build", "training", "weights_generation", "checkpoint_generation", "gpu_rental", "credit_spend", "huggingface_publish"]:
        assert op in report["blocked_operations"]
    obs = report["observability"]
    assert obs["evaluation"]["gsm8k_test"] == "isolated_reserved_for_final_authorized_evaluation_only"
    assert "expert_utilization" in obs["moe"] and "router_balance" in obs["moe"]
    assert report["provider"]["provisioned"] is False and report["provider"]["spend_incurred"] is False
