"""Deterministic, non-executing Core coordination kernel for AXYRON ATOMIC.

The core converts persisted experiment lifecycle state into an ordered work
queue. It never launches jobs, changes experiment state, accesses the network,
promotes checkpoints, or modifies model weights.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

from .experiment import ExperimentState
from .registry import ExperimentRegistry
from .dataset_candidate import DatasetCandidateRegistry, DatasetCandidateStatus


class CoreAction(str, Enum):
    OPERATOR_APPROVAL_REQUIRED = "operator_approval_required"
    EXECUTION_GRANT_REQUIRED = "execution_grant_required"
    EXECUTION_STATUS_REVIEW_REQUIRED = "execution_status_review_required"
    EVALUATION_REVIEW_REQUIRED = "evaluation_review_required"
    PROMOTION_REVIEW_REQUIRED = "promotion_review_required"
    NO_ACTION_TERMINAL = "no_action_terminal"
    DATASET_CANDIDATE_APPROVAL_REQUIRED = "dataset_candidate_approval_required"


@dataclass(frozen=True)
class CoreWorkItem:
    experiment_id: str
    state: ExperimentState
    revision: int
    action: CoreAction


@dataclass(frozen=True)
class CoreCandidateWorkItem:
    candidate_id: str
    status: DatasetCandidateStatus
    revision: int
    action: CoreAction


@dataclass(frozen=True)
class CorePlan:
    items: tuple[CoreWorkItem, ...]
    counts: tuple[tuple[str, int], ...]
    dataset_candidates: tuple[CoreCandidateWorkItem, ...] = ()
    execution_permitted: bool = False
    state_mutation_permitted: bool = False


_STATE_ACTION = {
    ExperimentState.PROPOSED: CoreAction.OPERATOR_APPROVAL_REQUIRED,
    ExperimentState.APPROVED: CoreAction.EXECUTION_GRANT_REQUIRED,
    ExperimentState.RUNNING: CoreAction.EXECUTION_STATUS_REVIEW_REQUIRED,
    ExperimentState.COMPLETED: CoreAction.EVALUATION_REVIEW_REQUIRED,
    ExperimentState.EVALUATED: CoreAction.PROMOTION_REVIEW_REQUIRED,
    ExperimentState.PROMOTED: CoreAction.NO_ACTION_TERMINAL,
    ExperimentState.REJECTED: CoreAction.NO_ACTION_TERMINAL,
    ExperimentState.FAILED: CoreAction.NO_ACTION_TERMINAL,
    ExperimentState.CANCELLED: CoreAction.NO_ACTION_TERMINAL,
}


class CoreOrchestrator:
    """Build a stable operator work queue from the local experiment registry.

    This is a coordination planner, not an autonomous worker. Every item is
    advisory; execution, evaluation and promotion remain separate explicit
    operations guarded by their own approval/evidence contracts.
    """

    def __init__(self, registry: ExperimentRegistry, *,
                 candidate_registry: DatasetCandidateRegistry | None = None):
        if not isinstance(registry, ExperimentRegistry):
            raise TypeError("core_requires_experiment_registry")
        if candidate_registry is not None and not isinstance(candidate_registry, DatasetCandidateRegistry):
            raise TypeError("core_candidate_registry_must_be_dataset_candidate_registry")
        self.registry = registry
        self.candidate_registry = candidate_registry

    def plan(self, *, limit: int = 100, offset: int = 0) -> CorePlan:
        """Return a deterministic page of work without changing persisted state."""
        records = self.registry.list(limit=limit, offset=offset)
        items = tuple(
            CoreWorkItem(
                experiment_id=record.experiment_id,
                state=record.state,
                revision=record.revision,
                action=_STATE_ACTION[record.state],
            )
            for record in sorted(records, key=lambda item: item.experiment_id)
        )
        candidates = ()
        if self.candidate_registry is not None:
            candidates = tuple(
                CoreCandidateWorkItem(
                    candidate_id=item.candidate_id,
                    status=item.status,
                    revision=item.revision,
                    action=CoreAction.DATASET_CANDIDATE_APPROVAL_REQUIRED,
                )
                for item in self.candidate_registry.list(
                    limit=limit, offset=offset, status=DatasetCandidateStatus.PENDING
                )
            )
        counts_by_action = {action.value: 0 for action in CoreAction}
        for item in items:
            counts_by_action[item.action.value] += 1
        counts_by_action[CoreAction.DATASET_CANDIDATE_APPROVAL_REQUIRED.value] += len(candidates)
        counts = tuple(
            (name, count)
            for name, count in sorted(counts_by_action.items())
            if count
        )
        return CorePlan(items=items, counts=counts, dataset_candidates=candidates)
