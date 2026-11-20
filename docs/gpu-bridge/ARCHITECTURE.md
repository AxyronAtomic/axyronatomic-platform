# GPU Bridge Architecture — current provider alignment

## Planes

- **Control plane**: admin/API coordination of workers, experiments, jobs, authorizations, protocol validation and audit. It must remain deployable independently of the temporary VPS.
- **Worker plane**: GPU.ai worker sessions for the native-model training path. Workers connect outbound through authenticated HTTPS polling and never receive arbitrary command execution.
- **Storage plane**: portable object-store interfaces for checkpoints, artifacts, results and manifests. Development mocks are not production storage validation.
- **Transport layer**: authenticated protocol envelopes over outbound HTTPS, with nonce/replay/freshness checks and explicit job authorization.
- **Provider adapters**: the native-model training allowlist is GPU.ai only. Keep local adapters for isolated development/tests; do not expose Colab, T4, OnlineGPU, Kaggle or RunPod as native-training routes.

## Separation (non-negotiable)

1. The GPU Bridge is the governed control/worker boundary for native-model training.
2. Commercial inference and unrelated platform workloads remain separate from native training and must not inherit GPU Bridge provider permissions.
3. The native-model training path uses GPU.ai only. Generic interfaces may remain where unrelated platform workloads demonstrably depend on them, but they must not be reachable as training-provider fallbacks.

## Portability rules

No VPS-absolute path dependencies in protocol/architecture, no fixed IP, no Docker-only assumptions, and no exclusive local-disk checkpoint authority. Keep interfaces for storage, database, transport, worker registry and job execution.

## Status labels

- `simulated`: local/mock tests or fixtures only.
- `prepared`: registered/configured, not connected.
- `connected`: control-plane communication observed in the current environment.
- `validated_real_session`: only after an explicitly authorized real GPU.ai worker session has been tested and recorded. No real session is claimed by this document.
