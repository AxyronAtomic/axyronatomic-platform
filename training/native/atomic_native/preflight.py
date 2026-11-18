"""Non-training preflight for an authorized native corpus and model configuration.

This module verifies data lineage and estimates resource needs. It never creates
checkpoints, updates weights, or starts a training run.
"""
from __future__ import annotations

from dataclasses import asdict
from pathlib import Path

from .config import AtomicModelConfig
from .corpus import load_manifest, verify_manifest
from .dataset import assert_no_contamination
from .compact_manifest import (
    is_compact_manifest,
    load_compact_manifest,
    verify_compact_manifest,
)
from .resource_estimate import estimate_for_config, evaluate_memory_fit
from .tokenizer import ByteBPETokenizer


def _measure_device_memory(device: str) -> dict:
    """Attempt real runtime measurement. Returns dict with state MEASURED, NOT_VERIFIABLE, or BLOCKED."""
    dev = str(device or "cpu")
    # CUDA/GPU measurement via PyTorch APIs
    if dev.startswith("cuda"):
        try:
            import torch
            if not torch.cuda.is_available():
                return {"state": "BLOCKED", "reason": "cuda_unavailable", "device": dev, "is_measured": False}
            idx = torch.device(dev).index
            if idx is None:
                idx = torch.cuda.current_device() if torch.cuda.device_count() else 0
            free_b, total_b = torch.cuda.mem_get_info(idx)
            allocated_b = int(torch.cuda.memory_allocated(idx))
            reserved_b = int(torch.cuda.memory_reserved(idx))
            gib = 1024 ** 3
            return {
                "state": "MEASURED",
                "class": "measured_runtime_memory",
                "is_measured": True,
                "memory_source": "pytorch_cuda_mem_get_info",
                "device": dev,
                "device_index": idx,
                "total_memory_gib": total_b / gib,
                "free_memory_gib": free_b / gib,
                "allocated_memory_gib": allocated_b / gib,
                "reserved_memory_gib": reserved_b / gib,
            }
        except Exception as e:
            return {"state": "NOT_VERIFIABLE", "reason": f"cuda_measurement_failed:{e}", "device": dev, "is_measured": False}
    # System RAM measurement via Linux /proc/meminfo when available
    if dev.startswith("cpu"):
        try:
            meminfo = {}
            with open("/proc/meminfo", "r", encoding="utf-8") as f:
                for line in f:
                    if ":" in line:
                        k, v = line.split(":", 1)
                        parts = v.strip().split()
                        if parts:
                            meminfo[k.strip()] = int(parts[0])  # kB
            if "MemTotal" in meminfo and "MemAvailable" in meminfo:
                kib_to_gib = 1024 * 1024
                total = meminfo["MemTotal"] / kib_to_gib
                free = meminfo["MemAvailable"] / kib_to_gib
                return {
                    "state": "MEASURED",
                    "class": "measured_system_memory",
                    "is_measured": True,
                    "memory_source": "proc_meminfo",
                    "device": dev,
                    "total_memory_gib": total,
                    "free_memory_gib": free,
                    "allocated_memory_gib": max(0.0, total - free),
                    "reserved_memory_gib": None,
                }
        except Exception as e:
            return {"state": "NOT_VERIFIABLE", "reason": f"system_memory_measurement_failed:{e}", "device": dev, "is_measured": False}
        return {"state": "NOT_VERIFIABLE", "reason": "system_memory_api_unavailable", "device": dev, "is_measured": False}
    return {"state": "NOT_VERIFIABLE", "reason": "unsupported_device_for_measurement", "device": dev, "is_measured": False}


