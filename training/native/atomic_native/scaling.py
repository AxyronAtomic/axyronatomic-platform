"""Progressive native model scale presets and planning estimates.

Every preset derives its parameter count from the real implemented architecture
(``AtomicModelConfig.parameter_count``). The counts are exact for the declared
config, not marketing labels. None of these presets has been trained; resource
figures are STATIC/ESTIMATED planning proxies unless a caller supplies measured
values. The 250B preset is locked until the acceptance evidence exists.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict, field
from typing import Any

from .config import AtomicModelConfig
from .data_contract import CANONICAL_TOKENIZER_VOCAB_SIZE
from .resource_estimate import estimate_for_config, BYTES_PER_GIB

SCALE_ORDER = ("smoke_test", "small_model", "first_training_moe", "1B", "3B", "7B", "14B", "30B", "32B", "70B", "120B", "250B")

# Production vocabulary target is the canonical 32,768-token tokenizer. Small
# presets keep smaller local vocabularies for cheap validation runs.
PRODUCTION_VOCAB_SIZE = CANONICAL_TOKENIZER_VOCAB_SIZE
TRAINING_CONTEXT = 8_192
TARGET_CONTEXT = 128_000

_BYTES_PER_PARAM_FP32_ADAM = 16  # weights 4 + grads 4 + AdamW m/v 8
_BYTES_PER_PARAM_AUTOCAST = 2    # temporary bf16/fp16 copy of parameters


@dataclass(frozen=True)
class ScalePreset:
    name: str
    target_parameters: int
    config: AtomicModelConfig
    training_context_length: int
    declared_max_context_length: int
    precision: str
    distribution_strategy: str
    locked: bool = False
    lock_reason: str = ""
    notes: tuple[str, ...] = ()
    unlock_requirements: tuple[str, ...] = ()

    @property
    def realized_parameters(self) -> int:
        return self.config.parameter_count()

    @property
    def realized_parameters_billions(self) -> float:
        return self.realized_parameters / 1e9

    def to_dict(self) -> dict[str, Any]:
        payload = asdict(self)
        payload["config"] = self.config.to_dict()
        payload["realized_parameters"] = self.realized_parameters
        payload["realized_parameters_billions"] = self.realized_parameters_billions
        payload["notes"] = list(self.notes)
        payload["unlock_requirements"] = list(self.unlock_requirements)
        return payload


def _config(*, layers: int, width: int, heads: int, kv_heads: int, ff: int,
            vocab: int, context: int, max_context: int) -> AtomicModelConfig:
    return AtomicModelConfig(
        vocab_size=vocab,
        context_length=context,
        max_context_length=max_context,
        n_layers=layers,
        d_model=width,
        n_heads=heads,
        d_ff=ff,
        n_kv_heads=kv_heads,
        position_encoding="rope",
        rope_theta=10_000.0,
        rope_scaling_type="dynamic",
        rope_scaling_factor=max(1.0, max_context / context),
        norm_type="rmsnorm",
        mlp_type="swiglu",
        tie_embeddings=True,
        dropout=0.0,
    )


def _production(*, layers: int, width: int, heads: int, kv_heads: int, ff: int,
                context: int = TRAINING_CONTEXT) -> AtomicModelConfig:
    return _config(
        layers=layers, width=width, heads=heads, kv_heads=kv_heads, ff=ff,
        vocab=PRODUCTION_VOCAB_SIZE, context=context, max_context=TARGET_CONTEXT,
    )


PRESETS: dict[str, ScalePreset] = {
    "smoke_test": ScalePreset(
        name="smoke_test",
        target_parameters=623_232,
        config=_config(layers=2, width=128, heads=4, kv_heads=2, ff=512, vocab=1024,
                       context=1024, max_context=8192),
        training_context_length=1024,
        declared_max_context_length=8192,
        precision="fp32",
        distribution_strategy="single_process_cpu_or_one_gpu",
        notes=("Engine validation only; not a language model with demonstrated quality.",),
    ),
    "small_model": ScalePreset(
        name="small_model",
        target_parameters=128_994_048,
        config=_config(layers=12, width=768, heads=12, kv_heads=4, ff=3072, vocab=32768,
                       context=2048, max_context=8192),
        training_context_length=2048,
        declared_max_context_length=8192,
        precision="bf16",
        distribution_strategy="single_gpu_bf16_grad_checkpointing",
        notes=("~129M native validation model; first realistic end-to-end GPU run.",),
    ),
    "first_training_moe": ScalePreset(
        name="first_training_moe",
        target_parameters=120_623_616,
        config=AtomicModelConfig(
            vocab_size=32768, context_length=512, max_context_length=8192,
            n_layers=12, d_model=512, n_heads=8, d_ff=1024, n_kv_heads=4,
            position_encoding="rope", rope_theta=10_000.0,
            rope_scaling_type="dynamic", rope_scaling_factor=16.0,
            norm_type="rmsnorm", mlp_type="swiglu", tie_embeddings=True,
            dropout=0.0, seed=7, init="random",
            n_routed_experts=4, n_shared_experts=1, n_activated_experts=2,
            moe_router_aux_loss_coef=0.01, moe_router_z_loss_coef=0.0001,
            moe_jitter_noise=0.0, moe_expert_capacity_factor=0.0,
            moe_normalize_expert_weights=True, moe_router_bias=False,
        ),
        training_context_length=512,
        declared_max_context_length=8192,
        precision="bf16",
        distribution_strategy="single_gpu_bf16_grad_checkpointing",
        notes=(
            "First substantive real-data MoE training profile from random initialization.",
            "120,623,616 total parameters; 82,874,880 active parameters per token.",
            "GPU.ai hardware tier and VRAM remain unverified until measured on the exact provider SKU.",
            "Not the final 250B/125K model and not a quality/convergence guarantee.",
        ),
    ),
    "1B": ScalePreset(
        name="1B",
        target_parameters=1_000_000_000,
        config=_production(layers=26, width=2048, heads=16, kv_heads=8, ff=3840),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="single_gpu_24_48gb_bf16_activation_checkpointing_or_ddp_for_throughput",
    ),
    "3B": ScalePreset(
        name="3B",
        target_parameters=3_000_000_000,
        config=_production(layers=28, width=3072, heads=24, kv_heads=8, ff=8192),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_multi_gpu",
    ),
    "7B": ScalePreset(
        name="7B",
        target_parameters=7_000_000_000,
        config=_production(layers=32, width=4096, heads=32, kv_heads=8, ff=13824),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_multi_gpu",
    ),
    "14B": ScalePreset(
        name="14B",
        target_parameters=14_000_000_000,
        config=_production(layers=40, width=5120, heads=40, kv_heads=8, ff=18176),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_multi_gpu",
    ),
    "30B": ScalePreset(
        name="30B",
        target_parameters=30_000_000_000,
        config=_production(layers=64, width=6144, heads=48, kv_heads=8, ff=20480, context=128_000),
        training_context_length=128_000,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_multi_gpu_multi_node",
        notes=(
            "First-generation 30B dense decoder-only target configuration (exact realized parameter count from implemented architecture).",
            "Architecture: RoPE (dynamic scaling to declared max context), RMSNorm, SwiGLU, GQA, tied embeddings, vocab 32768, random init.",
            "Resource figures are static/estimated planning proxies, not measured peaks; not trained or validated.",
            "Requires multi-GPU FSDP/ZeRO-style sharding on GPU.ai-class infrastructure; distributed execution and recovery remain NOT_VERIFIED without hardware runs.",
        ),
    ),
    "32B": ScalePreset(
        name="32B",
        target_parameters=32_000_000_000,
        config=_production(layers=60, width=6144, heads=48, kv_heads=8, ff=23808),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_multi_gpu_multi_node",
    ),
    "70B": ScalePreset(
        name="70B",
        target_parameters=70_000_000_000,
        config=_production(layers=80, width=8192, heads=64, kv_heads=8, ff=29184),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_plus_tensor_parallel_multi_node",
    ),
    "120B": ScalePreset(
        name="120B",
        target_parameters=120_000_000_000,
        config=_production(layers=96, width=9216, heads=72, kv_heads=8, ff=38144),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_plus_tensor_parallel_multi_node",
    ),
    "250B": ScalePreset(
        name="250B",
        target_parameters=250_000_000_000,
        config=_production(layers=120, width=12288, heads=96, kv_heads=8, ff=47360),
        training_context_length=TRAINING_CONTEXT,
        declared_max_context_length=TARGET_CONTEXT,
        precision="bf16",
        distribution_strategy="fsdp_zero3_plus_tensor_and_pipeline_parallel_multi_node",
        locked=True,
        lock_reason=(
            "250B remains locked until architecture, multi-node distributed execution, long-context, "
            "data, storage and budget evidence are verified on physical GPU infrastructure."
        ),
        unlock_requirements=(
            "verified multi-node FSDP/TP/PP execution and recovery",
            "measured per-GPU memory and throughput at 250B scale",
            "125K-context architecture validation on compatible hardware",
            "audited production corpus with rights and tokenizer",
            "approved compute budget and operator release authorization",
        ),
    ),
}

# Correct any drift between the declared planning target and the exact realized
# count so callers never rely on a label. Presets remain planning targets.
_PRESET_ORDER_CONFIG = {name: PRESETS[name].config for name in SCALE_ORDER}


def get_preset(name: str) -> ScalePreset:
    if name not in PRESETS:
        raise ValueError(f"unknown_scale_preset:{name}")
    return PRESETS[name]


def verify_presets(tolerance: float = 0.05) -> dict[str, dict]:
    """Validate every preset's config and its distance from the planning target."""
    report = {}
    for name in SCALE_ORDER:
        preset = PRESETS[name]
        preset.config.validate()
        realized = preset.realized_parameters
        target = preset.target_parameters
        deviation = abs(realized - target) / target
        report[name] = {
            "target_parameters": target,
            "realized_parameters": realized,
            "realized_billions": realized / 1e9,
            "relative_deviation": deviation,
            "within_tolerance": deviation <= tolerance,
            "locked": preset.locked,
        }
        if deviation > tolerance:
            raise ValueError(f"preset_parameter_target_deviation:{name}:{deviation:.4f}")
    return report


