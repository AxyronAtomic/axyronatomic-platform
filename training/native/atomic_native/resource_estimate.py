"""Transparent lower-bound resource estimates for native decoder training."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ResourceEstimate:
    parameters: int
    fp32_weights_gib: float
    fp32_adamw_training_floor_gib: float
    activation_estimate_gib: float
    total_estimate_gib: float
    assumptions: tuple[str, ...]
    fp16_weights_gib: float = 0.0
    bf16_weights_gib: float = 0.0
    mixed_precision_training_floor_gib: float = 0.0
    inference_checkpoint_gib: float = 0.0
    training_checkpoint_gib: float = 0.0
    recommended_strategies: tuple[str, ...] = ()


TEN_B_PRESET = {
    "vocab_size": 50_000,
    "context_length": 4_096,
    "layers": 40,
    "width": 5_120,
    "ff_width": 13_824,
    "batch_size": 1,
}


def estimate_decoder_resources(*, vocab_size: int, context_length: int,
                               layers: int, width: int, ff_width: int,
                               batch_size: int = 1,
                               precision: str = "fp32") -> ResourceEstimate:
    values = (vocab_size, context_length, layers, width, ff_width, batch_size)
    if any(not isinstance(value, int) or isinstance(value, bool) or value <= 0 for value in values):
        raise ValueError("all_model_dimensions_and_batch_size_must_be_positive_integers")
    if precision not in ("fp32", "fp16", "bf16"):
        raise ValueError("unsupported_precision")

    per_block = (4 * width * width) + (2 * width * ff_width) + ff_width + (5 * width)
    parameters = (2 * vocab_size * width) + (context_length * width) + (2 * width) + (layers * per_block)

    gib = 1024 ** 3
    weights = parameters * 4 / gib
    fp16_weights = parameters * 2 / gib
    bf16_weights = parameters * 2 / gib
    training_floor = parameters * 16 / gib
    mixed_floor = parameters * 14 / gib
    activations = batch_size * context_length * width * layers * 16 / gib
    total = (mixed_floor if precision in ("fp16", "bf16") else training_floor) + activations
    inference_checkpoint = weights
    training_checkpoint = (parameters * (4 + 8 + 12)) / gib

    strategies = (
        "use fp32 only for small reference runs; measure peak memory before scaling",
        "use bf16/fp16 autocast plus fp32 master weights for larger runs",
        "increase gradient accumulation instead of batch size when memory is tight",
        "shard parameters, gradients, and optimizer state across devices for multi-GPU runs",
        "offload optimizer state or use ZeRO-style partitioning only after measuring overhead",
        "use gradient checkpointing to trade compute for activation memory",
    )
    return ResourceEstimate(
        parameters=parameters,
        fp32_weights_gib=weights,
        fp32_adamw_training_floor_gib=training_floor,
        activation_estimate_gib=activations,
        total_estimate_gib=total,
        assumptions=(
            "parameter count follows torch_model.py's untied-embedding decoder",
            "FP32 weights, gradients, and AdamW moments for the fp32 floor",
            "mixed precision assumes fp32 master weights plus fp16/bf16 grads and fp32 moments",
            "activation estimate is a planning proxy, not a measured peak",
            "no sharding, offload, optimizer compression, or checkpointing savings assumed",
        ),
        fp16_weights_gib=fp16_weights,
        bf16_weights_gib=bf16_weights,
        mixed_precision_training_floor_gib=mixed_floor,
        inference_checkpoint_gib=inference_checkpoint,
        training_checkpoint_gib=training_checkpoint,
        recommended_strategies=strategies,
    )


def estimate_for_config(config, batch_size: int = 1, precision: str = "fp32") -> ResourceEstimate:
    config.validate()
    return estimate_decoder_resources(
        vocab_size=config.vocab_size,
        context_length=config.context_length,
        layers=config.n_layers,
        width=config.d_model,
        ff_width=config.d_ff,
        batch_size=batch_size,
        precision=precision,
    )


def validate_hardware(estimate: ResourceEstimate, available_memory_gib: float,
                      safety_margin: float = 0.1, allow_override: bool = False) -> None:
    if not isinstance(available_memory_gib, (int, float)) or available_memory_gib <= 0:
        raise ValueError("available_memory_gib_must_be_positive")
    if not 0.0 <= safety_margin < 1.0:
        raise ValueError("invalid_safety_margin")
    required = estimate.total_estimate_gib * (1.0 + safety_margin)
    if required > float(available_memory_gib) and not allow_override:
        raise ValueError(
            f"insufficient_memory_for_estimated_training:required_gib={required:.2f}:available_gib={float(available_memory_gib):.2f}"
        )