def preflight_manifest(
    manifest_path: str,
    *,
    tokenizer_vocab_size: int = 32768,
    tokenizer_path: str | None = None,
    config_kwargs: dict | None = None,
    batch_size: int = 1,
    precision: str = "fp32",
    grad_checkpointing: bool = False,
    grad_accum_steps: int = 1,
    attention_backend: str = "sdpa",
    strict_attention_backend: bool = False,
    device: str = "cpu",
    total_memory_gib: float | None = None,
    free_memory_gib: float | None = None,
    measure_device_memory: bool = False,
    safety_margin: float = 0.1,
    reject_if_insufficient: bool = False,
) -> dict:
    """Verify an authorized manifest and estimate training resources without training.

    Memory inputs:
    - total/free provided via args are USER_SUPPLIED/PROVIDED and never classified as MEASURED.
    - measure_device_memory attempts real runtime API measurement (MEASURED) or reports
      NOT_VERIFIABLE/BLOCKED; it never trusts user-supplied values as measurements.
    """
    if not isinstance(tokenizer_vocab_size, int) or isinstance(tokenizer_vocab_size, bool) or tokenizer_vocab_size < 256:
        raise ValueError("tokenizer_vocab_size_must_be_between_256_and_1000000")
    if (total_memory_gib is None) != (free_memory_gib is None):
        raise ValueError("total_and_free_memory_must_be_provided_together")
    if not isinstance(grad_accum_steps, int) or isinstance(grad_accum_steps, bool) or grad_accum_steps < 1:
        raise ValueError("grad_accum_steps_must_be_positive")

    if not tokenizer_path:
        raise ValueError("existing_tokenizer_path_required_preflight_never_trains_tokenizers")

    manifest_file = str(Path(manifest_path))
    if is_compact_manifest(manifest_file):
        compact_report = verify_compact_manifest(manifest_file)
        manifest = load_compact_manifest(manifest_file)
        manifest_hash = compact_report["manifest_sha256"]
        counts = dict(compact_report["counts"])
        manifest_format = compact_report["format"]
    else:
        manifest = load_manifest(manifest_file)
        manifest_hash = verify_manifest(manifest)
        assert_no_contamination(manifest)
        counts = dict(manifest["counts"])
        manifest_format = "atomic-corpus-manifest-v1"

    if counts.get("train", 0) < 1 or counts.get("validation", 0) < 1:
        raise ValueError("manifest_requires_train_and_validation_splits")

    # Preflight must validate and reuse the already-approved tokenizer artifact.
    # It must never call ByteBPETokenizer.train() or inspect the test split.
    tokenizer = ByteBPETokenizer.load(str(Path(tokenizer_path)))
    if len(tokenizer) != tokenizer_vocab_size:
        raise ValueError("existing_tokenizer_vocab_size_mismatch")
    config = AtomicModelConfig(vocab_size=len(tokenizer), **(config_kwargs or {}))
    config.validate()
    estimate = estimate_for_config(
        config, batch_size=batch_size, precision=precision,
        grad_accum_steps=grad_accum_steps, grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend, device=device, strict_backend=strict_attention_backend,
    )

    memory = None
    memory_error = None
    memory_measurement = None
    # Priority: explicit real measurement attempt over user-supplied values
    if measure_device_memory:
        memory_measurement = _measure_device_memory(device)
        if memory_measurement.get("state") == "MEASURED":
            m_total = memory_measurement.get("total_memory_gib")
            m_free = memory_measurement.get("free_memory_gib")
            try:
                memory = evaluate_memory_fit(
                    estimate,
                    total_memory_gib=m_total,
                    free_memory_gib=m_free,
                    safety_margin=safety_margin,
                    allow_override=not reject_if_insufficient,
                )
            except ValueError as exc:
                memory_error = str(exc)
                memory = {
                    "class": "measured_memory_fit",
                    "sufficient": False,
                    "error": memory_error,
                    "required_with_margin_gib": estimate.estimated_total_gib * (1.0 + float(safety_margin)),
                }
                if reject_if_insufficient:
                    raise
            if isinstance(memory, dict):
                memory["class"] = "measured_memory_fit"
                memory["is_measured"] = True
                memory["memory_source"] = memory_measurement.get("memory_source", "runtime_api")
                memory["measurement_state"] = "MEASURED"
                memory["target_device"] = device
                memory["measurement"] = memory_measurement
                memory["user_supplied_values_ignored_for_measurement"] = (total_memory_gib is not None)
                if memory.get("sufficient") is False and memory_error is None:
                    memory_error = "estimated_insufficient_memory"
                    if reject_if_insufficient:
                        raise ValueError("estimated_insufficient_memory")
        else:
            # NOT_VERIFIABLE / BLOCKED - do not invent measurement, do not promote user values
            memory_measurement["target_device"] = device
            if total_memory_gib is not None:
                # still evaluate user-supplied values but clearly labeled
                try:
                    memory = evaluate_memory_fit(
                        estimate,
                        total_memory_gib=total_memory_gib,
                        free_memory_gib=free_memory_gib,
                        safety_margin=safety_margin,
                        allow_override=not reject_if_insufficient,
                    )
                except ValueError as exc:
                    memory_error = str(exc)
                    memory = {"sufficient": False, "error": memory_error,
                              "required_with_margin_gib": estimate.estimated_total_gib * (1.0 + float(safety_margin))}
                    if reject_if_insufficient:
                        raise
                if isinstance(memory, dict):
                    memory["class"] = "user_supplied_memory_fit_estimate"
                    memory["is_measured"] = False
                    memory["memory_source"] = "USER_SUPPLIED_CLI"
                    memory["measurement_state"] = memory_measurement.get("state")
                    memory["measurement"] = memory_measurement
                    memory["target_device"] = device
                    if memory.get("sufficient") is False and memory_error is None:
                        memory_error = "estimated_insufficient_memory"
                        if reject_if_insufficient:
                            raise ValueError("estimated_insufficient_memory")
            else:
                memory = {
                    "class": "memory_measurement_unavailable",
                    "is_measured": False,
                    "measurement_state": memory_measurement.get("state"),
                    "measurement": memory_measurement,
                    "target_device": device,
                    "sufficient": None,
                }
    elif total_memory_gib is not None:
        # User-supplied/PROVIDED values only - can NEVER be classified as MEASURED
        try:
            memory = evaluate_memory_fit(
                estimate,
                total_memory_gib=total_memory_gib,
                free_memory_gib=free_memory_gib,
                safety_margin=safety_margin,
                allow_override=not reject_if_insufficient,
            )
        except ValueError as exc:
            memory_error = str(exc)
            memory = {
                "class": "user_supplied_memory_fit_estimate",
                "sufficient": False,
                "error": memory_error,
                "total_memory_gib": float(total_memory_gib),
                "free_memory_gib": float(free_memory_gib),
                "required_with_margin_gib": estimate.estimated_total_gib * (1.0 + float(safety_margin)),
                "is_measured": False,
                "memory_source": "USER_SUPPLIED_CLI",
                "measurement_state": "PROVIDED",
                "target_device": device,
                "attention_backend": estimate.backend_selection,
            }
            if reject_if_insufficient:
                raise
        if isinstance(memory, dict):
            memory["is_measured"] = False
            memory["memory_source"] = "USER_SUPPLIED_CLI"
            memory["measurement_state"] = "PROVIDED"
            memory["target_device"] = device
            if memory.get("class") == "estimated_memory_fit":
                memory["class"] = "user_supplied_memory_fit_estimate"
            if memory.get("sufficient") is False and memory_error is None:
                memory_error = "estimated_insufficient_memory"
                if reject_if_insufficient:
                    raise ValueError("estimated_insufficient_memory")

    effective_training_config = {
        "precision": precision,
        "batch_size": int(batch_size),
        "sequence_length": int(config.context_length),
        "grad_accum_steps": int(grad_accum_steps),
        "grad_checkpointing": bool(grad_checkpointing),
        "attention_backend_requested": estimate.attention_backend_requested,
        "attention_backend_selected": estimate.attention_backend_selected,
        "attention_backend_effective": estimate.attention_backend_effective,
        "attention_backend_effective_verified": estimate.attention_backend_effective_verified,
        "target_device": device,
        "safety_margin": float(safety_margin),
    }
    result = {
        "ok": memory_error is None,
        "mode": "preflight_only_no_training",
        "target_device": device,
        "estimate_scope": "gpu_estimate" if str(device).startswith("cuda") else ("cpu_estimate" if str(device).startswith("cpu") else "device_estimate"),
        "effective_training_config": effective_training_config,
        "grad_checkpointing": bool(grad_checkpointing),
        "manifest_sha256": manifest_hash,
        "manifest_format": manifest_format,
        "corpus_counts": counts,
        "tokenizer_path": str(Path(tokenizer_path)),
        "tokenizer_sha256": tokenizer.hash(),
        "tokenizer_loaded_existing": True,
        "test_split_used": False,
        "tokenizer_vocab_size": len(tokenizer),
        "model_config": config.to_dict(),
        "model_config_sha256": config.config_hash(),
        "resource_estimate": estimate.to_dict() if hasattr(estimate, "to_dict") else asdict(estimate),
        "memory_check": memory,
        "memory_input_state": (memory.get("measurement_state") if isinstance(memory, dict) else None),
        "memory_is_measured": bool(isinstance(memory, dict) and memory.get("is_measured") is True),
        "attention_backend": estimate.backend_selection,
        "training_started": False,
        "weights_modified": False,
    }
    if memory_error:
        result["error"] = memory_error
    return result
