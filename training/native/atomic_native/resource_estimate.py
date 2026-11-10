"""Transparent lower-bound resource estimates for native decoder training."""

from dataclasses import dataclass


@dataclass(frozen=True)
class ResourceEstimate:
    parameters: int
    fp32_weights_gib: float
    fp32_adamw_training_floor_gib: float
    activation_estimate_gib: float
    total_estimate_gib: float
    assumptions: tuple[str, ...]


def estimate_decoder_resources(*, vocab_size: int, context_length: int,
                               layers: int, width: int, ff_width: int,
                               batch_size: int = 1) -> ResourceEstimate:
    values = (vocab_size, context_length, layers, width, ff_width, batch_size)
    if any(int(value) <= 0 for value in values):
        raise ValueError("all_model_dimensions_and_batch_size_must_be_positive")

    # Exact parameter count for torch_model.py's current untied-embedding decoder:
    # token + position embeddings, per-block QKV/projection, two biased FF layers,
    # two LayerNorms per block, final LayerNorm, and untied LM head.
    per_block = (4 * width * width) + (2 * width * ff_width) + ff_width + (5 * width)
    parameters = (2 * vocab_size * width) + (context_length * width) + (2 * width) + (layers * per_block)

    gib = 1024 ** 3
    weights = parameters * 4 / gib
    # FP32 AdamW lower bound: weights(4) + gradients(4) + first/second moments(8).
    training_floor = parameters * 16 / gib
    # Conservative planning proxy only; excludes attention intermediates, allocator
    # fragmentation, dataloader buffers, and kernel workspaces.
    activations = batch_size * context_length * width * layers * 16 / gib
    total = training_floor + activations
    return ResourceEstimate(
        parameters=parameters,
        fp32_weights_gib=weights,
        fp32_adamw_training_floor_gib=training_floor,
        activation_estimate_gib=activations,
        total_estimate_gib=total,
        assumptions=(
            "FP32 weights, gradients, and AdamW moments",
            "training floor excludes activation/workspace/allocator overhead",
            "activation estimate is a planning proxy, not a measured peak",
            "no sharding, offload, optimizer compression, or checkpointing savings assumed",
        ),
    )
