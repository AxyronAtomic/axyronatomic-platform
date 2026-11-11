"""Conservative native architecture growth for AXYRON ATOMIC — Autonomous Evolution Engine.

This first growth path supports context extension and depth expansion while
preserving every existing tensor. Newly added Transformer blocks are initialized
as zero-residual blocks, so they initially preserve the previous model function.
The optimizer must be recreated after growth because the Parameter objects change.
"""
from __future__ import annotations

from dataclasses import asdict, replace
import hashlib
import json

import torch
from torch import nn

from .torch_model import AtomicTorchDecoder
from .config import AtomicModelConfig


def _config_digest(config) -> str:
    payload = json.dumps(asdict(config), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def grow_native_model(
    model: AtomicTorchDecoder,
    *,
    new_context_length: int | None = None,
    new_n_layers: int | None = None,
    seed: int | None = None,
) -> tuple[AtomicTorchDecoder, dict]:
    """Return a larger native model and an auditable growth manifest.

    Supported: context length increase and/or additional layers. Width, heads,
    feed-forward width, vocabulary, tokenizer and existing layer weights remain
    unchanged. Existing-context logits are preserved within floating-point
    tolerance because added blocks start with zero residual output projections.

    This function does not migrate optimizer/scheduler state. Recreate the
    optimizer and scheduler, then continue training with an explicit new stage.
    """
    if not isinstance(model, AtomicTorchDecoder):
        raise TypeError("model_must_be_AtomicTorchDecoder")
    old = model.config
    old.validate()

    context = old.context_length if new_context_length is None else new_context_length
    layers = old.n_layers if new_n_layers is None else new_n_layers
    if not isinstance(context, int) or isinstance(context, bool) or context < old.context_length:
        raise ValueError("new_context_length_must_be_integer_and_must_not_shrink")
    if not isinstance(layers, int) or isinstance(layers, bool) or layers < old.n_layers:
        raise ValueError("new_n_layers_must_be_integer_and_must_not_shrink")
    if context == old.context_length and layers == old.n_layers:
        raise ValueError("growth_must_increase_context_or_layer_count")

    growth_seed = old.seed if seed is None else seed
    if not isinstance(growth_seed, int) or isinstance(growth_seed, bool) or not 0 <= growth_seed <= 2**32 - 1:
        raise ValueError("invalid_growth_seed")

    new_config = replace(old, context_length=context, n_layers=layers, seed=growth_seed)
    new_config.validate()
    grown = AtomicTorchDecoder(new_config)
    device = next(model.parameters()).device
    grown.to(device)

    # Copy every existing tensor exactly, except the position table which grows.
    with torch.no_grad():
        grown.token_embedding.weight.copy_(model.token_embedding.weight)
        if model.position_embedding is not None and grown.position_embedding is not None:
            grown.position_embedding.weight[: old.context_length].copy_(model.position_embedding.weight)
        elif model.position_embedding is not None or grown.position_embedding is not None:
            raise RuntimeError("position_embedding_presence_mismatch_during_growth")
        grown.final_norm.load_state_dict(model.final_norm.state_dict())
        if model.lm_head is not None and grown.lm_head is not None:
            grown.lm_head.load_state_dict(model.lm_head.state_dict())
        elif model.lm_head is not None or grown.lm_head is not None:
            raise RuntimeError("lm_head_presence_mismatch_during_growth")

        for index in range(old.n_layers):
            grown.blocks[index].load_state_dict(model.blocks[index].state_dict())

        def _zero_ffn_output(module: nn.Module) -> None:
            # Dense GELU MLP: Sequential(Linear, GELU, Linear) -> output projection is index 2.
            if isinstance(module, nn.Sequential) and len(module) >= 3 and hasattr(module[2], "weight"):
                nn.init.zeros_(module[2].weight)
                if getattr(module[2], "bias", None) is not None:
                    nn.init.zeros_(module[2].bias)
                return
            # SwiGLU MLP: explicit down projection.
            if hasattr(module, "down") and hasattr(module.down, "weight"):
                nn.init.zeros_(module.down.weight)
                if getattr(module.down, "bias", None) is not None:
                    nn.init.zeros_(module.down.bias)
                return
            raise RuntimeError("unsupported_ffn_type_for_zero_residual_growth")

        # New blocks are residual identities at initialization. Their internal
        # weights remain native random initialization and become trainable.
        for block in grown.blocks[old.n_layers:]:
            nn.init.zeros_(block.attn.proj.weight)
            ff = block.ff
            if hasattr(ff, "routed_experts"):
                # MoE: zero residual contributions from all routed and shared expert outputs.
                for expert in ff.routed_experts:
                    _zero_ffn_output(expert)
                for expert in getattr(ff, "shared_experts", []):
                    _zero_ffn_output(expert)
                # Keep router/top-k/config intact so future training can activate experts.
                continue
            _zero_ffn_output(ff)

    grown.train(model.training)
    old_parameters = model.parameter_count()
    new_parameters = grown.parameter_count()
    if new_parameters <= old_parameters:
        raise RuntimeError("growth_did_not_increase_parameter_count")

    manifest = {
        "format": "axyron-native-growth-v1",
        "model_name": "AXYRON ATOMIC — Autonomous Evolution Engine",
        "parent_config_sha256": _config_digest(old),
        "child_config_sha256": _config_digest(new_config),
        "parent_config": asdict(old),
        "child_config": asdict(new_config),
        "old_parameter_count": old_parameters,
        "new_parameter_count": new_parameters,
        "added_parameters": new_parameters - old_parameters,
        "old_context_length": old.context_length,
        "new_context_length": context,
        "old_layer_count": old.n_layers,
        "new_layer_count": layers,
        "preserved_existing_layer_weights": True,
        "preserved_existing_position_embeddings": True,
        "new_layers_zero_residual_initialized": True,
        "existing_context_function_preserved_at_initialization": True,
        "optimizer_state_migrated": False,
        "optimizer_action_required": "recreate_optimizer_and_scheduler_before_resuming",
        "tokenizer_changed": False,
        "vocabulary_changed": False,
        "width_changed": False,
        "head_count_changed": False,
        "seed": growth_seed,
    }
    return grown, manifest


def _validate_growth_manifest(manifest: dict, parent_config: AtomicModelConfig,
                              child_config: AtomicModelConfig, parent_parameters: int,
                              child_parameters: int) -> None:
    """Reject incomplete or internally inconsistent growth provenance."""
    from .config import MODEL_NAME

    if manifest.get("model_name") != MODEL_NAME:
        raise ValueError("growth_model_name_mismatch")
    try:
        recorded_parent = AtomicModelConfig.from_dict(manifest["parent_config"])
        recorded_child = AtomicModelConfig.from_dict(manifest["child_config"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("growth_manifest_config_invalid") from exc

    if asdict(recorded_parent) != asdict(parent_config):
        raise ValueError("growth_manifest_parent_config_mismatch")
    if asdict(recorded_child) != asdict(child_config):
        raise ValueError("growth_manifest_child_config_mismatch")
    if manifest.get("parent_config_sha256") != _config_digest(parent_config):
        raise ValueError("growth_parent_config_hash_mismatch")
    if manifest.get("child_config_sha256") != _config_digest(child_config):
        raise ValueError("growth_child_config_hash_mismatch")

    expected_counts = {
        "old_parameter_count": parent_parameters,
        "new_parameter_count": child_parameters,
        "added_parameters": child_parameters - parent_parameters,
        "old_context_length": parent_config.context_length,
        "new_context_length": child_config.context_length,
        "old_layer_count": parent_config.n_layers,
        "new_layer_count": child_config.n_layers,
    }
    for key, expected in expected_counts.items():
        if manifest.get(key) != expected:
            raise ValueError(f"growth_manifest_field_mismatch:{key}")
    if child_parameters <= parent_parameters:
        raise ValueError("growth_did_not_increase_parameter_count")
    if child_config.context_length < parent_config.context_length or child_config.n_layers < parent_config.n_layers:
        raise ValueError("growth_manifest_claims_shrink")
    if child_config.d_model != parent_config.d_model or child_config.n_heads != parent_config.n_heads:
        raise ValueError("unsupported_growth_width_or_head_change")
    if child_config.d_ff != parent_config.d_ff or child_config.vocab_size != parent_config.vocab_size:
        raise ValueError("unsupported_growth_ffn_or_vocabulary_change")
    required_true = (
        "preserved_existing_layer_weights",
        "preserved_existing_position_embeddings",
        "new_layers_zero_residual_initialized",
        "existing_context_function_preserved_at_initialization",
    )
    for key in required_true:
        if manifest.get(key) is not True:
            raise ValueError(f"growth_manifest_claim_missing:{key}")
    if manifest.get("optimizer_state_migrated") is not False:
        raise ValueError("growth_optimizer_migration_claim_invalid")
    if manifest.get("tokenizer_changed") is not False or manifest.get("vocabulary_changed") is not False:
        raise ValueError("growth_tokenizer_or_vocabulary_claim_invalid")

def save_growth_checkpoint(
    parent_checkpoint_path: str,
    output_checkpoint_path: str,
    grown_model: AtomicTorchDecoder,
    growth_manifest: dict,
    *,
    learning_rate: float = 3e-4,
) -> dict:
    """Persist a grown model as a normal resumable native training checkpoint.

    The parent checkpoint is integrity/lineage-verified. All parent model tensors
    must be present unchanged in the grown model (the position table may only
    gain rows). A fresh optimizer is created because growth replaces Parameters.
    The parent file is never overwritten.
    """
    import os
    from .torch_train import read_training_checkpoint, _save_training_checkpoint

    if os.path.realpath(parent_checkpoint_path) == os.path.realpath(output_checkpoint_path):
        raise ValueError("growth_checkpoint_must_not_overwrite_parent")
    if not isinstance(growth_manifest, dict) or growth_manifest.get("format") != "axyron-native-growth-v1":
        raise ValueError("invalid_growth_manifest")
    if not isinstance(learning_rate, (int, float)) or isinstance(learning_rate, bool) or not 0 < float(learning_rate) < float("inf"):
        raise ValueError("learning_rate_must_be_finite_and_positive")

    parent = read_training_checkpoint(parent_checkpoint_path)
    payload = parent["payload"]
    parent_config = AtomicModelConfig.from_dict(payload["config"])
    parent_model = AtomicTorchDecoder(parent_config)
    parent_model.load_state_dict(payload["model_state"], strict=True)
    if parent_model.parameter_count() != growth_manifest.get("old_parameter_count"):
        raise ValueError("growth_parent_parameter_count_mismatch")
    if not getattr(grown_model, "native_random_init", False):
        raise ValueError("grown_model_native_initialization_required")
    if asdict(grown_model.config) != growth_manifest.get("child_config"):
        raise ValueError("growth_child_config_mismatch")
    if grown_model.parameter_count() != growth_manifest.get("new_parameter_count"):
        raise ValueError("growth_parameter_count_mismatch")
    _validate_growth_manifest(
        growth_manifest, parent_config, grown_model.config,
        parent_model.parameter_count(), grown_model.parameter_count(),
    )

    parent_state = payload["model_state"]
    grown_state = grown_model.state_dict()
    for name, tensor in parent_state.items():
        if name not in grown_state:
            raise ValueError(f"growth_missing_parent_tensor:{name}")
        candidate = grown_state[name]
        if name == "position_embedding.weight":
            candidate = candidate[: parent_config.context_length]
        if candidate.shape != tensor.shape or not torch.equal(candidate.detach().cpu(), tensor.detach().cpu()):
            raise ValueError(f"growth_parent_tensor_changed:{name}")

    parent_precision = (payload.get("training") or {}).get("precision", "fp32")
    if parent_precision == "fp16":
        raise ValueError("growth_checkpoint_fp16_scaler_reset_not_supported")
    # A fresh optimizer intentionally starts with no stale moments for the new
    # Parameter objects. The next train_native(..., resume=...) stage restores it.
    optimizer = torch.optim.AdamW(
        grown_model.parameters(), lr=float(learning_rate), betas=(0.9, 0.95), weight_decay=0.1
    )
    metadata = {
        "format": "axyron-native-growth-checkpoint-v1",
        "parent_checkpoint_sha256": parent["checkpoint_sha256"],
        "parent_step": int(payload["step"]),
        "growth_manifest": growth_manifest,
        "optimizer_state_reset": True,
        "scheduler_state_reset": True,
        "requires_new_training_stage": True,
    }
    metrics = dict(payload.get("metrics") or {})
    metrics["architecture_growth"] = {
        "old_parameters": growth_manifest["old_parameter_count"],
        "new_parameters": growth_manifest["new_parameter_count"],
        "old_context_length": growth_manifest["old_context_length"],
        "new_context_length": growth_manifest["new_context_length"],
        "old_layers": growth_manifest["old_layer_count"],
        "new_layers": growth_manifest["new_layer_count"],
    }
    output_manifest_path = output_checkpoint_path + ".manifest.json"
    output_dir = os.path.dirname(output_checkpoint_path) or "."
    os.makedirs(output_dir, exist_ok=True)
    reserved_paths = []
    try:
        for candidate_path in (output_checkpoint_path, output_manifest_path):
            try:
                descriptor = os.open(candidate_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            except FileExistsError as exc:
                raise FileExistsError("growth_checkpoint_destination_exists") from exc
            else:
                os.close(descriptor)
                reserved_paths.append(candidate_path)
    except Exception:
        for reserved_path in reserved_paths:
            try:
                os.unlink(reserved_path)
            except FileNotFoundError:
                pass
        raise
    try:
        digest = _save_training_checkpoint(
            output_checkpoint_path,
            grown_model,
            optimizer,
            step=int(payload["step"]),
            config=grown_model.config,
            tokenizer_hash=payload["tokenizer_hash"],
            corpus_hash=payload["corpus_hash"],
            metrics=metrics,
            precision=parent_precision,
            grad_accum_steps=(payload.get("training") or {}).get("grad_accum_steps", 1),
            warmup_steps=(payload.get("training") or {}).get("warmup_steps", 0),
            scheduler_type=(payload.get("training") or {}).get("scheduler_type", "cosine"),
            max_grad_norm=(payload.get("training") or {}).get("max_grad_norm", 1.0),
            min_lr_ratio=(payload.get("training") or {}).get("min_lr_ratio", 0.1),
            corpus_verified=parent["corpus_verified"],
            include_rng=True,
            growth_metadata=metadata,
        )
        verified = read_training_checkpoint(output_checkpoint_path)
        if verified["checkpoint_sha256"] != digest:
            raise RuntimeError("growth_checkpoint_post_save_verification_failed")
    except Exception:
        for reserved_path in reserved_paths:
            try:
                os.unlink(reserved_path)
            except FileNotFoundError:
                pass
        raise
    return {
        "checkpoint_path": output_checkpoint_path,
        "checkpoint_sha256": digest,
        "parent_checkpoint_sha256": parent["checkpoint_sha256"],
        "step": int(payload["step"]),
        "integrity_verified": True,
        "optimizer_state_reset": True,
        "scheduler_state_reset": True,
        "corpus_verified": verified["corpus_verified"],
    }
