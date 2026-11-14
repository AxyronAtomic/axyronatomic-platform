# Phase 27 — GPU.ai provider integration status

Date: 2026-11-14

## Canonical decisions

- First-run GPU provider selected by the owner: **GPU.ai**.
- Provider identifier in the native training CLI: `gpuai`.
- The CLI no longer accepts the former `onlinegpu` provider identifier.
- Canonical Hugging Face destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- Visible model name: `AXYRON ATOMIC — Autonomous Evolution Engine`.

## Code changes in this block

- `train_cli.py`: defaults to `gpuai` and restricts the provider option to that identifier.
- `launch.py`: provider preflight accepts only `gpuai`, requires a GPU.ai host marker, CUDA visibility, and a persistent output location.
- `providers.py`: provider catalog now records GPU.ai as owner-selected while explicitly marking account, GPU inventory, SSH, persistent storage, billing tier, support, and authentication capabilities as unverified.
- `test_gpuai_provider_policy.py`: static tests cover the exclusive provider identifier, unverified capability state, and rejection of the legacy provider identifier.

## Important limitation

Selecting GPU.ai does not establish that a particular GPU, minimum billing unit, persistent volume, SSH workflow, payment method, or support channel is available to this account. These must be confirmed from current GPU.ai documentation and the user's account before any provisioning plan is treated as executable. No API integration is implemented. The provider planning helper is not evidence that GPU.ai supports its assumed SSH/volume shape.

## Safety status

- No provider account was accessed.
- No GPU was rented or provisioned.
- No deposit, payment, or API call occurred.
- No corpus was ingested and no tokenizer was trained.
- No model weights or checkpoints were created.
- The global execution shutdown remains required to stay disabled.
- Hugging Face publication remains blocked pending separate authorization.

## Progress

The previous Phase 27 preparation accounting remains **57%** overall: software/security scope 100%, data preparation 68%, operational readiness 0%, independent authorizations 0%. GPU.ai code selection is implementation progress, not proof of provider readiness. First production training remains **0%**.
