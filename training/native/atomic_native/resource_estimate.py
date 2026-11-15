"""Resource estimates for native decoder training.

Separates theoretical, estimated, and (optionally measured elsewhere) memory.
All values here are THEORETICAL or ESTIMATED proxies unless explicitly marked
as measured by callers. They are not measured peak memory.
"""

from __future__ import annotations

from dataclasses import dataclass, asdict, field
from typing import Any

BYTES_PER_GIB = 1024 ** 3

ATTENTION_BACKENDS = ("sdpa", "math", "flash", "efficient", "xformers", "conventional", "unknown")


@dataclass(frozen=True)
class BackendSelection:
    requested: str
    available: tuple[str, ...]
    selected: str
    effective: str
    effective_verified: bool
    reason: str = ""

    def to_dict(self) -> dict:
        return {
            "requested": self.requested,
            "available": list(self.available),
            "selected": self.selected,
            "effective": self.effective,
            "effective_verified": self.effective_verified,
            "verification_status": "VERIFIED" if self.effective_verified else "NOT_VERIFIED",
            "reason": self.reason,
        }


@dataclass(frozen=True)
class ResourceEstimate:
    parameters: int
    precision: str
    batch_size: int
    sequence_length: int
    grad_accum_steps: int
    grad_checkpointing: bool
    attention_backend_requested: str
    attention_backend_selected: str
    attention_backend_effective: str
    attention_backend_effective_verified: bool
    n_heads: int
    head_dim: int

    # Theoretical/static components
    parameter_bytes: int
    gradient_bytes: int
    optimizer_state_bytes: int
    master_weight_bytes: int
    autocast_cast_bytes: int
    grad_scaler_bytes: int

    # Estimated runtime components
    activation_bytes_estimated: int
    activation_bytes_without_checkpointing_estimated: int
    attention_score_bytes_theoretical: int
    attention_temp_workspace_bytes_estimated: int
    backend_workspace_bytes_estimated: int
    cuda_runtime_overhead_bytes_estimated: int
    reserved_memory_overhead_bytes_estimated: int

    # Totals (estimated)
    static_training_floor_gib: float
    estimated_runtime_gib: float
    estimated_total_gib: float

    # Legacy-compatible fields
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
    backend_selection: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        for k in ("recommended_strategies", "assumptions", "warnings"):
            d[k] = list(getattr(self, k))
        return d


TEN_B_PRESET = {
    "vocab_size": 50_000,
    "context_length": 4_096,
    "layers": 40,
    "width": 5_120,
    "ff_width": 13_824,
    "batch_size": 1,
    "n_heads": 40,
}


def _gib(nbytes: int | float) -> float:
    return float(nbytes) / BYTES_PER_GIB


def detect_available_attention_backends(device: str = "cpu", precision: str = "fp32") -> tuple[str, ...]:
    available = ["conventional", "math"]
    try:
        import torch
        if hasattr(torch.nn.functional, "scaled_dot_product_attention"):
            available.append("sdpa")
        # Flash/mem-efficient availability is context+hardware dependent; report as potentially available only.
        if torch.cuda.is_available() and device.startswith("cuda"):
            try:
                from torch.backends.cuda import sdp_kernel
                # API presence means we can attempt preference; actual kernel dispatch not guaranteed.
                available.extend(["flash", "efficient"])
            except Exception:
                pass
            # xformers is external; treat unavailable unless importable.
            try:
                import xformers  # noqa: F401
                available.append("xformers")
            except Exception:
                pass
    except Exception:
        pass
    # stable unique order
    out = []
    for b in ("conventional", "math", "sdpa", "flash", "efficient", "xformers"):
        if b in available and b not in out:
            out.append(b)
    return tuple(out)