def static_memory_gib(parameters: int, precision: str = "bf16") -> dict[str, float]:
    """Static (weights + grads + AdamW) and autocast-copy memory, theoretical."""
    weights_grads_optim = parameters * _BYTES_PER_PARAM_FP32_ADAM / BYTES_PER_GIB
    autocast = parameters * _BYTES_PER_PARAM_AUTOCAST / BYTES_PER_GIB if precision in ("bf16", "fp16") else 0.0
    return {
        "fp32_weights_grads_adamw_gib": weights_grads_optim,
        "autocast_copy_gib": autocast,
        "static_total_gib": weights_grads_optim + autocast,
        "inference_weights_gib_bf16": parameters * 2 / BYTES_PER_GIB,
    }


def estimate_preset_resources(name: str, *, gpu_count: int = 1, gpu_memory_gib: float | None = None,
                              micro_batch_size: int = 1, grad_accum_steps: int = 1,
                              grad_checkpointing: bool = True, precision: str | None = None,
                              attention_backend: str = "sdpa", device: str = "cuda",
                              safety_margin: float = 0.1, sharding: str = "fsdp") -> dict[str, Any]:
    """Planning estimate for a preset on a given number of GPUs.

    STATIC values are divided across ``gpu_count`` only when ``sharding`` is
    ``fsdp``/``zero3``. Activations are per-GPU estimates from the conservative
    estimator. Nothing here is a measured peak.
    """
    if not isinstance(gpu_count, int) or isinstance(gpu_count, bool) or gpu_count < 1:
        raise ValueError("gpu_count_must_be_positive_integer")
    if sharding not in ("none", "ddp", "fsdp", "zero3"):
        raise ValueError("invalid_sharding_strategy")
    preset = get_preset(name)
    precision = precision or preset.precision
    estimate = estimate_for_config(
        preset.config,
        batch_size=micro_batch_size,
        precision=precision,
        grad_accum_steps=grad_accum_steps,
        grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend,
        device=device,
    )
    static = static_memory_gib(preset.realized_parameters, precision)
    divisor = gpu_count if sharding in ("fsdp", "zero3") else 1
    static_per_gpu = static["static_total_gib"] / divisor
    activation_per_gpu = estimate.estimated_runtime_gib
    total_per_gpu = static_per_gpu + activation_per_gpu
    required = total_per_gpu * (1.0 + float(safety_margin))
    result = {
        "preset": name,
        "parameters": preset.realized_parameters,
        "parameters_billions": preset.realized_parameters / 1e9,
        "precision": precision,
        "gpu_count": gpu_count,
        "sharding": sharding,
        "micro_batch_size": micro_batch_size,
        "grad_accum_steps": grad_accum_steps,
        "tokens_per_optimizer_step": micro_batch_size * grad_accum_steps * preset.training_context_length * gpu_count,
        "static": static,
        "estimated_static_per_gpu_gib": static_per_gpu,
        "estimated_activation_per_gpu_gib": activation_per_gpu,
        "estimated_total_per_gpu_gib": total_per_gpu,
        "required_per_gpu_with_margin_gib": required,
        "fits_gpu_memory": (None if gpu_memory_gib is None else required <= float(gpu_memory_gib)),
        "measured": False,
        "classification": "STATIC_PLUS_ESTIMATED_NOT_MEASURED",
        "attention_backend": estimate.backend_selection,
        "warnings": list(estimate.warnings),
    }
    if gpu_memory_gib is not None:
        result["gpu_memory_gib"] = float(gpu_memory_gib)
        result["minimum_gpu_count_for_static_floor"] = _minimum_gpus_for_static(
            static["static_total_gib"], float(gpu_memory_gib), safety_margin
        )
    return result


def _minimum_gpus_for_static(static_total_gib: float, gpu_memory_gib: float, safety_margin: float) -> int:
    if gpu_memory_gib <= 0:
        raise ValueError("gpu_memory_gib_must_be_positive")
    usable = gpu_memory_gib / (1.0 + float(safety_margin))
    import math
    return max(1, math.ceil(static_total_gib / usable))


def distribution_strategy_table() -> dict[str, str]:
    return {name: PRESETS[name].distribution_strategy for name in SCALE_ORDER}


def scaling_report() -> dict[str, Any]:
    return {
        "format": "axyron-atomic-scaling-plan-v1",
        "training_context_length": TRAINING_CONTEXT,
        "declared_max_context_length": TARGET_CONTEXT,
        "production_vocab_size": PRODUCTION_VOCAB_SIZE,
        "presets": {name: PRESETS[name].to_dict() for name in SCALE_ORDER},
        "verification": verify_presets(),
        "disclaimer": (
            "Parameter counts are exact for the declared architecture. Memory and hardware figures are "
            "static/estimated proxies, not measured peaks. No preset has been trained. 250B is locked."
        ),
    }
