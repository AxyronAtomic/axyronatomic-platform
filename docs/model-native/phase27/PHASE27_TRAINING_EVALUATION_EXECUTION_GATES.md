# Phase 27 — Independent execution gates for training and evaluation

Date: 2026-11-14

## Changes committed

- `17e9db907e0ed75e3157fbcc59063467a4f58937`
  - The native training CLI now requires a separate per-source `training` execution grant from the owner authorization status file immediately before entering the weight-update/checkpoint path.
  - Source identifiers are resolved from the train split using `source_id` first, with the legacy `source` field as fallback.
  - Missing, malformed, revoked, unregistered, or unapproved source state blocks execution.
- `4b8f635e6afc22dc3809438515bf6db5851c0a7d`
  - An explicit top-level `execution_allowed: false` now overrides every per-source operation grant.
- `e473db121161e7a0d6fa77920fac32bf5fa4394b`
  - The canonical owner authorization status now explicitly records top-level `execution_allowed: false`.
- `7566e7b5ced7f3498f59e99780f6dacb612719d3`
  - Added a regression test proving global shutdown overrides a fully populated per-source grant.
- `5f343298c7947d193134f3d814fa270f889c19cb`
  - Evaluation CLI now requires an independent per-source `evaluation` grant before loading model/tokenizer artifacts or reading evaluation splits. This includes access to the reserved test split.

## Current enforced state

- Global operation execution flag: enabled for explicitly authorized operations.
- Per-source ingestion, tokenizer and first-training grants: enabled only for CISA KEV and GSM8K train.
- Official evaluation, publication and deployment: remain unauthorized.
- The owner has now explicitly authorized the first real training run from scratch, limited to approved source scopes. Training remains subject to corpus, tokenizer, registry, hardware, budget and security gates.
- No corpus ingestion, tokenizer generation, training, checkpoint creation, evaluation, GPU use, or Hugging Face publication was performed.

## Verification status

These changes were committed directly to `master`; `main` was fast-forwarded safely and is synchronized with `master`.

The VPS test suite has not been run for this batch. The added regression test is committed but must be executed in the user's VPS environment before claiming test success.

## Remaining work

- Inspect remaining public/low-level training and checkpoint entrypoints for paths that could bypass the protected CLI.
- Inspect any release/publication integration outside `training/native/atomic_native`; no native Hugging Face uploader was found in the inspected training package.
- Continue preserving the global execution shutdown and all independent authorization boundaries.


## Legacy execution entrypoints closed

Additional review found older command-line paths that could create experimental weights/checkpoints outside the protected production CLI. They are now blocked:

- `76de862da1e25cbb45ef3fd95c1e710781a6fa80`: legacy `atomic-native` CLI refuses tokenizer training, tiny-model training, and resume-training commands. Non-training manifest and checkpoint-inspection commands remain available.
- `41ba3b521710e185689289f6d5897cf19f19c22e`: direct `atomic-native-torch` training execution is disabled; its preflight-only path remains available.
- `55b8ce47520ed30a6e793665a1c857b20334606a`: the legacy synthetic-fixture first-training runner refuses `--execute`; preflight remains available.

These are entrypoint restrictions, not claims that every internal Python function is impossible to call directly. The production execution path remains the native `train_cli`, which now requires the budget/owner-reference gate and the independent per-source training authorization gate.


## Checkpoint artifact path hardening — 2026-11-14

- `c3a8ce57e2a073770f590de27086be25fd1ed039`
  - Legacy checkpoint paths are now accepted only when both payload and sidecar manifest are regular files.
  - Missing artifacts, directories, and symlinked payload/manifest paths fail closed before checkpoint content is read.
  - Immutable generation checkpoints retain their existing constrained relative-pointer and regular-file checks.
- `1d0db5597570afd56f33084f212709b9030cd0b4`
  - Added regression coverage for valid legacy regular files, symlinked payloads, symlinked manifests, directory payloads, and missing manifests.

This change hardens checkpoint path resolution only. It does not add a signing key or claim cryptographic authenticity; current checkpoint authenticity remains unverified because no signing key is configured.

## Current remaining boundary

- The supported production CLI is protected by budget/reference checks plus per-source training authorization and the global shutdown.
- Low-level Python training/checkpoint functions remain library interfaces used by isolated unit tests and internal code. They are not an authorization boundary against a caller with arbitrary Python execution in the repository environment. Their intended test/production separation remains an item for the next hardening block.
- No Hugging Face uploader was found in the inspected native training package. Publication must remain disabled until a dedicated publisher enforces the global and per-source publication gates and validates the exact release artifacts.
- No test has been executed in the VPS for these latest commits.


## Global execution permission is now fail-closed — 2026-11-14

- `ea2acf1c6f575b9c9f74299c6d8970d484db1476`
  - Sensitive operation gates now require `execution_allowed` to be the literal boolean `true`.
  - Explicit `false`, missing values, strings, numbers, and other malformed values block every sensitive operation before per-source grants are considered.
  - A per-source grant can no longer implicitly activate execution when the global control is absent.
- `2209963be9cfa8a0119b4f48c95e36454448bdb3`
  - Authorization fixtures now explicitly declare global enablement only in isolated tests that exercise a successful gate.
  - Added a regression test proving that a missing global permission blocks even when a source has an otherwise complete operation grant.

The canonical owner authorization file remains globally disabled. This code change does not grant permission, change the production authorization record, or execute any operation.


## Offline Hugging Face publication gate added — 2026-11-14

- `ff580e16b346217bda04bbc23b3ee28d43c5df6a`
  - Adds `atomic_native.publication_gate.evaluate_publication_gate`.
  - Requires the exact existing destination `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
  - Requires a non-empty source list and the independent `publication` operation grant for every source, in addition to the global execution flag.
  - Validates an artifact manifest, confines relative artifact paths to the supplied artifact root, rejects symlinks/non-regular files/path traversal, and verifies SHA-256 digests.
  - The gate is deliberately offline: it does not import `huggingface_hub`, access credentials, make network requests, or upload artifacts.
- `6bd5aa8671aaa7f527998552c27580188a8fde5d`
  - Adds tests for disabled global execution, an offline valid fixture, wrong destination, artifact tampering, path traversal, and symlink rejection.

The tests use temporary fixture bytes only; no model weights, corpus, tokenizer, checkpoints, credentials, or publication payloads were created. A passing offline fixture test is not publication authorization. The canonical owner authorization record remains `execution_allowed: false`; publication remains blocked.
