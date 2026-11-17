# AXYRON ATOMIC GPU BRIDGE — current alignment

**Current provider:** GPU.ai exclusively for the first training.  
**Maximum GPU budget:** 25 USD total.  
**Current operational state:** preparation only unless a dated, verifiable execution record says otherwise.

The GPU Bridge is a governed boundary between the platform/AEE and externally provisioned training compute. It must not be treated as permission to create paid resources or execute training.

## Current invariants

- Provider allowlist for the first training contains GPU.ai only.
- No Colab, T4, OnlineGPU or RTX A4000 route.
- No provider credentials or secrets in Git, logs or notebook output.
- No instance, deposit, volume or GPU spend without the applicable explicit authorization.
- Budget ceiling is 25 USD total; do not exceed it.
- Training execution, evaluation and Hugging Face publication have independent approvals.
- Worker identities cannot grant themselves permissions or bypass owner approval.
- Checkpoints require persistent storage, hashes, lineage and verified recovery.

Older Phase 5/Colab references in this document are superseded. See root GPU_PROVIDERS.md, docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md and docs/PRODUCTION_GATES.md for current policy.
