# AXYRON ATOMIC GPU BRIDGE — current alignment

**Current provider:** GPU.ai exclusively for the first training.  
**GPU spending:** no fixed cumulative USD 25 cap; authorized spending may continue up to the funds actually available, after live balance and full-charge verification.  
**Current operational state:** preparation only unless a dated, verifiable execution record says otherwise.

The GPU Bridge is a governed boundary between the platform/AEE and externally provisioned training compute. It must not be treated as permission to create paid resources or execute training.

## Current invariants

- Provider allowlist for the first training contains GPU.ai only.
- Native-model training provider selection is GPU.ai only; provider details and training execution live in the private model repository.
- No provider credentials or secrets in Git, logs or notebook output.
- No instance, deposit, volume or GPU spend without the applicable explicit authorization.
- No fixed cumulative GPU spending cap exists. Verify the available funds and all provider charges before provisioning. Training, formal evaluation and publication remain separate authorization gates.
- Training execution, evaluation and Hugging Face publication have independent approvals.
- Worker identities cannot grant themselves permissions or bypass owner approval.
- Checkpoints require persistent storage, hashes, lineage and verified recovery.

The GPU Bridge packages retained here are platform integration components, not the native model training implementation. Native-model training code and its runbook live in the private model repository. See root GPU_PROVIDERS.md and docs/PRODUCTION_GATES.md for current platform policy.
