# GPU Bridge Architecture (Portable, Phase 2)

## Planes
- **Control plane**: admin/API coordination of workers, experiments, jobs, authorizations, protocol validation, audit. Must be deployable outside current VPS (cloud/container/serverless-compatible app layer). No fixed IP dependency.
- **Worker plane**: external ephemeral GPU workers using the authorized provider integration; native-model first training is GPU.ai-only and its execution plan lives in the private model repository. Connect outbound via HTTPS polling; never receive arbitrary command execution.
- **Storage plane**: portable object-store interface for checkpoints/artifacts/results/manifests (`packages/gpu-bridge/src/storage/objects.ts`). Dev uses in-memory/mock; production target is cloud object storage adapter (not VPS-only disk).
- **Transport layer**: authenticated protocol envelopes over HTTPS outbound from worker (`/api/gpu-bridge/worker/*`), nonce/replay/freshness checks, explicit job authorization.
- **Provider adapters**: normalize hardware/capabilities behind a provider-neutral worker contract; do not encode obsolete provider assumptions in the platform architecture.

## Separation (non-negotiable)
1. Commercial platform inference (separate from native-model training).
2. Commercial inference provider selection is independent and must be explicitly authorized/configured.
3. GPU Bridge training experiments/workers. No shared commercial queues, states, budgets, or browser model exposure.

## Portability rules
No VPS-absolute path dependencies in protocol/architecture, no fixed IP, no Docker-only assumptions, no exclusive local-disk checkpoint authority. Interfaces/adapters required for storage, DB, transport, worker registry, job execution.

## Status labels
- `simulated`: local/mock tests/fixtures only.
- `prepared`: registered/configured, not connected.
- `connected`: control-plane communication observed in current environment.
- `validated_real_session`: only after an explicitly authorized real GPU worker session has been tested and recorded. **Currently not claimed.**
