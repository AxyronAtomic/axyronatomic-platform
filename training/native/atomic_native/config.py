from __future__ import annotations
from dataclasses import dataclass, asdict
import hashlib, json, random

MODEL_NAME = "AXYRON-ATOMIC-2"
ARCH = "transformer-decoder-only"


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
        if self.init != "random_normal":
            raise ValueError("init_must_be_random_normal_for_native_model")
        if "pretrain" in self.version.lower() or "finetune" in self.version.lower():
            raise ValueError("invalid_native_version_marker")
        for k in ("vocab_size", "context_length", "n_layers", "d_model", "n_heads", "d_ff"):
            if int(getattr(self, k)) <= 0:
                raise ValueError(f"invalid_{k}")
        if not isinstance(self.seed, int) or self.seed < 0:
            raise ValueError("invalid_seed")
        if not isinstance(self.dropout, (int, float)) or not 0.0 <= self.dropout < 1.0:
            raise ValueError("invalid_dropout")
        if self.d_model % self.n_heads != 0:
            raise ValueError("d_model_must_be_divisible_by_n_heads")
        if self.context_length > 4096:
            raise ValueError("context_length_too_large_for_reference_impl")

    def config_hash(self) -> str:
        self.validate()
        return sha256_text(stable_json(asdict(self)))

    def set_seed(self) -> None:
        random.seed(self.seed)
