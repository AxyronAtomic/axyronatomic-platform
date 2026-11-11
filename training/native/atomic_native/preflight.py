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
from .resource_estimate import estimate_for_config, evaluate_memory_fit
from .tokenizer import ByteBPETokenizer


def preflight_manifest(
    manifest_path: str,
    *,
    tokenizer_vocab_size: int = 2048,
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
    memory_measured: bool | None = None,
    safety_margin: float = 0.1,
    reject_if_insufficient: bool = False,
) -> dict:
    """Verify an authorized manifest and estimate training resources without training."""
    if not isinstance(tokenizer_vocab_size, int) or isinstance(tokenizer_vocab_size, bool) or tokenizer_vocab_size < 256:
        raise ValueError("tokenizer_vocab_size_must_be_between_256_and_1000000")
    if (total_memory_gib is None) != (free_memory_gib is None):
        raise ValueError("total_and_free_memory_must_be_provided_together")
    if not isinstance(grad_accum_steps, int) or isinstance(grad_accum_steps, bool) or grad_accum_steps < 1:
        raise ValueError("grad_accum_steps_must_be_positive")

    manifest = load_manifest(str(Path(manifest_path)))
    manifest_hash = verify_manifest(manifest)
    assert_no_contamination(manifest)
    train_texts = [row["text"] for row in manifest["train"]]
    validation_count = len(manifest["validation"])
    if not train_texts or validation_count == 0:
        raise ValueError("manifest_requires_train_and_validation_splits")

    # Match the official training path: tokenizer is learned from train only.
    tokenizer = ByteBPETokenizer.train(train_texts, tokenizer_vocab_size)
    config = AtomicModelConfig(vocab_size=len(tokenizer), **(config_kwargs or {}))
    config.validate()
    estimate = estimate_for_config(
        config, batch_size=batch_size, precision=precision,
        grad_accum_steps=grad_accum_steps, grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend, device=device, strict_backend=strict_attention_backend,
    )

    memory = None
    memory_error = None
    is_measured = bool(memory_measured) if memory_measured is not None else False
    if total_memory_gib is not None:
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
                "class": "measured_memory_fit" if is_measured else "provided_memory_fit_estimate",
                "sufficient": False,
                "error": memory_error,
                "total_memory_gib": float(total_memory_gib),
                "free_memory_gib": float(free_memory_gib),
                "required_with_margin_gib": estimate.estimated_total_gib * (1.0 + float(safety_margin)),
                "is_measured": is_measured,
                "memory_source": "measured_runtime" if is_measured else "caller_provided_not_measured",
                "target_device": device,
                "attention_backend": estimate.backend_selection,
            }
            if reject_if_insufficient:
                raise
        if isinstance(memory, dict):
            memory["is_measured"] = is_measured
            memory["memory_source"] = "measured_runtime" if is_measured else "caller_provided_not_measured"
            memory["target_device"] = device
            if memory.get("class") == "estimated_memory_fit":
                memory["class"] = "measured_memory_fit" if is_measured else "provided_memory_fit_estimate"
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
        "corpus_counts": dict(manifest["counts"]),
        "test_split_used": False,
        "tokenizer_vocab_size": len(tokenizer),
        "model_config": config.to_dict(),
        "model_config_sha256": config.config_hash(),
        "resource_estimate": estimate.to_dict() if hasattr(estimate, "to_dict") else asdict(estimate),
        "memory_check": memory,
        "memory_input_measured": is_measured if total_memory_gib is not None else None,
        "attention_backend": estimate.backend_selection,
        "training_started": False,
        "weights_modified": False,
    }
    if memory_error:
        result["error"] = memory_error
    return result
