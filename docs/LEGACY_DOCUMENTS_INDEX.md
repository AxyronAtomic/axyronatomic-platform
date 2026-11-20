# Legacy documentation index

This index prevents dated or superseded records from being mistaken for current instructions. Historical files are retained for traceability; they do not override the project master specification.

## Current source of truth

- Root README.md — project identity and binding decisions.
- Root ROADMAP.md — complete project scope and delivery sequence.
- Root ARCHITECTURE.md — whole-system architecture.
- docs/PROJECT_PROGRESS.md — global progress across every project domain.
- docs/PRODUCTION_MASTER_PLAN.md — full delivery plan.
- docs/PRODUCTION_GATES.md — acceptance and independent authorization gates.
- GPU_PROVIDERS.md — GPU.ai exclusive-provider policy.
- docs/GPU_BRIDGE.md — shared platform GPU Bridge contracts and integration boundary.
- The private model repository AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE — canonical source for native-model code, corpus, tokenizer, training and model-specific documentation.

## Archived or historical records

The following records are retained only as historical evidence. Do not use their branch names, percentages, provider assumptions, model identities, authorization claims or dates as current:

- Legacy model-native and GPU-training paths were removed from this platform repository after migration/separation; do not recreate them here.
- docs/AXYRON_ATOMIC_2_AUDIT.md
- docs/MODEL_ACCESS_BLOCKER.md
- docs/PHASE0_AUDIT.md
- IMPLEMENTATION_PROGRESS.md
- PROJECT_STATUS.md
- docs/IMPLEMENTATION_PROGRESS.md
- docs/STATUS_FINAL.md
- docs/PRODUCTION_READINESS.md

## Conflict resolution

When two documents disagree, follow the current source-of-truth documents above and the owner's latest Documento Maestro. Do not resurrect superseded providers, model identities, branches, execution permissions or training dates. A historical audit may be cited as evidence of what was recorded at that time, never as the current project state.