def resolve_attention_backend(requested: str, *, device: str = "cpu", precision: str = "fp32",
                              strict: bool = False, n_heads: int = 1, head_dim: int = 1,
                              sequence_length: int = 1) -> BackendSelection:
    if requested not in ATTENTION_BACKENDS:
        raise ValueError("unsupported_attention_backend")
    available = detect_available_attention_backends(device=device, precision=precision)
    reasons = []
    selected = requested
    effective = requested
    effective_verified = False

    def _flash_compatible() -> bool:
        # Conservative compatibility checks; does NOT prove runtime dispatch.
        try:
            import torch
            if not (torch.cuda.is_available() and device.startswith("cuda")):
                return False
            if precision not in ("fp16", "bf16"):
                return False
            if head_dim > 256 or head_dim % 8 != 0:
                return False
            return True
        except Exception:
            return False

    if requested == "unknown":
        selected = "sdpa" if "sdpa" in available else "conventional"
        effective = selected
        reasons.append("requested_unknown_backend")
    elif requested == "flash":
        if "flash" not in available or not _flash_compatible():
            if strict:
                raise ValueError(f"attention_backend_unavailable_or_incompatible:flash:available={list(available)}")
            selected = "sdpa" if "sdpa" in available else "conventional"
            effective = selected
            reasons.append("flash_not_available_or_not_compatible_fallback_applied")
        else:
            selected = "flash"
            effective = "flash_or_sdpa_fallback"
            reasons.append("flash_requested_but_runtime_dispatch_not_verifiable")
    elif requested == "efficient":
        if "efficient" not in available:
            if strict:
                raise ValueError(f"attention_backend_unavailable:efficient:available={list(available)}")
            selected = "sdpa" if "sdpa" in available else "conventional"
            effective = selected
            reasons.append("efficient_backend_unavailable_fallback_applied")
        else:
            selected = "efficient"
            effective = "efficient_or_sdpa_fallback"
            reasons.append("efficient_requested_but_runtime_dispatch_not_verifiable")
    elif requested == "xformers":
        if "xformers" not in available:
            if strict:
                raise ValueError(f"attention_backend_unavailable:xformers:available={list(available)}")
            selected = "sdpa" if "sdpa" in available else "conventional"
            effective = selected
            reasons.append("xformers_unavailable_fallback_applied")
        else:
            selected = "xformers"
            effective = "xformers"  # if explicitly wired by caller/library, but not wired in this model
            reasons.append("xformers_not_wired_in_native_model_runtime_not_verified")
    elif requested in ("sdpa", "math", "conventional"):
        if requested == "sdpa" and "sdpa" not in available:
            if strict:
                raise ValueError(f"attention_backend_unavailable:sdpa:available={list(available)}")
            selected = "conventional"
            effective = "conventional"
            reasons.append("sdpa_unavailable_fallback_to_conventional")
        else:
            selected = requested
            effective = requested
            # SDPA may dispatch flash/mem-efficient/math internally; without hooks we cannot prove.
            if requested == "sdpa":
                reasons.append("sdpa_internal_kernel_dispatch_not_verified")
            else:
                effective_verified = True
                reasons.append("explicit_math_or_conventional_path_assumed")

    # Current native model implementation uses torch.nn.functional.scaled_dot_product_attention only.
    # Therefore even if flash/xformers requested, effective execution is not verifiably flash.
    if selected in ("flash", "efficient", "xformers"):
        reasons.append("native_model_does_not_force_requested_kernel_effective_not_verified")
        effective_verified = False

    return BackendSelection(
        requested=requested,
        available=available,
        selected=selected,
        effective=effective,
        effective_verified=effective_verified,
        reason=";".join(reasons) if reasons else "ok",
    )


