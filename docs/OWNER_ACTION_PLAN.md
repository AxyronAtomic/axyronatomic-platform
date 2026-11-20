# OWNER ACTION PLAN — AXYRON ATOMIC

**Current source of truth:** Documento Maestro del Proyecto, README.md, ROADMAP.md and docs/PROJECT_PROGRESS.md.

This document supersedes the previous action-plan snapshot. Current provider, model and authorization decisions are defined by the canonical project documents and the live source-authorization registry.

## Decisions already established

- Official repository: AxyronAtomic/axyronatomic-platform, branch master.
- Model: AXYRONATOMIC-v1.0-APEX-AEE, trained from scratch with random initialization.
- AEE: ten existing engines plus the thirty-worker architecture.
- GPU: GPU.ai exclusively for the first native-model training.
- GPU spending: no fixed cumulative cap; spending is limited by funds actually available and applicable authorization.
- Hugging Face: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE, private.
- Data preparation: the six approved sources in the current authorization registry, with their exact source-specific conditions and snapshots.
- Training, evaluation and publication are separate authorization gates.
- Continue development and verification without repeatedly asking the owner to rerun checks already completed.

## Actions requiring owner involvement when ready

- Verify GPU.ai account, hardware, tariff, persistent storage, available funds and connection details before provisioning.
- Provide the separate authorization required for real training execution.
- Authorize evaluation and publication independently.
- Verify QvaPay contractual/payment details before real billing.
- Approve hosting, production deployment, DNS and migrations separately.

Development agents should continue implementation, documentation and available local/CI validation without waiting for unrelated owner actions. Do not spend, deploy, train, evaluate or publish without the relevant authorization.
