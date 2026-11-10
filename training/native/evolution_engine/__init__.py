"""Identity and contracts for the AXYRON ATOMIC evolution system."""

from .identity import EVOLUTION_ENGINE_NAME, MODEL_ID, MODEL_NAME
from .experiment import (
    ExperimentRecord,
    ExperimentSpec,
    ExperimentState,
    experiment_record_to_dict,
    transition_experiment,
)
from .registry import (
    ExperimentAlreadyExistsError,
    ExperimentEvent,
    ExperimentNotFoundError,
    ExperimentRegistry,
    ExperimentRegistryError,
    ExperimentRegistrySchemaError,
    ExperimentRevisionConflictError,
)

__all__ = [
    "MODEL_NAME",
    "EVOLUTION_ENGINE_NAME",
    "MODEL_ID",
    "ExperimentRecord",
    "ExperimentSpec",
    "ExperimentState",
    "experiment_record_to_dict",
    "transition_experiment",
    "ExperimentRegistry",
    "ExperimentEvent",
    "ExperimentRegistryError",
    "ExperimentAlreadyExistsError",
    "ExperimentNotFoundError",
    "ExperimentRevisionConflictError",
    "ExperimentRegistrySchemaError",
]
