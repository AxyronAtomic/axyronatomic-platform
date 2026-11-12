"""Identity and controlled contracts for the AXYRON ATOMIC evolution system."""

from .identity import EVOLUTION_ENGINE_NAME, MODEL_ID, MODEL_NAME
from .dataset_candidate import (
    DatasetCandidate, DatasetCandidateError, DatasetCandidateEvent,
    DatasetCandidateNotFoundError, DatasetCandidateRegistry,
    DatasetCandidateRevisionConflictError, DatasetCandidateSourceError,
    DatasetCandidateStatus,
)
from .learning import (LearningEngine, LearningError, LearningNotFoundError, LearningProposal, LearningRevisionConflictError, LearningSourceError, LearningStatus)
from .evolution import EvolutionDecision, EvolutionEngine, EvolutionError, EvolutionEvidenceError
from .core import CoreAction, CoreOrchestrator, CorePlan, CoreWorkItem
from .experiment import (
    ExperimentRecord, ExperimentSpec, ExperimentState,
    experiment_record_to_dict, transition_experiment,
)
from .registry import (
    ExperimentAlreadyExistsError, ExperimentEvent, ExperimentNotFoundError,
    ExperimentRegistry, ExperimentRegistryError, ExperimentRegistrySchemaError,
    ExperimentRevisionConflictError,
)
from .evaluation import (
    ComparisonResult, EvaluationPolicy, MetricComparison, MetricRule,
    ValidationReport, compare_validation_reports,
)
from .champion import (
    ChampionEvent, ChampionNotFoundError, ChampionPromotionRejectedError,
    ChampionRecord, ChampionRegistry, ChampionRegistryError,
    ChampionRevisionConflictError,
)
from .evidence import (
    EvidenceClaims, EvidenceVerificationError, SignedEvidence,
    VerifiedEvidence, sign_evidence, verify_evidence,
)
from .memory import (
    MemoryEntry, MemoryErrorBase, MemoryEvent, MemoryNotFoundError,
    MemoryRevisionConflictError, MemorySchemaError, MemoryStatus, MemoryStore,
)
from .research import (
    ResearchError, ResearchNotFoundError, ResearchRecord,
    ResearchRegistry, ResearchRevisionConflictError, ResearchReview,
    ResearchRightsError,
)
from .recovery import (
    CheckpointStatus, RecoveryAction, RecoveryPlan, plan_recovery,
)
from .optimization import (
    OptimizationCampaign, OptimizationCandidate, OptimizationCandidateError,
    OptimizationEngine, OptimizationError, OptimizationMeasurement,
    OptimizationPolicy, OptimizationPolicyError, OptimizationTrial,
    RankedTrial,
)

__all__ = [
    "MODEL_NAME", "EVOLUTION_ENGINE_NAME", "MODEL_ID",
    "DatasetCandidate", "DatasetCandidateEvent", "DatasetCandidateStatus",
    "DatasetCandidateRegistry", "DatasetCandidateError",
    "DatasetCandidateNotFoundError", "DatasetCandidateRevisionConflictError",
    "DatasetCandidateSourceError",
    "LearningEngine", "LearningProposal", "LearningStatus", "LearningError",
    "LearningNotFoundError", "LearningRevisionConflictError", "LearningSourceError",
    "EvolutionEngine", "EvolutionDecision", "EvolutionError", "EvolutionEvidenceError",
    "CoreAction", "CoreOrchestrator", "CorePlan", "CoreWorkItem",
    "ExperimentRecord", "ExperimentSpec", "ExperimentState",
    "experiment_record_to_dict", "transition_experiment",
    "ExperimentRegistry", "ExperimentEvent", "ExperimentRegistryError",
    "ExperimentAlreadyExistsError", "ExperimentNotFoundError",
    "ExperimentRevisionConflictError", "ExperimentRegistrySchemaError",
    "MetricRule", "EvaluationPolicy", "ValidationReport",
    "MetricComparison", "ComparisonResult", "compare_validation_reports",
    "ChampionRegistry", "ChampionRecord", "ChampionEvent",
    "ChampionRegistryError", "ChampionNotFoundError",
    "ChampionRevisionConflictError", "ChampionPromotionRejectedError",
    "EvidenceClaims", "SignedEvidence", "VerifiedEvidence",
    "EvidenceVerificationError", "sign_evidence", "verify_evidence",
    "CheckpointStatus", "RecoveryAction", "RecoveryPlan", "plan_recovery",
    "OptimizationEngine", "OptimizationPolicy", "OptimizationCandidate",
    "OptimizationCampaign", "OptimizationTrial", "OptimizationMeasurement",
    "OptimizationError", "OptimizationPolicyError", "OptimizationCandidateError",
    "RankedTrial",
    "ResearchRegistry", "ResearchRecord", "ResearchReview", "ResearchError",
    "ResearchNotFoundError", "ResearchRevisionConflictError", "ResearchRightsError",
    "MemoryStore", "MemoryEntry", "MemoryEvent", "MemoryStatus",
    "MemoryErrorBase", "MemoryNotFoundError", "MemoryRevisionConflictError",
    "MemorySchemaError",
]
