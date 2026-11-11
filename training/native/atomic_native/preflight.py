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
    total_memory_gib: float | None = None,
    free_memory_gib: float | None = None,
    safety_margin: float = 0.1,
) -> dict:
    """Verify an authorized manifest and estimate training resources without training."""
    if not isinstance(tokenizer_vocab_size, int) or isinstance(tokenizer_vocab_size, bool) or tokenizer_vocab_size < 256:
        raise ValueError("tokenizer_vocab_size_must_be_between_256_and_1000000")
    if (total_memory_gib is None) != (free_memory_gib is None):
        raise ValueError("total_and_free_memory_must_be_provided_together")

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
    estimate = estimate_for_config(config, batch_size=batch_size, precision=precision)

    memory = None
    if total_memory_gib is not None:
        memory = evaluate_memory_fit(
            estimate,
            total_memory_gib=total_memory_gib,
            free_memory_gib=free_memory_gib,
            safety_margin=safety_margin,
        )

    return {
        "ok": True,
        "mode": "preflight_only_no_training",
        "grad_checkpointing": bool(grad_checkpointing),
        "manifest_sha256": manifest_hash,
        "corpus_counts": dict(manifest["counts"]),
        "test_split_used": False,
        "tokenizer_vocab_size": len(tokenizer),
        "model_config": config.to_dict(),
        "model_config_sha256": config.config_hash(),
        "resource_estimate": asdict(estimate),
        "memory_check": memory,
        "training_started": False,
        "weights_modified": False,
    }
