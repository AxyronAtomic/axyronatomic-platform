from __future__ import annotations
from dataclasses import dataclass, asdict
import hashlib, json, math, random

MODEL_NAME = "AXYRON ATOMIC — Autonomous Evolution Engine"
ARCH = "transformer-decoder-only"

FORBIDDEN_VERSION_MARKERS = (
    "pretrain", "pre-train", "finetune", "fine-tune", "lora", "adapter",
    "distill", "qwen", "deepseek", "llama", "atomic-1.1", "atomic1.1",
)


def stable_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_text(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


@dataclass
class AtomicModelConfig:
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
    init: str = "random_normal"

    def validate(self) -> None:
        if self.model_name != MODEL_NAME:
            raise ValueError("invalid_native_model_name")
        if self.architecture != ARCH:
            raise ValueError("invalid_native_architecture")
        if self.init != "random_normal":
            raise ValueError("init_must_be_random_normal_for_native_model")
        version = str(self.version).lower()
        if any(marker in version for marker in FORBIDDEN_VERSION_MARKERS):
            raise ValueError("invalid_native_version_marker")
        integer_bounds = {
            "vocab_size": (1, 1_000_000),
            "context_length": (1, 32_768),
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