def estimate_decoder_resources(*, vocab_size: int, context_length: int,
                               layers: int, width: int, ff_width: int,
                               n_heads: int | None = None,
                               batch_size: int = 1,
                               precision: str = "fp32",
                               grad_accum_steps: int = 1,
                               grad_checkpointing: bool = False,
                               attention_backend: str = "sdpa",
                               safety_margin: float = 0.1,
                               device: str = "cpu",
                               strict_backend: bool = False,
                               n_kv_heads: int | None = None,
                               norm_type: str = "layernorm",
                               mlp_type: str = "gelu",
                               position_encoding: str = "learned",
                               tie_embeddings: bool = False,
                               max_context_length: int | None = None,
                               n_routed_experts: int = 0,
                               n_shared_experts: int = 0,
                               n_activated_experts: int = 0,
                               moe_router_bias: bool = False) -> ResourceEstimate:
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
    if attention_backend not in ATTENTION_BACKENDS:
        raise ValueError("unsupported_attention_backend")
    if not isinstance(safety_margin, (int, float)) or isinstance(safety_margin, bool) or not 0.0 <= float(safety_margin) < 1.0:
        raise ValueError("invalid_safety_margin")
    if n_heads is None:
        # best-effort legacy inference not possible; caller/config path should pass real heads.
        n_heads = 1
    if not isinstance(n_heads, int) or isinstance(n_heads, bool) or n_heads <= 0:
        raise ValueError("invalid_n_heads")
    if width % n_heads != 0:
        raise ValueError("d_model_must_be_divisible_by_n_heads")
    if norm_type not in ("layernorm", "rmsnorm"):
        raise ValueError("invalid_norm_type")
    if mlp_type not in ("gelu", "swiglu"):
        raise ValueError("invalid_mlp_type")
    if position_encoding not in ("learned", "rope"):
        raise ValueError("invalid_position_encoding")
    if not isinstance(tie_embeddings, bool):
        raise ValueError("invalid_tie_embeddings")
    kv_heads = n_heads if not n_kv_heads else int(n_kv_heads)
    if kv_heads < 1 or kv_heads > n_heads or n_heads % kv_heads != 0:
        raise ValueError("invalid_n_kv_heads")
    if max_context_length is None:
        max_context_length = context_length
    if not isinstance(max_context_length, int) or isinstance(max_context_length, bool) or max_context_length < context_length:
        raise ValueError("invalid_max_context_length")
    head_dim = width // n_heads

    backend = resolve_attention_backend(attention_backend, device=device, precision=precision,
                                        strict=strict_backend, n_heads=n_heads, head_dim=head_dim,
                                        sequence_length=context_length)

    from .config import AtomicModelConfig
    _cfg = AtomicModelConfig(
        vocab_size=vocab_size, context_length=context_length, max_context_length=max_context_length,
        n_layers=layers, d_model=width, n_heads=n_heads, d_ff=ff_width,
        n_kv_heads=0 if kv_heads == n_heads else kv_heads,
        norm_type=norm_type, mlp_type=mlp_type, position_encoding=position_encoding,
        tie_embeddings=tie_embeddings,
        n_routed_experts=int(n_routed_experts or 0), n_shared_experts=int(n_shared_experts or 0),
        n_activated_experts=int(n_activated_experts or 0), moe_router_bias=bool(moe_router_bias),
    )
    parameters = _cfg.parameter_count()
    active_parameters = _cfg.active_parameter_count()

    parameter_bytes = parameters * 4
    gradient_bytes = parameters * 4
    optimizer_state_bytes = parameters * 8
    master_weight_bytes = 0
    mixed_precision_overhead_bytes = parameters * 2
    autocast_cast_bytes = mixed_precision_overhead_bytes if precision in ("fp16", "bf16") else 0
    grad_scaler_bytes = 8 if precision == "fp16" else 0

    act_elem_bytes = 2 if precision in ("fp16", "bf16") else 4
    score_elem_bytes = 4  # softmax/scores often fp32; conservative estimate

    # Quadratic attention score memory for conventional/materialized attention:
    # attention probabilities/scores per layer ~ batch * heads * seq * seq.
    quadratic_scores = batch_size * n_heads * context_length * context_length * score_elem_bytes * layers
    # Memory must reflect real implementation unless effective backend is VERIFIED.
    # Native model uses torch SDPA dispatch internally and does not force flash/xformers kernels,
    # so reduced-memory kernels are NOT assumed unless proven effective.
    backend_selected = backend.selected
    if backend_selected in ("conventional", "math"):
        attention_score_bytes_theoretical = quadratic_scores
        attention_temp_workspace_bytes_estimated = int(quadratic_scores * 0.35)
        attention_note_factor = 1.2
        materialized_attn = attention_score_bytes_theoretical
    elif backend.effective_verified and backend.effective in ("flash", "efficient", "xformers"):
        # Only when explicitly verified effective (not the case for current native trainer/model).
        attention_score_bytes_theoretical = 0
        attention_temp_workspace_bytes_estimated = int(batch_size * n_heads * context_length * head_dim * act_elem_bytes * layers)
        attention_note_factor = 0.15
        materialized_attn = 0
    else:
        # sdpa/unknown or any unverified flash/efficient/xformers request: conservative quadratic estimate
        # compatible with materialized attention in the real implementation.
        attention_score_bytes_theoretical = quadratic_scores
        attention_temp_workspace_bytes_estimated = int(quadratic_scores * 0.25)
        attention_note_factor = 1.0
        materialized_attn = attention_score_bytes_theoretical

    # Base activations (linear/qkv/proj/mlp/residual/norm), proxy.
    base_act_no_ckpt = int(batch_size * context_length * width * layers * 12 * act_elem_bytes)
    act_no_ckpt = base_act_no_ckpt + materialized_attn + attention_temp_workspace_bytes_estimated
    if grad_checkpointing:
        boundary = int(batch_size * context_length * width * 4 * act_elem_bytes)
        recompute_factor = max(1.0, min(float(layers), float(layers) ** 0.5))
        activation_bytes = min(act_no_ckpt, max(boundary, int(base_act_no_ckpt / recompute_factor) + int(materialized_attn / recompute_factor) + attention_temp_workspace_bytes_estimated))
    else:
        activation_bytes = act_no_ckpt

    backend_workspace_bytes_estimated = int(batch_size * context_length * width * act_elem_bytes * attention_note_factor)
    static_floor = parameter_bytes + gradient_bytes + optimizer_state_bytes + master_weight_bytes + autocast_cast_bytes + grad_scaler_bytes
    cuda_runtime_overhead_bytes_estimated = max(256 * 1024 * 1024, int(0.10 * (static_floor + activation_bytes + backend_workspace_bytes_estimated)))
    reserved_memory_overhead_bytes_estimated = max(128 * 1024 * 1024, int(0.05 * (static_floor + activation_bytes)))

    estimated_runtime_gib = _gib(activation_bytes + attention_temp_workspace_bytes_estimated + backend_workspace_bytes_estimated + cuda_runtime_overhead_bytes_estimated + reserved_memory_overhead_bytes_estimated)
    static_training_floor_gib = _gib(static_floor)
    estimated_total_gib = _gib(static_floor + activation_bytes + attention_temp_workspace_bytes_estimated + backend_workspace_bytes_estimated + cuda_runtime_overhead_bytes_estimated + reserved_memory_overhead_bytes_estimated)
    legacy_total_gib = _gib(static_floor + activation_bytes)

    warnings = []
    if context_length >= 8192 and backend_selected in ("conventional", "math", "sdpa", "unknown"):
        warnings.append("attention_memory_scales_quadratically_with_sequence_length_for_materialized_attention")
    if backend_selected in ("sdpa", "flash", "efficient", "xformers") and not backend.effective_verified:
        warnings.append("attention_backend_runtime_dispatch_not_verified_conservative_materialized_estimate_used")
    if backend.requested in ("flash", "efficient", "xformers") and not backend.effective_verified:
        warnings.append("requested_efficient_attention_not_verified_no_memory_reduction_assumed")
    if n_routed_experts > 0:
        warnings.append("moe_memory_includes_all_routed_and_shared_expert_parameters_not_only_active_experts")
    if context_length >= 32000:
        warnings.append("context_length_not_validated_for_current_architecture")
    if batch_size * n_heads * context_length * context_length >= 10**12:
        warnings.append("configuration_likely_exceeds_single_gpu_memory_due_to_attention_scores")

    assumptions = (
        "THEORETICAL: parameter count from the instantiated model configuration's parameter_count() and exact tensor dimensions; all routed/shared expert weights are resident even when not active for a token.",
        "THEORETICAL: active_parameters describes per-token compute, not the amount of model weight memory required for a complete MoE model.",
        "THEORETICAL: conventional/materialized attention score tensors scale as batch*n_heads*seq^2 per layer when stored.",
        "ESTIMATED: params/grads/AdamW states remain FP32 in current trainer; autocast/mixed precision adds temporary cast copies and negligible scaler state.",
        "ESTIMATED: activation, attention temp/workspace, CUDA runtime and reserved-memory overheads are proxies, not measured peaks.",
        "ESTIMATED: flash/efficient/xformers reduced memory is NEVER assumed unless effective backend execution is verified; native model uses SDPA dispatch not forced to those kernels.",
        "NOT_MEASURED: no allocated/reserved/peak CUDA memory sampled by this estimator.",
    )
    strategies = (
        "reduce batch_size or sequence_length to cut quadratic attention memory",
        "use verified efficient attention backend (flash/xformers) only when runtime dispatch is proven",
        "enable gradient_checkpointing to trade compute for activation memory",
        "increase gradient_accumulation instead of microbatch size",
        "use distributed sharding/offload only after real multi-GPU validation",
        "run a short instrumented CUDA job to collect measured peak memory",
    )

    return ResourceEstimate(
        parameters=parameters,
        precision=precision,
        batch_size=batch_size,
        sequence_length=context_length,
        grad_accum_steps=grad_accum_steps,
        grad_checkpointing=bool(grad_checkpointing),
        attention_backend_requested=backend.requested,
        attention_backend_selected=backend.selected,
        attention_backend_effective=backend.effective,
        attention_backend_effective_verified=backend.effective_verified,
        n_heads=n_heads,
        head_dim=head_dim,
        parameter_bytes=parameter_bytes,
        gradient_bytes=gradient_bytes,
        optimizer_state_bytes=optimizer_state_bytes,
        master_weight_bytes=master_weight_bytes,
        autocast_cast_bytes=autocast_cast_bytes,
        grad_scaler_bytes=grad_scaler_bytes,
        activation_bytes_estimated=activation_bytes,
        activation_bytes_without_checkpointing_estimated=act_no_ckpt,
        attention_score_bytes_theoretical=attention_score_bytes_theoretical,
        attention_temp_workspace_bytes_estimated=attention_temp_workspace_bytes_estimated,
        backend_workspace_bytes_estimated=backend_workspace_bytes_estimated,
        cuda_runtime_overhead_bytes_estimated=cuda_runtime_overhead_bytes_estimated,
        reserved_memory_overhead_bytes_estimated=reserved_memory_overhead_bytes_estimated,
        static_training_floor_gib=static_training_floor_gib,
        estimated_runtime_gib=estimated_runtime_gib,
        estimated_total_gib=estimated_total_gib,
        fp32_weights_gib=_gib(parameter_bytes),
        fp32_gradients_gib=_gib(gradient_bytes),
        adamw_optimizer_state_gib=_gib(optimizer_state_bytes),
        fp32_adamw_training_floor_gib=_gib(parameter_bytes + gradient_bytes + optimizer_state_bytes),
        activation_estimate_gib=_gib(activation_bytes),
        total_estimate_gib=legacy_total_gib,
        fp16_weights_gib=_gib(parameters * 2),
        bf16_weights_gib=_gib(parameters * 2),
        mixed_precision_overhead_gib=_gib(mixed_precision_overhead_bytes),
        mixed_precision_training_floor_gib=_gib(parameter_bytes + gradient_bytes + optimizer_state_bytes + mixed_precision_overhead_bytes),
        inference_checkpoint_gib=_gib(parameter_bytes),
        training_checkpoint_gib=_gib(parameter_bytes + optimizer_state_bytes),
        recommended_strategies=strategies,
        assumptions=assumptions,
        warnings=tuple(warnings),
        backend_selection=backend.to_dict(),
    )


