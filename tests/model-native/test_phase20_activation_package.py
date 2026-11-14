"""Phase 20: activation-evidence package tests (NO EXECUTION).

The package must expose exactly what is missing and must never create/infer
owner approvals, prices, hardware measurements or build results.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

from atomic_native.phase13_launch_protocol import (
    GSM8K_TEST_RECORDS,
    GSM8K_TEST_SHA256,
    HF_DESTINATION,
    MIN_TRAINING_DATE,
)
from atomic_native.phase14_evidence_registry import EvidenceRegistry, make_evidence_record
from atomic_native.phase17_integration import EXPECTED_CANONICAL_CONFIG_SHA256
from atomic_native.phase18_execution_contract import (
    EXPECTED_MODEL_IDENTITY,
    EXPECTED_MODEL_ORGANIZATION,
    EXPECTED_MODEL_VERSION,
)
from atomic_native.phase20_activation_package import (
    PHASE20_FORMAT,
    build_activation_evidence_package,
    write_activation_package,
)

ROOT = Path(__file__).resolve().parents[2]
TODAY = date(2026, 12, 2)


def _register(reg: EvidenceRegistry, evidence_type: str, operation: str, payload: dict, scope: str) -> str:
    rec = make_evidence_record(
        evidence_type,
        operation,
        payload,
        scope=scope,
        provenance={"source": "owner", "method": "recorded_decision"},
        issued_at="2026-12-02",
    )
    reg.register(rec, today=TODAY)
    return rec["evidence_id"]


def _hardware_payload(measurement_class: str) -> dict:
    return {
        "measurement_class": measurement_class,
        "provider": "OnlineGPU",
        "gpu_model_exact": "NVIDIA H100 80GB HBM3",
        "vram_available": 80,
        "cuda_version": "12.4",
        "bf16_compatible": True,
        "pytorch_versions": ["2.6"],
        "ram_available": 256,
        "storage_mnt_vol_available": True,
        "preflight_result": "PASS",
        "connectivity_status": "OK",
        "measurement_date": "2026-12-02",
        "measurement_provenance": "provider_measurement_record",
        "instance_reference": "onlinegpu-instance-20",
    }


def _budget_payload(*, include_price_reference: bool) -> dict:
    payload = {
        "owner_approved": True,
        "max_budget_authorized": 100.0,
        "currency": "USD",
        "spend_limit": 90.0,
        "real_price_confirmed_by_onlinegpu": True,
        "documented_estimated_cost": 50.0,
        "estimated_or_confirmed_total": 50.0,
        "recurring_charges_unauthorized_absent": True,
    }
    if include_price_reference:
        payload["provider_price_reference"] = "onlinegpu-price-2026-12-02"
        payload["provider_price_observed_at"] = "2026-12-02"
    return payload


def test_package_lists_six_independent_authorizations_and_nine_operational_evidences():
    pkg = build_activation_evidence_package(ROOT, today=TODAY)

    assert pkg["format"] == PHASE20_FORMAT
    assert len(pkg["independent_authorizations_pending"]) == 6
    assert len(pkg["operational_evidence_pending"]) == 9
    assert {i["operation"] for i in pkg["independent_authorizations_pending"]} == {
        "gpu_acquisition_use",
        "source_incorporation_corpus_build",
        "tokenizer_build",
        "training_execution",
        "final_evaluation",
        "huggingface_publication",
    }
    assert [i["id"] for i in pkg["operational_evidence_pending"]] == [
        "op_budget_approved",
        "op_real_onlinegpu_price",
        "op_hardware_onlinegpu_identity",
        "op_real_preflight",
        "op_persistent_volume_mount",
        "op_persistent_storage_integrity",
        "op_corpus_build_verified",
        "op_tokenizer_build_verified",
        "op_final_launch_approval",
    ]

    all_items = pkg["independent_authorizations_pending"] + pkg["operational_evidence_pending"]
    assert all(item["current_status"]["status"] == "MISSING" for item in all_items)
    assert all(item["validation_methods"] for item in all_items)
    assert all(item["blocked_while_missing"] for item in all_items)
    assert all(item["responsible"] for item in all_items)
    assert pkg["current_state"]["evidence_items_present_valid"] == 0
    assert pkg["current_state"]["evidence_items_missing"] == 15
    assert pkg["current_state"]["evidence_items_present_invalid"] == 0
    assert pkg["execution_allowed"] is False
    assert pkg["training_completed_percent"] == 0
    assert pkg["no_invented_evidence"] is True
    assert pkg["no_authorizations_generated"] is True
    assert pkg["no_prices_or_measurements_generated"] is True
    assert pkg["no_previous_authorizations_extended_or_reused"] is True


def test_package_preserves_identity_sources_and_non_double_counted_score():
    pkg = build_activation_evidence_package(ROOT, today=TODAY)
    sot = pkg["source_of_truth"]
    assert sot["model_identity"] == EXPECTED_MODEL_IDENTITY
    assert sot["model_version"] == EXPECTED_MODEL_VERSION
    assert sot["model_organization"] == EXPECTED_MODEL_ORGANIZATION
    assert sot["random_initialization_method"] == "random_from_scratch"
    assert sot["canonical_config_sha256"] == EXPECTED_CANONICAL_CONFIG_SHA256
    assert sot["gsm8k_test_sha256"] == GSM8K_TEST_SHA256
    assert sot["gsm8k_test_records"] == GSM8K_TEST_RECORDS == 1319
    assert sot["min_training_date"] == MIN_TRAINING_DATE.isoformat() == "2026-12-01"
    assert sot["provider_allowed"] == "OnlineGPU"
    assert sot["publication_destination_if_authorized"] == HF_DESTINATION

    dims = pkg["current_state"]["readiness_dimensions"]
    assert pkg["current_state"]["technical_preparation_estimate_percent"] == 51.0
    assert sum(d["max"] for d in dims.values()) == 100
    assert sum(d["score"] for d in dims.values()) == 51.0
    assert dims["software_control_plane"]["score"] == 36
    assert dims["data_preparation"]["score"] == 15
    assert dims["operational_availability"]["score"] == 0
    assert dims["launch_authorization"]["score"] == 0


def test_simulated_hardware_is_present_but_never_valid():
    reg = EvidenceRegistry(ROOT)
    _register(reg, "hardware_evidence", "gpu_acquisition_use", _hardware_payload("SIMULATED"), "scope-gpu")
    pkg = build_activation_evidence_package(ROOT, registry=reg, today=TODAY)
    hw = next(i for i in pkg["operational_evidence_pending"] if i["id"] == "op_hardware_onlinegpu_identity")
    assert hw["current_status"]["status"] == "PRESENT_INVALID"
    assert hw["current_status"]["evidence_ids"] == []
    assert pkg["execution_allowed"] is False


def test_budget_without_verifiable_price_cannot_satisfy_price_item():
    reg = EvidenceRegistry(ROOT)
    _register(reg, "budget_approval", "training_execution", _budget_payload(include_price_reference=False), "scope-training_execution")
    pkg = build_activation_evidence_package(ROOT, registry=reg, today=TODAY)
    budget = next(i for i in pkg["operational_evidence_pending"] if i["id"] == "op_budget_approved")
    price = next(i for i in pkg["operational_evidence_pending"] if i["id"] == "op_real_onlinegpu_price")
    assert budget["current_status"]["status"] == "PRESENT_VALID"
    assert price["current_status"]["status"] == "PRESENT_INVALID"
    assert pkg["execution_allowed"] is False


def test_written_package_is_json_serializable_and_fail_closed(tmp_path):
    paths = write_activation_package(ROOT, tmp_path, today=TODAY)
    obj = json.loads(Path(paths["json"]).read_text(encoding="utf-8"))
    assert obj["execution_allowed"] is False
    assert obj["training_completed_percent"] == 0
    assert len(obj["independent_authorizations_pending"]) == 6
    assert len(obj["operational_evidence_pending"]) == 9
    md = Path(paths["markdown"]).read_text(encoding="utf-8")
    assert "execution_allowed=false" in md
    assert "Entrenamiento real: 0%" in md
