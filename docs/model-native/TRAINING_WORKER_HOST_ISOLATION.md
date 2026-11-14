# Host isolation boundary for the native training worker

Status: static deployment template only; not installed, enabled, or executed.
This document does not authorize corpus ingestion, tokenizer creation, training,
GPU provisioning, spending, checkpoint publication, or Hugging Face upload.

## Required host boundary

1. Create a dedicated, non-login `axyron-trainer` OS account. It must not own
   source code, grant files, public keys, source snapshots, manifest, tokenizer,
   registry, authorization state, or model configuration.
2. Keep the worker code and Python environment in a root-owned tree. Directories
   must not be writable by the worker, group, or untrusted users. The runtime
   environment must install `atomic_native` so the launcher does not need
   `PYTHONPATH`; the child intentionally removes Python import/startup overrides.
3. Mount source snapshots, manifest, tokenizer and its sidecar, source registry,
   authorization status, model configuration, grant and public key read-only.
   Mount only the dedicated output directory writable by the service identity.
4. The Ed25519 private signing key remains offline/outside the repository,
   container, worker host and GPU provider. The worker receives only a
   root-owned, read-only public key and signed grant.
5. The grant must be root-owned and immutable to the worker. Bind it to the
   source IDs, all artifact digests, model configuration, training plan,
   provider, approved window, budget cap and wall-clock cap. Revalidation is
   performed before each optimizer update and checkpoint write.
6. Keep credentials out of command-line arguments, logs, source control and
   image layers. The example `worker.env` must be root-owned mode 0600 and
   contain only the non-secret scope values `ATOMIC_TRAINING_AUTHORIZATION_REFERENCE`,
   `ATOMIC_TRAINING_BUDGET_USD`, `ATOMIC_TRAINING_GPU_HOURLY_COST`,
   `ATOMIC_TRAINING_MAX_WALL_SECONDS` and `ATOMIC_TRAINING_CONFIRM_WINDOW`.
   The service sets the grant/public-key paths itself; the private signing key
   must never be present in this file.
7. Preserve only provider-required GPU device access and runtime libraries.
   Do not expose host root, Docker socket, SSH agent, signing key, unrelated
   host paths or broad writable mounts.
8. Collect stdout/stderr and service exit status outside the writable model
   output. Restrict network egress to explicitly approved endpoints; no
   automatic upload is part of this worker.

## Template constraints

`atomic-training-worker.service.example` is a starting point, not a drop-in
unit. Its paths, account, device access, environment handling and systemd
directives must be reconciled with the actual GPU.ai execution model before use.
Systemd does not expand arbitrary shell syntax in `ExecStart`; deployment must
use a root-owned wrapper or a reviewed argument-file mechanism if the provider
cannot pass the exact values directly. Never solve this by invoking a shell
with untrusted values.

The worker constructs the child environment from a strict allowlist:
Python executable lookup, temporary/home paths, CUDA device visibility,
CUDA library paths, allocator settings and CPU thread limits. It does not
forward arbitrary host environment variables, cloud credentials, Hugging Face
tokens, GitHub tokens, SSH agent settings or unrelated application secrets.
Grant-scope variables are then pinned from the verified worker arguments.
The host must supply allowlisted provider runtime variables from a trusted
service/container definition. This is defense in depth, not a substitute for
OS-level isolation.

## Activation gate

Do not install or start this service until all independent owner approvals are
valid, the provider boundary has been verified, and the exact artifact hashes,
grant, execution window and spending cap have been approved. The current
project state remains fail-closed with `execution_allowed=false`.
