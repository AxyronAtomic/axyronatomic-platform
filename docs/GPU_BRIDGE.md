# AXYRON ATOMIC GPU BRIDGE — current alignment

**Current provider:** GPU.ai exclusively for the first native-model training.  
**GPU spending policy:** no fixed cumulative cap; spending is limited by funds actually available and applicable authorization.  
**Current operational state:** preparation only unless a dated, verifiable execution record says otherwise.

The GPU Bridge is a governed boundary between the platform/AEE and externally provisioned training compute. It must not be treated as permission to create paid resources or execute training.

## Current invariants

- Provider allowlist for the first native-model training contains GPU.ai only.
- No Colab, T4 or OnlineGPU route for the native-model training path.
- Preserve generic provider adapters used by unrelated platform workloads.
- No provider credentials or secrets in Git, logs or notebook output.
- No instance, deposit, volume or GPU spend without the applicable explicit authorization.
- Verify available funds, prices, metering and all additional charges before provisioning.
- Training execution, evaluation and Hugging Face publication have independent approvals.
- Worker identities cannot grant themselves permissions or bypass owner approval.
- Checkpoints require persistent storage, hashes, lineage and verified recovery.

Historical Phase 5/Colab references are retained only where needed to understand prior implementation history; they do not define the current native-model provider. See root GPU_PROVIDERS.md, docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md and docs/PRODUCTION_GATES.md for current policy.
