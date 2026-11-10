"""Transparent lower-bound resource estimates for native decoder training.

The estimates describe the implementation in ``torch_train.py``: model parameters,
gradients, and AdamW moments remain FP32. Autocast does not convert persistent
parameter or optimizer storage, so mixed precision adds temporary cast-copy memory
rather than shrinking the training floor. These are planning estimates, not measured
peak memory.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ResourceEstimate:
    parameters: int
    fp32_weights_gib: float
    fp32_gradients_gib: float
    adamw_optimizer_state_gib: float
    fp32_adamw_training_floor_gib: float
    activation_estimate_gib: float
    total_estimate_gib: float
    assumptions: tuple[str, ...]
    precision: str = "fp32"
    fp16_weights_gib: float = 0.0
    bf16_weights_gib: float = 0.0
    mixed_precision_overhead_gib: float = 0.0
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

BYTES_PER_GIB = 1024 ** 3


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

    fp32_weights = parameters * 4 / BYTES_PER_GIB
    fp32_gradients = parameters * 4 / BYTES_PER_GIB
    adamw_state = parameters * 8 / BYTES_PER_GIB
    fp32_training_floor = parameters * 16 / BYTES_PER_GIB

    # Autocast caches temporary fp16/bf16 casts of selected weights. Persistent
    # parameters, gradients, and optimizer state stay FP32 in torch_train.py.
    mixed_overhead = parameters * 2 / BYTES_PER_GIB
    mixed_training_floor = fp32_training_floor + mixed_overhead

    # Conservative FP32 activation proxy. No mixed-precision savings are assumed.
    activations = batch_size * context_length * width * layers * 16 / BYTES_PER_GIB
    total = (mixed_training_floor if precision in ("fp16", "bf16") else fp32_training_floor) + activations

    # The checkpoint stores FP32 weights and two FP32 AdamW moments. PyTorch
    # AdamW step counters are scalar state per parameter tensor, not per scalar
    # model parameter; tensor metadata and serialization overhead are excluded.
    inference_checkpoint = fp32_weights
    training_checkpoint = parameters * (4 + 4 + 4) / BYTES_PER_GIB

    strategies = (
        "use fp32 only for small reference runs; measure peak memory before scaling",
        "do not assume autocast shrinks persistent weights, gradients, or AdamW state",
        "increase gradient accumulation instead of batch size when memory is tight",
        "shard parameters, gradients, and optimizer state across devices for multi-GPU runs",
        "offload optimizer state or use ZeRO-style partitioning only after measuring overhead",
        "use gradient checkpointing to trade compute for activation memory",
    )
    return ResourceEstimate(
        parameters=parameters,
        fp32_weights_gib=fp32_weights,
        fp32_gradients_gib=fp32_gradients,
        adamw_optimizer_state_gib=adamw_state,
        fp32_adamw_training_floor_gib=fp32_training_floor,
        activation_estimate_gib=activations,
        total_estimate_gib=total,
        precision=precision,
        assumptions=(
            "parameter count follows torch_model.py's untied-embedding decoder",
            "parameters, gradients, and AdamW moments remain FP32 during training",
            "autocast adds a conservative 2-byte-per-parameter temporary cast-copy allowance",
            "activation estimate is a planning proxy, not measured peak memory",
            "training checkpoint includes FP32 weights and two FP32 AdamW moments; per-tensor step metadata is excluded",
            "no sharding, offload, optimizer compression, or gradient-checkpointing savings assumed",
            "free CUDA memory checks use mem_get_info before model creation when available; they are not measured training peaks",
        ),
        fp16_weights_gib=parameters * 2 / BYTES_PER_GIB,
        bf16_weights_gib=parameters * 2 / BYTES_PER_GIB,
        mixed_precision_overhead_gib=mixed_overhead,
        mixed_precision_training_floor_gib=mixed_training_floor,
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


def required_memory_gib(estimate: ResourceEstimate, safety_margin: float = 0.1) -> float:
    if not isinstance(safety_margin, (int, float)) or isinstance(safety_margin, bool) or not 0.0 <= float(safety_margin) < 1.0:
        raise ValueError("invalid_safety_margin")
    return estimate.total_estimate_gib * (1.0 + float(safety_margin))


def evaluate_memory_fit(estimate: ResourceEstimate, *, total_memory_gib: float, free_memory_gib: float,
                        safety_margin: float = 0.1, allow_override: bool = False) -> dict:
    """Evaluate estimated training memory against device memory.

    ``free_memory_gib`` should be the real free CUDA memory before model creation
    when available. The activation figure remains a planning proxy, not measured
    peak memory. ``allow_override`` only suppresses rejection; it does not change
    the estimate.
    """
    for name, value in (("total_memory_gib", total_memory_gib), ("free_memory_gib", free_memory_gib)):
        if not isinstance(value, (int, float)) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"{name}_must_be_positive")
    required_with_margin_gib = required_memory_gib(estimate, safety_margin)
    sufficient = float(free_memory_gib) >= required_with_margin_gib
    result = {
        "total_memory_gib": float(total_memory_gib),
        "free_memory_gib": float(free_memory_gib),
        "estimated_training_floor_gib": estimate.fp32_adamw_training_floor_gib,
        "estimated_mixed_precision_floor_gib": estimate.mixed_precision_training_floor_gib,
        "estimated_activation_proxy_gib": estimate.activation_estimate_gib,
        "estimated_mixed_precision_overhead_gib": estimate.mixed_precision_overhead_gib,
        "estimated_total_gib": estimate.total_estimate_gib,
        "safety_margin": float(safety_margin),
        "required_with_margin_gib": required_with_margin_gib,
        "sufficient": sufficient,
        "override_used": bool(allow_override and not sufficient),
        "activation_is_measured_peak": False,
    }
    if not sufficient and not allow_override:
        raise ValueError(
            f"insufficient_free_memory_for_estimated_training:required_gib={required_with_margin_gib:.2f}:"
            f"free_gib={float(free_memory_gib):.2f}:total_gib={float(total_memory_gib):.2f}"
        )
    return result


def validate_hardware(estimate: ResourceEstimate, available_memory_gib: float,
                      safety_margin: float = 0.1, allow_override: bool = False) -> None:
    evaluate_memory_fit(
        estimate,
        total_memory_gib=available_memory_gib,
        free_memory_gib=available_memory_gib,
        safety_margin=safety_margin,
        allow_override=allow_override,
    )
