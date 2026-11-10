"""Conservative, non-executing recovery planner for AXYRON ATOMIC.

This module classifies persisted experiment states and produces recommendations.
It never restarts training, mutates the registry, changes champion state, or
performs rollback. Every recommended action requires separate operator review.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum

from .experiment import ExperimentRecord, ExperimentState


class CheckpointStatus(str, Enum):
    VALID = "valid"
    MISSING = "missing"
    CORRUPT = "corrupt"
    UNKNOWN = "unknown"
    NOT_APPLICABLE = "not_applicable"


class RecoveryAction(str, Enum):
    WAIT_FOR_OPERATOR_APPROVAL = "wait_for_operator_approval"
    RESUME_FROM_VERIFIED_CHECKPOINT = "resume_from_verified_checkpoint"
    QUARANTINE_AND_REQUIRE_OPERATOR = "quarantine_and_require_operator"
    REQUIRE_MANUAL_RECOVERY_ASSESSMENT = "require_manual_recovery_assessment"
    CONTINUE_TO_EVALUATION_REVIEW = "continue_to_evaluation_review"
    REVIEW_PROMOTION_ELIGIBILITY = "review_promotion_eligibility"
    NO_ACTION_TERMINAL_STATE = "no_action_terminal_state"


@dataclass(frozen=True)
class RecoveryPlan:
    experiment_id: str
    observed_state: ExperimentState
    observed_revision: int
    checkpoint_status: CheckpointStatus
    action: RecoveryAction
    requires_operator_approval: bool
    reason_code: str
    execution_permitted: bool = False


def plan_recovery(
    record: ExperimentRecord,
    *,
    checkpoint_status: CheckpointStatus = CheckpointStatus.NOT_APPLICABLE,
    execution_is_confirmed_interrupted: bool = False,
) -> RecoveryPlan:
    """Return a conservative recovery recommendation without changing state.

    A RUNNING record alone does not prove a crash: callers must independently
    establish that its worker is no longer active before resume is considered.
    """
    record.validate()
    if not isinstance(checkpoint_status, CheckpointStatus):
        raise ValueError("invalid_checkpoint_status")

    state = record.state
    action = RecoveryAction.REQUIRE_MANUAL_RECOVERY_ASSESSMENT
    reason = "state_requires_manual_assessment"

    if state is ExperimentState.PROPOSED:
        action, reason = RecoveryAction.WAIT_FOR_OPERATOR_APPROVAL, "proposal_not_approved"
    elif state is ExperimentState.APPROVED:
        action, reason = RecoveryAction.WAIT_FOR_OPERATOR_APPROVAL, "execution_grant_not_present"
    elif state is ExperimentState.RUNNING:
        if execution_is_confirmed_interrupted is not True:
            action, reason = RecoveryAction.REQUIRE_MANUAL_RECOVERY_ASSESSMENT, "execution_not_confirmed_interrupted"
        elif checkpoint_status is CheckpointStatus.VALID:
            action, reason = RecoveryAction.RESUME_FROM_VERIFIED_CHECKPOINT, "verified_checkpoint_available"
        elif checkpoint_status in (CheckpointStatus.MISSING, CheckpointStatus.CORRUPT):
            action, reason = RecoveryAction.QUARANTINE_AND_REQUIRE_OPERATOR, "checkpoint_unavailable_or_corrupt"
        else:
            action, reason = RecoveryAction.REQUIRE_MANUAL_RECOVERY_ASSESSMENT, "checkpoint_integrity_unknown"
    elif state is ExperimentState.COMPLETED:
        action, reason = RecoveryAction.CONTINUE_TO_EVALUATION_REVIEW, "training_completed_evaluation_pending"
    elif state is ExperimentState.EVALUATED:
        action, reason = RecoveryAction.REVIEW_PROMOTION_ELIGIBILITY, "promotion_requires_independent_review"
    elif state in (
        ExperimentState.PROMOTED,
        ExperimentState.REJECTED,
        ExperimentState.FAILED,
        ExperimentState.CANCELLED,
    ):
        action, reason = RecoveryAction.NO_ACTION_TERMINAL_STATE, "terminal_state_is_not_automatically_reopened"

    return RecoveryPlan(
        experiment_id=record.experiment_id,
        observed_state=state,
        observed_revision=record.revision,
        checkpoint_status=checkpoint_status,
        action=action,
        requires_operator_approval=True,
        reason_code=reason,
        execution_permitted=False,
    )
