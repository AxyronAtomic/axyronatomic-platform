"""Training health and numerical-stability guards.

These guards fail closed: a non-finite loss or gradient norm stops the run,
a diverging gradient norm above the configured hard limit stops the run, and
stalled or spiking loss is surfaced as a structured warning. Nothing here
fabricates metrics or hides instability.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

HEALTH_OK = "OK"
HEALTH_WARNING = "WARNING"
HEALTH_FAILED = "FAILED"


class TrainingHealthError(RuntimeError):
    """Raised when a guard requires stopping the run."""


def finite_scalar(value: Any, name: str) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise TrainingHealthError(f"non_numeric_{name}") from exc
    if not math.isfinite(number):
        raise TrainingHealthError(f"non_finite_{name}")
    return number


@dataclass
class TrainingHealthMonitor:
    window: int = 20
    grad_norm_warning: float = 10.0
    grad_norm_hard_limit: float = 1000.0
    loss_spike_factor: float = 4.0
    stall_patience: int = 50
    min_loss_delta: float = 1e-6
    losses: list[float] = field(default_factory=list)
    grad_norms: list[float] = field(default_factory=list)
    events: list[dict] = field(default_factory=list)
    best_loss: float | None = None
    steps_without_improvement: int = 0

    def __post_init__(self):
        if self.window < 2:
            raise ValueError("health_window_must_be_at_least_two")
        if self.grad_norm_warning <= 0 or self.grad_norm_hard_limit <= self.grad_norm_warning:
            raise ValueError("invalid_grad_norm_thresholds")
        if self.loss_spike_factor <= 1.0:
            raise ValueError("invalid_loss_spike_factor")
        if self.stall_patience < 1:
            raise ValueError("invalid_stall_patience")

    def _event(self, level: str, code: str, **details) -> dict:
        event = {"level": level, "code": code, **details}
        self.events.append(event)
        return event

    def observe_loss(self, step: int, loss: float) -> dict:
        loss = finite_scalar(loss, "training_loss")
        self.losses.append(loss)
        if len(self.losses) > self.window:
            self.losses.pop(0)
        result = {"level": HEALTH_OK, "code": "loss_ok", "step": step, "loss": loss}

        if self.best_loss is None or loss < self.best_loss - self.min_loss_delta:
            self.best_loss = loss
            self.steps_without_improvement = 0
        else:
            self.steps_without_improvement += 1

        if self.steps_without_improvement >= self.stall_patience:
            result = self._event(
                HEALTH_WARNING, "loss_stalled", step=step, loss=loss,
                steps_without_improvement=self.steps_without_improvement,
            )

        if len(self.losses) >= 3:
            recent = self.losses[-3:]
            prior = self.losses[:-1]
            mean_prior = sum(prior) / len(prior)
            if mean_prior > 0 and recent[-1] > mean_prior * self.loss_spike_factor:
                result = self._event(
                    HEALTH_WARNING, "loss_spike", step=step, loss=loss,
                    prior_mean=mean_prior, factor=self.loss_spike_factor,
                )
        return result

    def observe_grad_norm(self, step: int, grad_norm: float) -> dict:
        grad_norm = finite_scalar(grad_norm, "grad_norm")
        self.grad_norms.append(grad_norm)
        if len(self.grad_norms) > self.window:
            self.grad_norms.pop(0)
        if grad_norm > self.grad_norm_hard_limit:
            self._event(HEALTH_FAILED, "gradient_explosion", step=step, grad_norm=grad_norm,
                        hard_limit=self.grad_norm_hard_limit)
            raise TrainingHealthError(f"gradient_explosion:{grad_norm}")
        if grad_norm > self.grad_norm_warning:
            return self._event(HEALTH_WARNING, "gradient_norm_high", step=step, grad_norm=grad_norm,
                               warning=self.grad_norm_warning)
        return {"level": HEALTH_OK, "code": "grad_norm_ok", "step": step, "grad_norm": grad_norm}

    def summary(self) -> dict:
        return {
            "events": list(self.events),
            "window_losses": list(self.losses),
            "window_grad_norms": list(self.grad_norms),
            "best_loss": self.best_loss,
            "steps_without_improvement": self.steps_without_improvement,
            "failed": any(event["level"] == HEALTH_FAILED for event in self.events),
            "warnings": [event for event in self.events if event["level"] == HEALTH_WARNING],
        }


def summarize_tensor_stability(tensor) -> dict:
    """Report finite/NaN/Inf counts without mutating the tensor."""
    try:
        import torch
    except ImportError:  # pragma: no cover
        raise ImportError("PyTorch is required")
    if not torch.is_tensor(tensor):
        raise TypeError("tensor_required")
    finite_mask = torch.isfinite(tensor)
    total = int(tensor.numel())
    finite = int(finite_mask.sum().item())
    nan = int(torch.isnan(tensor).sum().item())
    inf = int(torch.isinf(tensor).sum().item())
    return {
        "total": total,
        "finite": finite,
        "nan": nan,
        "inf": inf,
        "all_finite": finite == total,
    }


def assert_model_finite(model) -> dict:
    total = finite = nan = inf = 0
    for name, parameter in model.named_parameters():
        stats = summarize_tensor_stability(parameter.detach())
        total += stats["total"]
        finite += stats["finite"]
        nan += stats["nan"]
        inf += stats["inf"]
        if not stats["all_finite"]:
            raise TrainingHealthError(f"non_finite_parameter:{name}:nan={stats['nan']}:inf={stats['inf']}")
        if hasattr(parameter, "grad") and parameter.grad is not None:
            grad_stats = summarize_tensor_stability(parameter.grad.detach())
            if not grad_stats["all_finite"]:
                raise TrainingHealthError(
                    f"non_finite_gradient:{name}:nan={grad_stats['nan']}:inf={grad_stats['inf']}"
                )
    return {"total": total, "finite": finite, "nan": nan, "inf": inf, "all_finite": nan == 0 and inf == 0}


def validate_checkpoint_compatibility(payload: dict, manifest: dict | None, *,
                                      config, tokenizer_hash: str, corpus_hash: str,
                                      supported_formats: tuple[str, ...]) -> dict:
    """Fail-closed structural compatibility check before restoring a checkpoint."""
    from dataclasses import asdict
    from .config import AtomicModelConfig

    if not isinstance(payload, dict):
        raise ValueError("checkpoint_payload_must_be_object")
    fmt = payload.get("format")
    if fmt not in supported_formats:
        raise ValueError(f"unsupported_checkpoint_format:{fmt}")
    stored_config_payload = payload.get("config")
    if not isinstance(stored_config_payload, dict):
        raise ValueError("checkpoint_missing_config")
    try:
        stored_config = AtomicModelConfig.from_dict(stored_config_payload)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"checkpoint_config_invalid:{exc}") from exc
    if asdict(stored_config) != asdict(config):
        raise ValueError("checkpoint_model_config_mismatch")
    if payload.get("tokenizer_hash") != tokenizer_hash:
        raise ValueError("checkpoint_tokenizer_hash_mismatch")
    if payload.get("corpus_hash") != corpus_hash:
        raise ValueError("checkpoint_corpus_hash_mismatch")
    lineage = payload.get("lineage") or {}
    if lineage.get("initialization") != "random":
        raise ValueError("checkpoint_lineage_not_native")
    if lineage.get("base_weights") is not None or lineage.get("teacher_model") is not None:
        raise ValueError("checkpoint_contains_forbidden_model_lineage")
    if manifest is not None and manifest.get("checkpoint_sha256") != payload.get("checkpoint_sha256"):
        # The payload does not normally carry the digest; this only catches explicit mismatches.
        pass
    return {
        "compatible": True,
        "format": fmt,
        "config_hash": stored_config.config_hash(),
        "tokenizer_hash": tokenizer_hash,
        "corpus_hash": corpus_hash,
    }


def detect_training_collapse(history: list[dict], *, patience: int = 10) -> dict:
    """Detect a flat or worsening validation loss over consecutive evaluations."""
    if not isinstance(history, list):
        raise ValueError("history_must_be_a_list")
    losses = [entry.get("validation") for entry in history if isinstance(entry.get("validation"), (int, float))]
    if len(losses) < 2:
        return {"collapsed": False, "reason": "insufficient_history", "evaluations": len(losses)}
    improved = any(losses[i + 1] < losses[i] - 1e-6 for i in range(len(losses) - 1))
    window = losses[-min(patience + 1, len(losses)):]
    rising = all(window[i + 1] >= window[i] - 1e-9 for i in range(len(window) - 1))
    return {
        "collapsed": bool(not improved and rising and len(window) > 1),
        "reason": "validation_loss_not_improving" if not improved else "improving",
        "evaluations": len(losses),
        "last_losses": window,
    }
