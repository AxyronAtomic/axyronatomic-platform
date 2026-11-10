"""Conservative native architecture growth for AXYRON ATOMIC 2.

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
        grown.position_embedding.weight[: old.context_length].copy_(model.position_embedding.weight)
        grown.final_norm.load_state_dict(model.final_norm.state_dict())
        grown.lm_head.load_state_dict(model.lm_head.state_dict())

        for index in range(old.n_layers):
            grown.blocks[index].load_state_dict(model.blocks[index].state_dict())

        # New blocks are residual identities at initialization. Their internal
        # weights remain native random initialization and become trainable.
        for block in grown.blocks[old.n_layers:]:
            nn.init.zeros_(block.attn.proj.weight)
            nn.init.zeros_(block.ff[2].weight)
            if block.ff[2].bias is not None:
                nn.init.zeros_(block.ff[2].bias)

    grown.train(model.training)
    old_parameters = model.parameter_count()
    new_parameters = grown.parameter_count()
    if new_parameters <= old_parameters:
        raise RuntimeError("growth_did_not_increase_parameter_count")

    manifest = {
        "format": "axyron-native-growth-v1",
        "model_name": "AXYRON-ATOMIC-2",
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
