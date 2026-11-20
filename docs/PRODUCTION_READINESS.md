# PRODUCTION READINESS — AXYRON ATOMIC

**Current status:** no complete production launch is claimed. This file replaces the 2026-11-09 snapshot; its historical infrastructure figures must not be treated as current project-wide status.

Use these canonical sources:
- Root README.md and ROADMAP.md for project scope.
- Root ARCHITECTURE.md for system boundaries.
- docs/PROJECT_PROGRESS.md for global progress and evidence.
- docs/PRODUCTION_GATES.md for acceptance criteria and approvals.
- docs/PRODUCTION_MASTER_PLAN.md for the full delivery plan.

The project includes the foundation model, AEE, thirty-worker layer, SaaS, backend/API, data, infrastructure, security, commercial systems, IP, operations and integration. The native-model runtime, corpus, tokenizer, training and model-specific documentation are maintained in the separate private repository `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`; this repository retains platform integration contracts.

GPU.ai is the only provider for the first training. There is no fixed cumulative GPU spending cap; spending is authorized up to the funds actually available, which must be verified live before provisioning. Training, evaluation and publication require independent approvals. A local test, mock or prototype does not establish production readiness.
