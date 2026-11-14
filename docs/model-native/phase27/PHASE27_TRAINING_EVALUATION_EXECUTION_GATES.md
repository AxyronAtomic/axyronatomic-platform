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

- Global execution: disabled.
- Per-source ingestion, tokenizer, training, evaluation, and publication permissions remain false.
- The first training date remains no earlier than 2026-12-01 and still requires independent owner authorization.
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

These are entrypoint restrictions, not claims that every internal Python function is impossible to call directly. The production execution path remains the native `train_cli`, which now requires both the date/budget/owner-reference gate and the independent per-source training authorization gate.
