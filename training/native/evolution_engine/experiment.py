"""Deterministic, approval-gated experiment contracts for AXYRON ATOMIC.

This module defines experiment identity and legal lifecycle transitions only.
It does not launch training, schedule compute, or access external services.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, replace
from enum import Enum
import hashlib
import json
import re
from typing import Any, Mapping
from types import MappingProxyType

from .identity import MODEL_NAME

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_GIT_SHA_RE = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")


class ExperimentState(str, Enum):
    PROPOSED = "proposed"
    APPROVED = "approved"
    RUNNING = "running"
    COMPLETED = "completed"
    EVALUATED = "evaluated"
    PROMOTED = "promoted"
    REJECTED = "rejected"
    FAILED = "failed"
    CANCELLED = "cancelled"


_TERMINAL_STATES = {
    ExperimentState.PROMOTED,
    ExperimentState.REJECTED,
    ExperimentState.FAILED,
    ExperimentState.CANCELLED,
}
_ALLOWED_TRANSITIONS = {
    ExperimentState.PROPOSED: {ExperimentState.APPROVED, ExperimentState.REJECTED, ExperimentState.CANCELLED},
    ExperimentState.APPROVED: {ExperimentState.RUNNING, ExperimentState.CANCELLED},
    ExperimentState.RUNNING: {ExperimentState.COMPLETED, ExperimentState.FAILED, ExperimentState.CANCELLED},
    ExperimentState.COMPLETED: {ExperimentState.EVALUATED, ExperimentState.FAILED},
    ExperimentState.EVALUATED: {ExperimentState.PROMOTED, ExperimentState.REJECTED},
}


def _canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def _freeze_json(value: Any) -> Any:
    if isinstance(value, dict):
        return MappingProxyType({key: _freeze_json(item) for key, item in value.items()})
    if isinstance(value, list):
        return tuple(_freeze_json(item) for item in value)
    return value


def _thaw_json(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {key: _thaw_json(item) for key, item in value.items()}
    if isinstance(value, tuple):
        return [_thaw_json(item) for item in value]
    return value


def _require_sha256(value: str, field: str) -> None:
    if not isinstance(value, str) or not _SHA256_RE.fullmatch(value):
        raise ValueError(f"{field}_must_be_lowercase_sha256")


@dataclass(frozen=True)
class ExperimentSpec:
    """Immutable inputs that determine one reproducible native experiment."""

    source_commit: str
    config: dict[str, Any]
    seed: int
    corpus_sha256: str
    tokenizer_sha256: str
    parent_checkpoint_sha256: str | None = None
    model_name: str = MODEL_NAME
    training_splits: tuple[str, ...] = ("train",)
    selection_splits: tuple[str, ...] = ("validation",)

    def __post_init__(self) -> None:
        if not isinstance(self.config, dict):
            raise ValueError("experiment_config_must_be_nonempty_object")
        try:
            normalized = json.loads(_canonical_json(self.config))
        except (TypeError, ValueError) as exc:
            raise ValueError("experiment_config_must_be_finite_json") from exc
        object.__setattr__(self, "config", _freeze_json(normalized))

    def validate(self) -> None:
        if self.model_name != MODEL_NAME:
            raise ValueError("invalid_experiment_model_name")
        if not isinstance(self.source_commit, str) or not _GIT_SHA_RE.fullmatch(self.source_commit):
            raise ValueError("source_commit_must_be_full_git_sha")
        if not isinstance(self.config, Mapping) or not self.config:
            raise ValueError("experiment_config_must_be_nonempty_object")
        try:
            _canonical_json(_thaw_json(self.config))
        except (TypeError, ValueError) as exc:
            raise ValueError("experiment_config_must_be_finite_json") from exc
        if not isinstance(self.seed, int) or isinstance(self.seed, bool) or not 0 <= self.seed <= 2**32 - 1:
            raise ValueError("invalid_experiment_seed")
        _require_sha256(self.corpus_sha256, "corpus_sha256")
        _require_sha256(self.tokenizer_sha256, "tokenizer_sha256")
        if self.parent_checkpoint_sha256 is not None:
            _require_sha256(self.parent_checkpoint_sha256, "parent_checkpoint_sha256")
        if self.training_splits != ("train",):
            raise ValueError("training_must_use_train_split_only")
        if self.selection_splits != ("validation",):
            raise ValueError("candidate_selection_must_use_validation_only")
        if set(self.training_splits) & set(self.selection_splits):
            raise ValueError("training_and_selection_splits_must_be_disjoint")

    def identity_payload(self) -> dict[str, Any]:
        self.validate()
        return {
            "model_name": self.model_name,
            "source_commit": self.source_commit,
            "config": _thaw_json(self.config),
            "seed": self.seed,
            "corpus_sha256": self.corpus_sha256,
            "tokenizer_sha256": self.tokenizer_sha256,
            "parent_checkpoint_sha256": self.parent_checkpoint_sha256,
            "training_splits": list(self.training_splits),
            "selection_splits": list(self.selection_splits),
        }

    def experiment_id(self) -> str:
        return hashlib.sha256(_canonical_json(self.identity_payload()).encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class ExperimentRecord:
    spec: ExperimentSpec
    state: ExperimentState = ExperimentState.PROPOSED
    revision: int = 0
    decision_log: tuple[str, ...] = ()
    evidence_sha256: tuple[str, ...] = ()

    def validate(self) -> None:
        self.spec.validate()
        if not isinstance(self.state, ExperimentState):
            raise ValueError("invalid_experiment_state")
        if not isinstance(self.revision, int) or isinstance(self.revision, bool) or self.revision < 0:
            raise ValueError("invalid_experiment_revision")
        if not isinstance(self.decision_log, tuple) or any(not isinstance(item, str) or not item.strip() for item in self.decision_log):
            raise ValueError("invalid_experiment_decision_log")
        if not isinstance(self.evidence_sha256, tuple):
            raise ValueError("invalid_experiment_evidence_log")
        for digest in self.evidence_sha256:
            _require_sha256(digest, "evidence_sha256")

    @property
    def experiment_id(self) -> str:
        return self.spec.experiment_id()


def transition_experiment(
    record: ExperimentRecord,
    target: ExperimentState,
    *,
    reason: str,
    operator_execution_grant: bool = False,
    evidence_sha256: str | None = None,
) -> ExperimentRecord:
    """Return a new record after a legal, auditable lifecycle transition.

    Entering RUNNING always requires a separate explicit execution grant,
    even when the record was previously moved to APPROVED.
    """
    record.validate()
    if not isinstance(target, ExperimentState):
        raise ValueError("invalid_target_experiment_state")
    if not isinstance(reason, str) or not reason.strip():
        raise ValueError("transition_reason_required")
    if record.state in _TERMINAL_STATES:
        raise ValueError("terminal_experiment_state_is_immutable")
    if target not in _ALLOWED_TRANSITIONS.get(record.state, set()):
        raise ValueError(f"illegal_experiment_transition:{record.state.value}->{target.value}")
    if target == ExperimentState.RUNNING and operator_execution_grant is not True:
        raise PermissionError("explicit_operator_execution_grant_required")
    if target != ExperimentState.RUNNING and operator_execution_grant:
        raise ValueError("execution_grant_only_valid_when_starting_run")
    evidence_required_states = {ExperimentState.COMPLETED, ExperimentState.EVALUATED, ExperimentState.PROMOTED}
    if target in evidence_required_states:
        _require_sha256(evidence_sha256, "transition_evidence_sha256")
    elif evidence_sha256 is not None:
        _require_sha256(evidence_sha256, "transition_evidence_sha256")
    updated = replace(
        record,
        state=target,
        revision=record.revision + 1,
        decision_log=record.decision_log + (reason.strip(),),
        evidence_sha256=record.evidence_sha256 + ((evidence_sha256,) if evidence_sha256 is not None else ()),
    )
    updated.validate()
    return updated


def experiment_record_to_dict(record: ExperimentRecord) -> dict[str, Any]:
    record.validate()
    return {
        "experiment_id": record.experiment_id,
        "spec": record.spec.identity_payload(),
        "state": record.state.value,
        "revision": record.revision,
        "decision_log": list(record.decision_log),
        "evidence_sha256": list(record.evidence_sha256),
    }
