"""Transparent lower-bound resource estimates for native decoder training.

Separates theoretical model memory, estimated runtime memory, and (optionally)
measured execution memory reported elsewhere. Estimates are planning proxies,
not measured peak memory.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Any

BYTES_PER_GIB = 1024 ** 3


@dataclass(frozen=True)
class ResourceEstimate:
    parameters: int
    precision: str
    batch_size: int
    sequence_length: int
    grad_accum_steps: int
    grad_checkpointing: bool
    attention_backend: str

    # Theoretical/static components (bytes per element follow implementation)
    parameter_bytes: int
    gradient_bytes: int
    optimizer_state_bytes: int
    master_weight_bytes: int
    autocast_cast_bytes: int
    attention_workspace_bytes: int
    cuda_runtime_overhead_bytes: int

    # Estimated runtime components
    activation_bytes_estimated: int
    activation_bytes_without_checkpointing_estimated: int

    # Totals (estimated)
    static_training_floor_gib: float
    estimated_runtime_gib: float
    estimated_total_gib: float

    # Convenience legacy-compatible fields
    fp32_weights_gib: float
    fp32_gradients_gib: float
    adamw_optimizer_state_gib: float
    fp32_adamw_training_floor_gib: float
    activation_estimate_gib: float
    total_estimate_gib: float
    fp16_weights_gib: float
    bf16_weights_gib: float
    mixed_precision_overhead_gib: float
    mixed_precision_training_floor_gib: float
    inference_checkpoint_gib: float
    training_checkpoint_gib: float
    recommended_strategies: tuple[str, ...]
    assumptions: tuple[str, ...]
    warnings: tuple[str, ...] = ()

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["recommended_strategies"] = list(self.recommended_strategies)
        d["assumptions"] = list(self.assumptions)
        d["warnings"] = list(self.warnings)
        return d


TEN_B_PRESET = {
    "vocab_size": 50_000,
    "context_length": 4_096,
    "layers": 40,
    "width": 5_120,
    "ff_width": 13_824,
    "batch_size": 1,
}


def _gib(nbytes: int | float) -> float:
    return float(nbytes) / BYTES_PER_GIB


def estimate_decoder_resources(*, vocab_size: int, context_length: int,
                               layers: int, width: int, ff_width: int,
                               batch_size: int = 1,
                               precision: str = "fp32",
                               grad_accum_steps: int = 1,
                               grad_checkpointing: bool = False,
                               attention_backend: str = "sdpa",
                               safety_margin: float = 0.1) -> ResourceEstimate:
    values = {
        "vocab_size": vocab_size, "context_length": context_length, "layers": layers,
        "width": width, "ff_width": ff_width, "batch_size": batch_size,
        "grad_accum_steps": grad_accum_steps,
    }
    for name, value in values.items():
        if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
            raise ValueError(f"invalid_{name}")
    if precision not in ("fp32", "fp16", "bf16"):
        raise ValueError("unsupported_precision")
    if not isinstance(grad_checkpointing, bool):
        raise ValueError("invalid_grad_checkpointing")
    if attention_backend not in ("sdpa", "math", "flash", "xformers", "efficient", "unknown"):
        raise ValueError("unsupported_attention_backend")
    if not isinstance(safety_margin, (int, float)) or isinstance(safety_margin, bool) or not 0.0 <= float(safety_margin) < 1.0:
        raise ValueError("invalid_safety_margin")

    per_block = (4 * width * width) + (2 * width * ff_width) + ff_width + (5 * width)
    parameters = (2 * vocab_size * width) + (context_length * width) + (2 * width) + (layers * per_block)

    # Theoretical/static memory for current trainer implementation:
    # model params, grads, AdamW (exp_avg, exp_avg_sq) remain FP32; fp16 uses GradScaler state.
    parameter_bytes = parameters * 4
    gradient_bytes = parameters * 4
    optimizer_state_bytes = parameters * 8
    master_weight_bytes = 0  # no separate master copy implemented beyond FP32 params
    mixed_precision_overhead_bytes = parameters * 2  # temp autocast cast copies when mixed precision used
    autocast_cast_bytes = mixed_precision_overhead_bytes if precision in ("fp16", "bf16") else 0
    scaler_bytes = 0  # GradScaler state negligible
    # Conservative attention/backend workspace estimate (temporary tensors/scores/projections)
    backend_factor = {
        "sdpa": 1.0, "flash": 0.5, "xformers": 0.6, "efficient": 0.7, "math": 1.3, "unknown": 1.2,
    }[attention_backend]
    bytes_per_act = 2 if precision in ("fp16", "bf16") else 4
    # Estimated activations (proxy): per-token per-layer hidden/residual/attn/mlp intermediates.
    # Gradient accumulation keeps microbatch activations per backward; accumulation itself is handled by step logic.
    act_no_ckpt = int(batch_size * context_length * width * layers * 16 * bytes_per_act / 4 * backend_factor)
    if grad_checkpointing:
        boundary = int(batch_size * context_length * width * 4 * bytes_per_act)
        recompute_factor = max(1.0, min(float(layers), float(layers) ** 0.5))
        activation_bytes = min(act_no_ckpt, max(boundary, int(act_no_ckpt / recompute_factor)))
    else:
        activation_bytes = act_no_ckpt
    attention_workspace_bytes = int(batch_size * context_length * width * bytes_per_act * backend_factor)
    # CUDA/PyTorch runtime overhead proxy (allocator fragmentation, kernels, cuBLAS/cuDNN workspaces).
    static_floor = parameter_bytes + gradient_bytes + optimizer_state_bytes + master_weight_bytes + autocast_cast_bytes + scaler_bytes
    cuda_runtime_overhead_bytes = max(256 * 1024 * 1024, int(0.08 * (static_floor + activation_bytes + attention_workspace_bytes)))

    static_training_floor_gib = _gib(static_floor)
    fp32_adamw_floor_gib = _gib(parameter_bytes + gradient_bytes + optimizer_state_bytes)
    mixed_precision_training_floor_gib = _gib(parameter_bytes + gradient_bytes + optimizer_state_bytes + mixed_precision_overhead_bytes)
    estimated_runtime_gib = _gib(activation_bytes + attention_workspace_bytes + cuda_runtime_overhead_bytes)
    estimated_total_gib = _gib(static_floor + activation_bytes + attention_workspace_bytes + cuda_runtime_overhead_bytes)
    # Legacy-compatible total: static floor for selected precision + activation proxy (no runtime overhead/workspace).
    legacy_total_gib = _gib(static_floor + activation_bytes)

    warnings = []
    if context_length >= 8192:
        warnings.append("long_context_estimate_high_uncertainty_standard_attention_memory_may_grow_quadratically")
    if context_length >= 32000:
        warnings.append("context_length_not_validated_for_current_architecture")
    if batch_size * context_length * layers * width >= 10**11:
        warnings.append("configuration_likely_exceeds_single_gpu_memory")

    strategies = (
        "reduce batch_size or sequence_length first when memory is tight",
        "use gradient_accumulation to preserve effective batch without increasing microbatch activations",
        "enable gradient_checkpointing to trade compute for activation memory (measure impact)",
        "prefer bf16/fp16 on supported CUDA GPUs but do not assume optimizer/param state shrinks in current trainer",
        "use FSDP/ZeRO/offload only after distributed implementation and multi-GPU validation",
        "measure allocated/reserved/peak CUDA memory during a short real run; estimates are proxies",
    )
    assumptions = (
        "theoretical: parameter count follows AtomicTorchDecoder untied-embedding architecture",
        "estimated: params/grads/AdamW states remain FP32 in current trainer; autocast adds temporary cast copies only",
        "estimated: activation and attention workspace are conservative proxies, not measured peaks",
        "estimated: CUDA/PyTorch runtime overhead includes allocator/kernels/workspace proxy (8% floor, min 256 MiB)",
        "estimated: gradient checkpointing reduces activation proxy but adds recomputation cost",
        "no sharding, offload, optimizer compression, fused kernels, or validated long-context kernels assumed",
    )

    return ResourceEstimate(
        parameters=parameters,
        precision=precision,
        batch_size=batch_size,
        sequence_length=context_length,
        grad_accum_steps=grad_accum_steps,
        grad_checkpointing=bool(grad_checkpointing),
        attention_backend=attention_backend,
        parameter_bytes=parameter_bytes,
        gradient_bytes=gradient_bytes,
        optimizer_state_bytes=optimizer_state_bytes,
        master_weight_bytes=master_weight_bytes,
        autocast_cast_bytes=autocast_cast_bytes,
        attention_workspace_bytes=attention_workspace_bytes,
        cuda_runtime_overhead_bytes=cuda_runtime_overhead_bytes,
        activation_bytes_estimated=activation_bytes,
        activation_bytes_without_checkpointing_estimated=act_no_ckpt,
        static_training_floor_gib=static_training_floor_gib,
        estimated_runtime_gib=estimated_runtime_gib,
        estimated_total_gib=estimated_total_gib,
        fp32_weights_gib=_gib(parameter_bytes),
        fp32_gradients_gib=_gib(gradient_bytes),
        adamw_optimizer_state_gib=_gib(optimizer_state_bytes),
        fp32_adamw_training_floor_gib=fp32_adamw_floor_gib,
        activation_estimate_gib=_gib(activation_bytes),
        total_estimate_gib=legacy_total_gib,
        fp16_weights_gib=_gib(parameters * 2),
        bf16_weights_gib=_gib(parameters * 2),
        mixed_precision_overhead_gib=_gib(mixed_precision_overhead_bytes),
        mixed_precision_training_floor_gib=mixed_precision_training_floor_gib,
        inference_checkpoint_gib=_gib(parameter_bytes),
        training_checkpoint_gib=_gib(parameter_bytes + optimizer_state_bytes),
        recommended_strategies=strategies,
        assumptions=assumptions,
        warnings=tuple(warnings),
    )


def estimate_for_config(config, batch_size: int = 1, precision: str = "fp32",
                        grad_accum_steps: int = 1, grad_checkpointing: bool = False,
                        attention_backend: str = "sdpa") -> ResourceEstimate:
    config.validate()
    return estimate_decoder_resources(
        vocab_size=config.vocab_size,
        context_length=config.context_length,
        layers=config.n_layers,
        width=config.d_model,
        ff_width=config.d_ff,
        batch_size=batch_size,
        precision=precision,
        grad_accum_steps=grad_accum_steps,
        grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend,
    )


def required_memory_gib(estimate: ResourceEstimate, safety_margin: float = 0.1, comprehensive: bool = True) -> float:
    if not isinstance(safety_margin, (int, float)) or isinstance(safety_margin, bool) or not 0.0 <= float(safety_margin) < 1.0:
        raise ValueError("invalid_safety_margin")
    base = estimate.estimated_total_gib if comprehensive else estimate.total_estimate_gib
    return base * (1.0 + float(safety_margin))


def evaluate_memory_fit(estimate: ResourceEstimate, *, total_memory_gib: float, free_memory_gib: float | None = None,
                        reserved_memory_gib: float | None = None,
                        safety_margin: float = 0.1, allow_override: bool = False) -> dict:
    if not isinstance(total_memory_gib, (int, float)) or isinstance(total_memory_gib, bool) or total_memory_gib <= 0:
        raise ValueError("total_memory_gib_must_be_positive")
    if free_memory_gib is None and reserved_memory_gib is not None:
        free_memory_gib = float(total_memory_gib) - float(reserved_memory_gib)
    if free_memory_gib is None:
        raise ValueError("free_memory_gib_or_reserved_memory_gib_required")
    if not isinstance(free_memory_gib, (int, float)) or isinstance(free_memory_gib, bool):
        raise ValueError("free_memory_gib_must_be_numeric")
    required_with_margin_gib = required_memory_gib(estimate, safety_margin, comprehensive=True)
    sufficient = float(free_memory_gib) >= required_with_margin_gib
    result = {
        "class": "estimated_memory_fit",
        "total_memory_gib": float(total_memory_gib),
        "free_memory_gib": float(free_memory_gib),
        "reserved_memory_gib": float(total_memory_gib) - float(free_memory_gib),
        "estimated_static_floor_gib": estimate.static_training_floor_gib,
        "estimated_runtime_gib": estimate.estimated_runtime_gib,
        "estimated_total_gib": estimate.estimated_total_gib,
        "legacy_total_estimate_gib": estimate.total_estimate_gib,
        "safety_margin": float(safety_margin),
        "required_with_margin_gib": required_with_margin_gib,
        "sufficient": sufficient,
        "override_used": bool(allow_override and not sufficient),
        "activation_is_measured_peak": False,
        "is_measured": False,
        "warnings": list(estimate.warnings),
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


def format_measured_memory(allocated_gib: float | None = None, reserved_gib: float | None = None,
                           peak_allocated_gib: float | None = None, peak_reserved_gib: float | None = None) -> dict:
    return {
        "class": "measured_execution_memory",
        "is_measured": True,
        "allocated_gib": allocated_gib,
        "reserved_gib": reserved_gib,
        "peak_allocated_gib": peak_allocated_gib,
        "peak_reserved_gib": peak_reserved_gib,
    }
