"""Phase 12: infrastructure/capacity readiness for first real training (PREPARATION ONLY).

Builds OnlineGPU hardware selection/validation plans, canonical memory analysis,
training/storage/recovery/security/cost/observability preparation artifacts.
MUST NOT rent GPU, spend credits, acquire/incorporate/build corpus/tokenizer,
train, evaluate final test, generate weights/checkpoints, or publish.

All hardware probe results produced here are SIMULATED inputs unless explicitly
marked measured by a real runtime on approved hardware.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
from dataclasses import asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import AtomicModelConfig, sha256_text, stable_json
from .execution_gate import MIN_TRAINING_DATE
from .providers import ONLINEGPU_PROVIDER, estimate_cost, hardware_requirement, provider_catalog
from .resource_estimate import estimate_for_config, evaluate_memory_fit
from .scaling import get_preset

PHASE12_FORMAT = "axyron-phase12-infrastructure-readiness-v1"
CANONICAL_CONFIG_PATH = "configs/training_axyron_first_real_training_v1.json"
SIMULATED = "SIMULATED_NOT_MEASURED"
THEORETICAL = "THEORETICAL"
ESTIMATED = "ESTIMATED"
NOT_MEASURED = "NOT_MEASURED"

FORBIDDEN_SECRET_KEYS = (
    "SPOT_API_KEY", "HF_TOKEN", "HUGGINGFACE_TOKEN", "OPENAI_API_KEY",
    "AWS_SECRET_ACCESS_KEY", "SSH_PRIVATE_KEY", "PASSWORD", "TOKEN", "SECRET",
)


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_canonical_config(root: str | Path = ".") -> tuple[dict, AtomicModelConfig, str]:
    root = Path(root)
    path = root / CANONICAL_CONFIG_PATH
    payload = json.loads(path.read_text(encoding="utf-8"))
    arch = (payload.get("architecture") or {}).get("config") or {}
    config = AtomicModelConfig.from_dict(arch)
    return payload, config, hashlib.sha256(path.read_bytes()).hexdigest()


def simulated_onlinegpu_inventory() -> dict:
    """Return SIMULATED OnlineGPU discovery data for planning/validation tests only."""
    return {
        "data_class": SIMULATED,
        "provider": ONLINEGPU_PROVIDER,
        "query_time_utc": _now(),
        "disclaimer": "Simulated inventory for unit/planning validation; not live provider data, not a quote, no API call, no spend.",
        "gpus": [
            {
                "gpu_type": "RTX A4000",
                "vram_gib": 16.0,
                "cuda_capability": [8, 6],
                "bf16_supported": True,
                "pytorch_cuda_compatible": True,
                "available": True,
                "region": "simulated-eu",
                "hourly_price_usd": 0.05,
                "price_source": "provider_published_review_estimate_not_verified_quote",
                "tier": "ondemand",
            },
            {
                "gpu_type": "RTX A5000",
                "vram_gib": 24.0,
                "cuda_capability": [8, 6],
                "bf16_supported": True,
                "pytorch_cuda_compatible": True,
                "available": True,
                "region": "simulated-eu",
                "hourly_price_usd": 0.09,
                "price_source": "simulated_planning_estimate",
                "tier": "ondemand",
            },
        ],
    }


def select_onlinegpu_hardware(inventory: dict, required_vram_gib: float, *, require_bf16: bool = True) -> dict:
    """Select smallest sufficient simulated GPU; no provisioning."""
    gpus = list(inventory.get("gpus") or [])
    eligible = []
    rejected = []
    for gpu in gpus:
        reasons = []
        if float(gpu.get("vram_gib", 0)) < float(required_vram_gib):
            reasons.append("insufficient_vram")
        if require_bf16 and not gpu.get("bf16_supported"):
            reasons.append("bf16_not_supported")
        if not gpu.get("pytorch_cuda_compatible"):
            reasons.append("pytorch_cuda_incompatible")
        if gpu.get("available") is False:
            reasons.append("unavailable")
        if reasons:
            rejected.append({"gpu": gpu, "reasons": reasons})
        else:
            eligible.append(gpu)
    eligible.sort(key=lambda g: (float(g.get("hourly_price_usd") or 1e12), float(g["vram_gib"])))
    selected = eligible[0] if eligible else None
    return {
        "data_class": inventory.get("data_class", SIMULATED),
        "provider": inventory.get("provider", ONLINEGPU_PROVIDER),
        "required_vram_gib_estimated": float(required_vram_gib),
        "require_bf16": bool(require_bf16),
        "selected": selected,
        "eligible": eligible,
        "rejected": rejected,
        "provisioned": False,
        "api_called": False,
        "spend_incurred": False,
    }


def validate_hardware_probe(probe: dict) -> dict:
    """Validate a hardware probe payload (real or simulated) without side effects."""
    data_class = probe.get("data_class", "UNSPECIFIED")
    checks = []
    def add(name, ok, detail):
        checks.append({"check": name, "ok": bool(ok), "detail": detail})
    add("cuda_available", probe.get("cuda_available") is True, probe.get("cuda_available"))
    gpus = probe.get("gpus") or []
    add("gpu_detected", len(gpus) >= 1, len(gpus))
    vram = max((float(g.get("vram_gib", 0)) for g in gpus), default=0.0)
    add("vram_detected", vram > 0, vram)
    add("bf16_supported", any(g.get("bf16_supported") for g in gpus), [g.get("bf16_supported") for g in gpus])
    add("pytorch_cuda_compat", any(g.get("pytorch_cuda_compatible") for g in gpus), [g.get("pytorch_cuda_compatible") for g in gpus])
    add("system_ram_measured", probe.get("system_ram_gib") is not None, probe.get("system_ram_gib"))
    add("storage_measured", probe.get("storage_gib_free") is not None, probe.get("storage_gib_free"))
    add("persistent_volume", probe.get("persistent_volume_mount") == "/mnt/vol", probe.get("persistent_volume_mount"))
    return {
        "data_class": data_class,
        "is_simulated": data_class == SIMULATED,
        "checks": checks,
        "passed": all(c["ok"] for c in checks),
        "validated_without_provisioning": True,
    }


def canonical_memory_analysis(root: str | Path = ".") -> dict:
    payload, config, cfg_hash = load_canonical_config(root)
    arch = config.to_dict()
    est = estimate_for_config(
        config, batch_size=1, grad_accum_steps=4, grad_checkpointing=True,
        precision="bf16", attention_backend="sdpa", device="cuda",
    )
    # Additional theoretical breakdowns
    p = est.parameters
    bytes_bf16 = 2
    param_mem = p * bytes_bf16
    grad_mem = p * bytes_bf16
    # AdamW states usually fp32 master+exp_avg+exp_avg_sq in many trainers; estimate_for_config uses fp32 states (8B/param)
    opt_states = p * 8
    activation_est = est.activation_bytes_estimated
    attention_scores = est.attention_score_bytes_theoretical
    cuda_overhead = est.cuda_runtime_overhead_bytes_estimated
    temp_mem = est.attention_temp_workspace_bytes_estimated + est.backend_workspace_bytes_estimated + est.reserved_memory_overhead_bytes_estimated
    total_est = param_mem + grad_mem + opt_states + activation_est + temp_mem + cuda_overhead
    min_vram = total_est / (1024 ** 3) * 1.10
    rec_vram = total_est / (1024 ** 3) * 1.30
    fit_16 = None
    try:
        fit_16 = evaluate_memory_fit(est, total_memory_gib=16.0, free_memory_gib=15.0, safety_margin=0.1, allow_override=True)
    except Exception:
        fit_16 = {"error": "evaluation_failed"}
    return {
        "canonical_config_path": CANONICAL_CONFIG_PATH,
        "canonical_config_sha256": cfg_hash,
        "official_name": payload.get("official_name"),
        "preset": (payload.get("architecture") or {}).get("preset_reference"),
        "architecture": {
            "n_layers": arch["n_layers"], "d_model": arch["d_model"], "n_heads": arch["n_heads"],
            "n_kv_heads": arch.get("n_kv_heads") or arch["n_heads"], "d_ff": arch["d_ff"],
            "vocab_size": arch["vocab_size"], "context_length": arch["context_length"],
            "max_context_length": arch.get("max_context_length"),
            "n_routed_experts": arch.get("n_routed_experts", 0), "n_shared_experts": arch.get("n_shared_experts", 0),
            "n_activated_experts": arch.get("n_activated_experts", 0), "top_k": arch.get("n_activated_experts", 0),
            "precision": "bf16", "init": "random", "mlp_type": arch.get("mlp_type"),
            "norm_type": arch.get("norm_type"), "position_encoding": arch.get("position_encoding"),
        },
        "parameter_accounting": config.parameter_accounting(),
        "theoretical": {
            "class": THEORETICAL,
            "parameters_bf16_gib": param_mem / (1024 ** 3),
            "gradients_bf16_gib": grad_mem / (1024 ** 3),
            "optimizer_states_adamw_fp32_gib": opt_states / (1024 ** 3),
            "attention_score_materialized_theoretical_gib": attention_scores / (1024 ** 3),
            "note": "Derived from exact parameter count and tensor/state dtypes; not peak runtime memory.",
        },
        "estimated": {
            "class": ESTIMATED,
            "activations_gib": activation_est / (1024 ** 3),
            "attention_temp_workspace_gib": (est.attention_temp_workspace_bytes_estimated + est.backend_workspace_bytes_estimated) / (1024 ** 3),
            "cuda_runtime_overhead_gib": cuda_overhead / (1024 ** 3),
            "reserved_temp_gib": est.reserved_memory_overhead_bytes_estimated / (1024 ** 3),
            "estimated_total_gib": total_est / (1024 ** 3),
            "estimated_total_gib_resource_module": est.estimated_total_gib,
            "vram_min_estimated_gib": min_vram,
            "vram_recommended_estimated_gib": rec_vram,
            "fit_vs_16gib_example_simulated": fit_16,
            "assumptions": ["batch=1", "grad_accum=4", "grad_checkpointing=true", "bf16 compute", "AdamW fp32 states", "sdpa backend not runtime-verified", "seq_len=512"],
            "note": "ESTIMATES/proxies only; not measured peak memory.",
        },
        "measured": {
            "class": NOT_MEASURED,
            "available": False,
            "required_before_execution": ["runtime_peak_allocated_reserved", "actual_gpu_vram_free", "bf16_cuda_runtime", "throughput_and_stability"],
        },
        "canonical_config_modified": False,
        "config_modified": False,
    }


def training_optimization_plan() -> dict:
    return {
        "execution_state": "PREPARED_NOT_EXECUTED",
        "precision_bf16": {"enabled_in_config": True, "requires_runtime_bf16_check": True, "fp32_fallback_allowed": False},
        "gradient_checkpointing": {"prepared": True, "expected_effect": "lower_activation_memory_higher_compute"},
        "gradient_accumulation": {"prepared": True, "canonical_grad_accum_steps": 4, "effective_batch_planning": "microbatch*accum*world"},
        "sdpa": {"requested_default": "sdpa", "runtime_kernel_dispatch_verified": False, "fallbacks": ["math", "conventional"]},
        "optimizer": {"prepared": "AdamW", "compatibility_checks": ["param_groups", "state_resume", "fused_optional_not_assumed"]},
        "batch_management": {"prepared": True, "streaming": True, "deterministic_splits": True},
        "interruption_recovery": {"prepared": True, "atomic_checkpoint_save_required": True, "resume_from_verified_checkpoint": True},
        "future_checkpointing": {"atomic_write": True, "manifest_and_hash_sidecar": True, "pointer_swap": True, "test_generation_forbidden_now": True},
        "logging_metrics": {"train_loss": True, "grad_norm": True, "nan_inf": True, "tokens_per_sec": True, "gpu_vram_util": True, "moe_router_balance": True},
        "nan_inf_control": {"fail_closed_on_non_finite": True, "grad_norm_limits_prepared": True},
        "moe_supervision": {"expert_utilization": True, "router_balance_aux_z_loss_configured": True},
        "steps_executed": 0,
        "checkpoints_generated": 0,
    }


def storage_recovery_plan() -> dict:
    return {
        "persistent_root": "/mnt/vol",
        "layout": {
            "corpus_and_manifests": "/mnt/vol/data/domain/approved|manifests",
            "tokenizer": "/mnt/vol/artifacts/tokenizer",
            "checkpoints_future": "/mnt/vol/runs/<run_id>/checkpoints",
            "logs": "/mnt/vol/runs/<run_id>/logs",
            "metrics": "/mnt/vol/runs/<run_id>/metrics",
            "eval_artifacts": "/mnt/vol/runs/<run_id>/eval",
        },
        "integrity": {"sha256_required": True, "verify_after_write_and_transfer": True, "manifest_sidecars": True},
        "atomicity": {"checkpoint_atomic_rename": True, "fsync_recommended": True, "no_partial_authoritative_pointer": True},
        "retention_cleanup": {"keep_last_n_verified": "configurable", "never_delete_unverified_newest": True, "no_existing_data_deleted": True},
        "recovery": {"resume_from_newest_verified": True, "validate_lineage_hashes_config": True, "spot_reclaim_notice_seconds": 120},
        "migration_future": {"portable_paths_and_hashes": True, "off_vps_migration_prepared": True},
    }


def security_controls_plan() -> dict:
    return {
        "credentials": {"storage": "env_or_secret_store_outside_repo", "forbidden_in_repo_logs_images": list(FORBIDDEN_SECRET_KEYS), "least_privilege": True},
        "secrets_scanning": {"redact_in_logs": True, "no_print_tokens_passwords": True},
        "transport": {"ssh_keys_only": True, "encrypted_transfer_preferred": True, "tls_for_api_if_used_future": True},
        "integrity": {"sha256_verification": True, "signed_or_trusted_source_preferred": True},
        "audit": {"operation_log_required": True, "who_when_what_hash": True},
        "publication_safety": {"execution_allowed": False, "private_weights_default": True, "no_accidental_publish_guards": True},
        "separation": {"prepare_execute_publish_isolated": True},
    }


def scan_for_secret_exposure(text: str) -> list[str]:
    findings = []
    import re
    upper = (text or "").upper()
    for key in FORBIDDEN_SECRET_KEYS:
        # match env-like assignment with boundary to avoid substring double-count (e.g. HF_TOKEN vs TOKEN)
        if re.search(rf"(?<![A-Z0-9_]){re.escape(key)}\s*=", upper):
            findings.append(f"possible_secret_assignment:{key}")
    if "-----BEGIN" in text and "PRIVATE KEY" in text:
        findings.append("possible_private_key_material")
    # de-duplicate while preserving order
    seen = set()
    out = []
    for f in findings:
        if f not in seen:
            seen.add(f)
            out.append(f)
    return out


def estimate_onlinegpu_costs(*, hourly_price_usd: float | None = 0.05, gpu_count: int = 1) -> dict:
    scenarios = []
    defs = [
        ("minimal_prep_validation", 1.0, "short setup/validation window, no training"),
        ("short_controlled_run", 4.0, "limited controlled run window (future, authorized only)"),
        ("extended_run", 12.0, "longer run with contingency"),
    ]
    for name, hours, note in defs:
        compute = estimate_cost(hourly_price_usd, gpu_count, hours)
        prep = 0.5
        eval_h = 0.5
        recovery = 0.5
        storage_est = 2.0 if hourly_price_usd is not None else None
        contingency = (compute.get("estimated_cost_usd") or 0) * 0.2 if compute.get("estimated_cost_usd") is not None else None
        total = None
        if compute.get("estimated_cost_usd") is not None:
            total = round(compute["estimated_cost_usd"] + (storage_est or 0) + (contingency or 0), 4)
        scenarios.append({
            "scenario": name, "gpu_hours_compute": hours, "hours_prep": prep, "hours_eval": eval_h,
            "hours_recovery": recovery, "compute": compute, "storage_estimated_usd": storage_est,
            "contingency_estimated_usd": round(contingency, 4) if contingency is not None else None,
            "total_estimated_usd": total, "note": note,
            "data_class": "ESTIMATED_UNVERIFIED_PRICE" if hourly_price_usd is not None else NOT_MEASURED,
        })
    return {
        "provider": ONLINEGPU_PROVIDER,
        "hourly_price_usd_input": hourly_price_usd,
        "price_verified": False,
        "disclaimer": "No verified quote; do not assume prices. No payment/deposit/reservation/spend performed.",
        "configurable_limits": {"max_budget_usd": None, "max_gpu_hours": None, "max_wall_clock_seconds": None, "enforce_before_execution": True},
        "scenarios": scenarios,
        "spend_incurred": False,
    }


def observability_plan() -> dict:
    return {
        "training": ["train_loss", "validation_loss", "perplexity_when_applicable", "tokens_per_second", "time_per_stage", "step_time"],
        "hardware": ["gpu_utilization", "vram_allocated_reserved_peak", "temperature", "power_if_available", "throughput"],
        "stability": ["gradient_norms", "nan_inf_counts", "loss_spikes", "checkpoint_verify_status"],
        "moe": ["expert_utilization", "router_balance", "aux_loss", "z_loss", "dropped_or_overflow_tokens_if_applicable"],
        "evaluation": {"gsm8k_test": "isolated_reserved_for_final_authorized_evaluation_only", "train_val_metrics_during_future_runs": "authorized_only"},
    }


def build_readiness_report(root: str | Path = ".") -> dict:
    mem = canonical_memory_analysis(root)
    required_vram = mem["estimated"]["vram_min_estimated_gib"]
    inventory = simulated_onlinegpu_inventory()
    selection = select_onlinegpu_hardware(inventory, required_vram_gib=required_vram)
    probe = {
        "data_class": SIMULATED, "cuda_available": True, "system_ram_gib": 64, "storage_gib_free": 200,
        "persistent_volume_mount": "/mnt/vol",
        "gpus": [{"vram_gib": 16.0, "bf16_supported": True, "pytorch_cuda_compatible": True, "cuda_capability": [8, 6]}],
    }
    _, _, cfg_hash = load_canonical_config(root)
    return {
        "format": PHASE12_FORMAT,
        "generated_at": _now(),
        "mode": "PREPARATION_ONLY_NO_EXECUTION",
        "execution_allowed": False,
        "canonical_config_sha256": cfg_hash,
        "canonical_config_modified": False,
        "provider": {
            "exclusive": ONLINEGPU_PROVIDER, "catalog": provider_catalog(),
            "simulated_inventory": inventory, "selection_simulated": selection,
            "probe_validation_simulated": validate_hardware_probe(probe),
            "provisioned": False, "api_called": False, "spend_incurred": False,
        },
        "memory_analysis": mem,
        "training_optimization": training_optimization_plan(),
        "storage_recovery": storage_recovery_plan(),
        "security": security_controls_plan(),
        "costs": estimate_onlinegpu_costs(),
        "observability": observability_plan(),
        "blocked_operations": [
            "source_acquisition", "data_incorporation", "corpus_build", "tokenizer_build",
            "training", "final_test_evaluation", "weights_generation", "checkpoint_generation",
            "gpu_rental", "credit_spend", "huggingface_publish",
        ],
        "authorizations_scopes_f8_f11_modified": False,
        "aee_modified": False,
        "notes": [
            f"Training not before {MIN_TRAINING_DATE.isoformat()} and requires separate explicit owner execution authorization.",
            "GSM8K test remains isolated and reserved for final authorized evaluation only.",
            "All hardware/capacity/cost figures are theoretical/estimated/simulated unless measured on approved hardware.",
        ],
    }


def main(argv=None):
    import argparse
    p = argparse.ArgumentParser(prog="atomic-native-phase12-readiness")
    p.add_argument("--root", default=".")
    p.add_argument("--out", default=None)
    args = p.parse_args(argv)
    report = build_readiness_report(args.root)
    if args.out:
        Path(args.out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.out).write_text(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
