from __future__ import annotations
from dataclasses import dataclass, asdict
import hashlib, json, math, random

MODEL_NAME = "AxyronAtomic-v1.0-APEX-AEE"
ARCH = "transformer-decoder-only"

FORBIDDEN_VERSION_MARKERS = (
    "pretrain", "pre-train", "finetune", "fine-tune", "lora", "adapter",
    "distill", "qwen", "deepseek", "llama", "atomic-1.1", "atomic1.1",
)

POSITION_ENCODINGS = ("learned", "rope")
NORM_TYPES = ("layernorm", "rmsnorm")
MLP_TYPES = ("gelu", "swiglu")
ROPE_SCALING_TYPES = ("none", "linear", "ntk", "dynamic")


def stable_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_text(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


@dataclass
class AtomicModelConfig:
    """Native decoder configuration.

    Defaults preserve the original dense v1 behavior (learned absolute positions,
    LayerNorm, GELU MLP, multi-head attention, untied head, no MoE). New options
    (RoPE, RMSNorm, SwiGLU, GQA, tied embeddings, Mixture-of-Experts) are opt-in
    so existing dense checkpoints/configs remain compatible.
    """

    model_name: str = MODEL_NAME
    architecture: str = ARCH
    version: str = "0.1.0-native"
    vocab_size: int = 256
    context_length: int = 64
    n_layers: int = 2
    d_model: int = 32
    n_heads: int = 4
    d_ff: int = 64
    dropout: float = 0.0
    seed: int = 42
    init: str = "random"
    gradient_checkpointing_every_n_layers: int = 1
    gradient_checkpointing_last_n_layers: int = 0
    # --- Architecture v2/v3 (opt-in, defaults = dense v1 behavior) ---
    position_encoding: str = "learned"
    max_context_length: int = 0
    rope_theta: float = 10000.0
    rope_scaling_type: str = "none"
    rope_scaling_factor: float = 1.0
    norm_type: str = "layernorm"
    mlp_type: str = "gelu"
    n_kv_heads: int = 0
    tie_embeddings: bool = False
    init_std: float = 0.02
    # --- MoE (opt-in; 0 routed experts keeps dense FFN behavior) ---
    n_routed_experts: int = 0
    n_shared_experts: int = 0
    n_activated_experts: int = 0
    moe_router_aux_loss_coef: float = 0.01
    moe_router_z_loss_coef: float = 0.0
    moe_jitter_noise: float = 0.0
    moe_expert_capacity_factor: float = 0.0
    moe_normalize_expert_weights: bool = True
    moe_router_bias: bool = False

    # -- derived properties -------------------------------------------------
    @property
    def head_dim(self) -> int:
        return self.d_model // self.n_heads

    @property
    def effective_n_kv_heads(self) -> int:
        return self.n_heads if not self.n_kv_heads else self.n_kv_heads

    @property
    def effective_max_context_length(self) -> int:
        return self.max_context_length or self.context_length

    @property
    def uses_moe(self) -> bool:
        return int(getattr(self, "n_routed_experts", 0) or 0) > 0

    @property
    def total_experts_per_moe_layer(self) -> int:
        if not self.uses_moe:
            return 0
        return int(self.n_routed_experts) + int(getattr(self, "n_shared_experts", 0) or 0)

    @property
    def active_experts_per_token(self) -> int:
        if not self.uses_moe:
            return 0
        return int(self.n_activated_experts) + int(getattr(self, "n_shared_experts", 0) or 0)

    def moe_layer_count(self) -> int:
        return int(self.n_layers) if self.uses_moe else 0

    def validate(self) -> None:
        if self.model_name != MODEL_NAME:
            raise ValueError("invalid_native_model_name")
        if self.architecture != ARCH:
            raise ValueError("invalid_native_architecture")
        if self.init != "random":
            raise ValueError("init_must_be_random_for_native_model")
        every_n = int(getattr(self, "gradient_checkpointing_every_n_layers", 1) or 1)
        last_n = int(getattr(self, "gradient_checkpointing_last_n_layers", 0) or 0)
        if every_n < 1:
            raise ValueError("gradient_checkpointing_every_n_layers_must_be_positive")
        if last_n < 0:
            raise ValueError("gradient_checkpointing_last_n_layers_must_not_be_negative")
        version = str(self.version).lower()
        if any(marker in version for marker in FORBIDDEN_VERSION_MARKERS):
            raise ValueError("invalid_native_version_marker")
        integer_bounds = {
            "vocab_size": (1, 1_000_000),
            "context_length": (1, 125_000),
            "n_layers": (1, 256),
            "d_model": (1, 16_384),
            "n_heads": (1, 256),
            "d_ff": (1, 65_536),
        }
        for name, (minimum, maximum) in integer_bounds.items():
            value = getattr(self, name)
            if not isinstance(value, int) or isinstance(value, bool):
                raise ValueError(f"invalid_{name}")
            if value < minimum or value > maximum:
                raise ValueError(f"invalid_{name}")
        if not isinstance(self.seed, int) or isinstance(self.seed, bool) or not 0 <= self.seed <= 2**32 - 1:
            raise ValueError("invalid_seed")
        if not isinstance(self.dropout, (int, float)) or not math.isfinite(float(self.dropout)) or not 0.0 <= float(self.dropout) < 1.0:
            raise ValueError("invalid_dropout")
        if self.n_heads > self.d_model:
            raise ValueError("n_heads_must_not_exceed_d_model")
        if self.d_model % self.n_heads != 0:
            raise ValueError("d_model_must_be_divisible_by_n_heads")
        if self.d_ff < self.d_model:
            raise ValueError("d_ff_must_be_at_least_d_model")

        # --- v2/v3 architecture validation ---
        if self.position_encoding not in POSITION_ENCODINGS:
            raise ValueError("invalid_position_encoding")
        if self.norm_type not in NORM_TYPES:
            raise ValueError("invalid_norm_type")
        if self.mlp_type not in MLP_TYPES:
            raise ValueError("invalid_mlp_type")
        if not isinstance(self.tie_embeddings, bool):
            raise ValueError("invalid_tie_embeddings")
        if not isinstance(self.max_context_length, int) or isinstance(self.max_context_length, bool):
            raise ValueError("invalid_max_context_length")
        if self.max_context_length < 0 or self.max_context_length > 125_000:
            raise ValueError("invalid_max_context_length")
        if 0 < self.max_context_length < self.context_length:
            raise ValueError("max_context_length_must_be_at_least_context_length")
        if not isinstance(self.n_kv_heads, int) or isinstance(self.n_kv_heads, bool) or self.n_kv_heads < 0:
            raise ValueError("invalid_n_kv_heads")
        if self.n_kv_heads > self.n_heads:
            raise ValueError("n_kv_heads_must_not_exceed_n_heads")
        if self.n_kv_heads and self.n_heads % self.n_kv_heads != 0:
            raise ValueError("n_heads_must_be_divisible_by_n_kv_heads")
        if not isinstance(self.rope_theta, (int, float)) or isinstance(self.rope_theta, bool):
            raise ValueError("invalid_rope_theta")
        if not math.isfinite(float(self.rope_theta)) or float(self.rope_theta) <= 0.0:
            raise ValueError("invalid_rope_theta")
        if self.rope_scaling_type not in ROPE_SCALING_TYPES:
            raise ValueError("invalid_rope_scaling_type")
        if not isinstance(self.rope_scaling_factor, (int, float)) or isinstance(self.rope_scaling_factor, bool):
            raise ValueError("invalid_rope_scaling_factor")
        if not math.isfinite(float(self.rope_scaling_factor)) or float(self.rope_scaling_factor) <= 0.0:
            raise ValueError("invalid_rope_scaling_factor")
        if self.rope_scaling_type != "none" and self.position_encoding != "rope":
            raise ValueError("rope_scaling_requires_rope_position_encoding")
        if not isinstance(self.init_std, (int, float)) or isinstance(self.init_std, bool):
            raise ValueError("invalid_init_std")
        if not math.isfinite(float(self.init_std)) or float(self.init_std) <= 0.0:
            raise ValueError("invalid_init_std")
        if self.position_encoding == "rope" and self.head_dim % 2 != 0:
            raise ValueError("rope_requires_even_head_dim")

        # --- MoE validation ---
        for name in ("n_routed_experts", "n_shared_experts", "n_activated_experts"):
            value = getattr(self, name, 0)
            if not isinstance(value, int) or isinstance(value, bool) or value < 0 or value > 4096:
                raise ValueError(f"invalid_{name}")
        for name in ("moe_router_aux_loss_coef", "moe_router_z_loss_coef", "moe_jitter_noise"):
            value = getattr(self, name, 0.0)
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value)) or float(value) < 0.0:
                raise ValueError(f"invalid_{name}")
        value = getattr(self, "moe_expert_capacity_factor", 0.0)
        if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value)) or float(value) < 0.0:
            raise ValueError("invalid_moe_expert_capacity_factor")
        if not isinstance(getattr(self, "moe_normalize_expert_weights", True), bool):
            raise ValueError("invalid_moe_normalize_expert_weights")
        if not isinstance(getattr(self, "moe_router_bias", False), bool):
            raise ValueError("invalid_moe_router_bias")
        if self.n_routed_experts < 1:
            if self.n_activated_experts != 0 or self.n_shared_experts != 0:
                raise ValueError("dense_ffn_must_not_configure_moe_experts")
        else:
            if self.n_activated_experts < 1:
                raise ValueError("moe_requires_at_least_one_activated_expert")
            if self.n_activated_experts > self.n_routed_experts:
                raise ValueError("n_activated_experts_must_not_exceed_n_routed_experts")

    def config_hash(self) -> str:
        self.validate()
        return sha256_text(stable_json(asdict(self)))

    def to_dict(self) -> dict:
        self.validate()
        return asdict(self)

    @classmethod
    def from_dict(cls, payload: dict) -> "AtomicModelConfig":
        config = cls(**payload)
        config.validate()
        return config

    def set_seed(self) -> None:
        random.seed(self.seed)

    def _ffn_parameter_count(self) -> int:
        if self.mlp_type == "gelu":
            # Linear(d->f) + bias + GELU + Linear(f->d) + bias
            return (2 * self.d_model * self.d_ff) + self.d_ff + self.d_model
        # SwiGLU: gate(d->f) + up(d->f) + down(f->d), bias-free
        return 3 * self.d_model * self.d_ff

    def _block_parameter_count(self, *, active_only: bool = False) -> int:
        d = self.d_model
        k = self.effective_n_kv_heads
        head_dim = self.head_dim
        qkv = d * (self.n_heads * head_dim + 2 * k * head_dim)
        proj = d * d
        norm_cost = (2 * d) if self.norm_type == "layernorm" else d
        ffn = self._ffn_parameter_count()
        if not self.uses_moe:
            return qkv + proj + (2 * norm_cost) + ffn
        router = self.n_routed_experts * d
        if getattr(self, "moe_router_bias", False):
            router += self.n_routed_experts
        expert_count = (
            int(self.n_activated_experts) + int(self.n_shared_experts)
            if active_only else
            int(self.n_routed_experts) + int(self.n_shared_experts)
        )
        return qkv + proj + (2 * norm_cost) + router + (expert_count * ffn)

    # -- exact parameter accounting ----------------------------------------
    def parameter_count(self) -> int:
        """Exact total parameter count for the implemented architecture.

        Matches ``AtomicTorchDecoder.parameter_count()`` for every supported
        option combination; verified by unit tests against real modules.
        """
        self.validate()
        d = self.d_model
        v = self.vocab_size
        positions = 0 if self.position_encoding == "rope" else self.effective_max_context_length * d
        token_embedding = v * d
        final_norm = (2 * d) if self.norm_type == "layernorm" else d
        lm_head = 0 if self.tie_embeddings else v * d
        return token_embedding + positions + final_norm + (self.n_layers * self._block_parameter_count()) + lm_head

    def active_parameter_count(self) -> int:
        """Exact parameters touched by one token forward pass.

        For dense models this equals ``parameter_count()``. For MoE, routed
        experts not selected by the router are excluded; shared experts and the
        router are included. Embeddings, attention, norms and LM head are
        counted as active.
        """
        self.validate()
        d = self.d_model
        v = self.vocab_size
        positions = 0 if self.position_encoding == "rope" else self.effective_max_context_length * d
        token_embedding = v * d
        final_norm = (2 * d) if self.norm_type == "layernorm" else d
        lm_head = 0 if self.tie_embeddings else v * d
        return token_embedding + positions + final_norm + (self.n_layers * self._block_parameter_count(active_only=True)) + lm_head

    def parameter_accounting(self) -> dict:
        """Return total and active parameter counts with MoE details."""
        self.validate()
        total = self.parameter_count()
        active = self.active_parameter_count()
        return {
            "total_parameters": int(total),
            "active_parameters_per_token": int(active),
            "uses_moe": bool(self.uses_moe),
            "moe_layers": int(self.moe_layer_count()),
            "n_routed_experts": int(getattr(self, "n_routed_experts", 0) or 0),
            "n_shared_experts": int(getattr(self, "n_shared_experts", 0) or 0),
            "n_activated_experts": int(getattr(self, "n_activated_experts", 0) or 0),
            "total_experts_per_moe_layer": int(self.total_experts_per_moe_layer),
            "active_experts_per_token": int(self.active_experts_per_token),
        }