def estimate_for_config(config, batch_size: int = 1, precision: str = "fp32",
                        grad_accum_steps: int = 1, grad_checkpointing: bool = False,
                        attention_backend: str = "sdpa", device: str = "cpu",
                        strict_backend: bool = False) -> ResourceEstimate:
    config.validate()
    return estimate_decoder_resources(
        vocab_size=config.vocab_size,
        context_length=config.context_length,
        layers=config.n_layers,
        width=config.d_model,
        ff_width=config.d_ff,
        n_heads=config.n_heads,
        batch_size=batch_size,
        precision=precision,
        grad_accum_steps=grad_accum_steps,
        grad_checkpointing=grad_checkpointing,
        attention_backend=attention_backend,
        device=device,
        strict_backend=strict_backend,
        n_kv_heads=config.effective_n_kv_heads,
        norm_type=config.norm_type,
        mlp_type=config.mlp_type,
        position_encoding=config.position_encoding,
        tie_embeddings=config.tie_embeddings,
        max_context_length=config.effective_max_context_length,
        n_routed_experts=getattr(config, "n_routed_experts", 0),
        n_shared_experts=getattr(config, "n_shared_experts", 0),
        n_activated_experts=getattr(config, "n_activated_experts", 0),
        moe_router_bias=getattr(config, "moe_router_bias", False),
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
        "memory_source": "UNSPECIFIED_INPUTS",
        "measurement_state": "UNKNOWN",
        "note": "Compares estimated requirement to provided input values; caller must classify input provenance (MEASURED via runtime API vs USER_SUPPLIED/PROVIDED).",
        "warnings": list(estimate.warnings),
        "attention_backend": estimate.backend_selection,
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
