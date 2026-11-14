# F27 — Training execution boundary assessment

**Status:** BLOCKED / design decision recorded  
**Date:** 2026-11-14  
**Scope:** Native PyTorch entrypoints only. This document does not authorize corpus processing, tokenizer generation, checkpoint creation, GPU provisioning, training, evaluation, or publication.

## Confirmed call paths

- `train_cli.main()` performs the profile preflight, global training-window/budget authorization, and per-source training authorization before it calls `train_from_manifest()`.
- `train_from_manifest()` is independently importable from `atomic_native.torch_train`. It verifies the manifest and tokenizer flow, then calls `_train_native_impl()` directly. It does not itself require proof that the CLI authorization gates ran.
- `train_native()` is a public low-level text API and calls `_train_native_impl()` directly. Its documentation correctly says caller-supplied texts cannot establish corpus provenance.
- `_train_native_impl()` is a Python module function. Python naming conventions do not make it inaccessible.
- Existing streaming tests call `train_from_manifest()` directly with temporary toy fixtures. Existing native unit tests call `train_native()` directly. Any boundary change must preserve legitimate isolated test coverage without introducing a pytest, environment-variable, boolean-flag, or caller-controlled bypass.

## Security conclusion

The CLI checks are useful workflow controls, but they are not a complete execution boundary while the same interpreter can import and call the training functions directly. A private function name, an underscore-prefixed argument, a boolean parameter, or a capability factory in the same importable process would not provide a meaningful security boundary against arbitrary Python code running as the same OS user.

A hard production boundary therefore cannot be honestly claimed from a Python in-process wrapper alone. It requires separation of authority and execution, for example:

1. Keep the ordinary repository/developer process unable to write to the production training output and checkpoint locations.
2. Put the production trainer behind a dedicated worker/service identity with filesystem permissions unavailable to the ordinary process.
3. Have that worker independently validate a signed, scoped, expiring owner authorization artifact; bind it to the approved source IDs, manifest digest, model/config digest, provider, execution window, and spending ceiling.
4. Keep the signing private key outside the repository and outside the training worker. The worker receives only the verification key.
5. Re-check authorization at the worker boundary immediately before any tokenizer write, optimizer step, or checkpoint write. Fail closed on missing, expired, revoked, mismatched, or malformed evidence.
6. Keep test fixtures on temporary paths and ensure test execution cannot obtain the production worker identity or its signing authority.

## Safe interim behavior

- Preserve the global `execution_allowed: false` state.
- Preserve all per-operation and per-source authorization gates.
- Do not add a caller-controlled `authorized=true`, pytest detection, environment-variable bypass, or an in-process token that is presented as a hard security boundary.
- Do not weaken direct-call unit tests by turning them into production-like runs. Tests remain toy-fixture validation only.
- Until the isolated worker and signed-authorization design is implemented and independently verified, treat direct Python training APIs as developer-level primitives, not as a protected production interface. The first real training remains blocked.

## Acceptance criteria for the next implementation block

- A normal repository process cannot write to the production checkpoint destination.
- The production worker rejects missing, invalid, expired, revoked, or scope-mismatched signed authorization.
- Authorization is bound to exact manifest/config/model hashes, approved sources, provider, time window, and maximum spend.
- No secret signing material is committed to Git or placed on the GPU host.
- Direct CLI and direct API invocation both fail closed when the production worker boundary is absent.
- Unit tests use only temporary toy fixtures and do not create a production corpus, production tokenizer, or production checkpoint.
- Tests are executed and their results recorded before this boundary is marked complete.

## Current result

This is an implementation assessment, not a completed hardening change. No training, corpus ingestion, tokenizer training, evaluation, checkpoint creation, GPU operation, payment, or Hugging Face publication was performed.

## Additional implementation inspection — existing container is not the boundary

The current `training/native/Dockerfile` creates an unprivileged `atomic` account (UID 10001) and switches to it with `USER atomic`. This is useful container hygiene, but it does **not** meet the production boundary acceptance criteria by itself:

- The image entrypoint accepts an arbitrary command and does not verify a signed owner grant.
- The Dockerfile creates `/workspace/persistent` and `/workspace/output`, but does not enforce a host-side permission model that denies the ordinary host/repository identity access to production checkpoint storage.
- The current container definition does not bind a grant to manifest/tokenizer/config hashes, source IDs, provider, time window, and spending cap.
- The Python module still exposes `train_from_manifest`, `train_native`, and `_train_native_impl` to any process that can import the package.
- The CLI's source and execution gates are not revalidated by an independent worker immediately before optimizer updates and checkpoint writes.

Consequently, the existing Docker image must not be described as an isolated authorized training worker. Do not simply add a Docker environment variable or a caller-supplied flag and treat it as authorization.

## Implementation order (no deployment)

1. Define and review the signed grant schema and canonical serialization.
2. Add a verifier using a maintained Ed25519 implementation; accept only a pinned public key supplied outside the repository. Never generate or store a production private key in this project.
3. Implement a worker entrypoint that verifies grant signature, expiry, revocation state, exact source/manifest/tokenizer/config hashes, provider, time window, and maximum spend.
4. Define host-side ownership and mount permissions so only the dedicated worker identity can write the production volume; ordinary processes must not be able to impersonate that identity.
5. Put authorization checks at the worker's optimizer-step and checkpoint-write boundaries, not only at CLI startup.
6. Keep the developer/test API usable only for temporary fixtures; prove that direct calls cannot write to the production destination.
7. Add negative tests for tampering, expiry, wrong scope, wrong hashes, revoked grants, missing keys, and direct-call attempts against protected destinations.
8. Execute the isolated tests in a controlled environment and record evidence. Do not provision a GPU or launch the worker as part of this implementation task.

This sequence is deliberately not replaced by a quick in-process patch: a partial implementation would create false confidence while leaving the same bypass paths open.



## Signed worker implementation progress — 2026-11-14

Implemented in the repository (not deployed or executed):

- `atomic_native.training_worker` verifies an Ed25519-signed envelope using a public key supplied as a protected file. The private signing key is not part of the repository or image.
- The grant has an exact schema and binds grant ID, issue/not-before/expiry timestamps, owner authorization reference, GPU.ai provider, manifest SHA-256, model-config SHA-256, exact sorted source IDs, budget cap, hourly-cost cap, and wall-clock cap.
- The worker verifies the signature over canonical JSON, rejects expired/not-yet-valid grants, checks the manifest digest and requires the manifest and its parent corpus directory to be root-owned and read-only.
- The worker parses the child training CLI command and requires its manifest, profile, provider, owner reference, budget, hourly cost, and runtime values to match the values checked against the grant. It also hashes the effective profile configuration, including supported model-config overrides.
- The container entrypoint routes the supported `python3 -m atomic_native.train_cli` invocation through the verifier and requires explicit grant/public-key/scope environment variables.
- The image now keeps `/opt/atomic` root-owned and read-only; only workspace paths remain owned by the unprivileged `atomic` user.
- Added focused tests for schema, timezone-aware timestamps, child-command restrictions, and scope mismatch.


- Added `training/native/docker/compose.training-worker.yml`: read-only container root, unprivileged UID/GID 10001, dropped Linux capabilities, no-new-privileges, no network, GPU passthrough, read-only mounts for corpus/tokenizer/grant/public key/source registry/owner authorization state, and a separate writable output mount. It is a deployment template only; it has not been invoked.
- The signed payload also binds the training window, source-registry digest, owner-authorization-state digest, tokenizer digest, and complete effective training-plan digest. The worker is restricted to the first-run MoE profile and the approved container paths.

### Remaining blockers before this can be called a production security boundary

- The image/entrypoint has not been built or executed. The new tests have not been run.
- Host-side deployment must mount the corpus, manifest, grant, and public key read-only from root-owned paths; mount the output/checkpoint directory separately with narrowly scoped write permission.
- The worker must run under a dedicated OS identity with no write permission to source code, corpus, tokenizer inputs, or unrelated host paths. The ordinary operator process must not possess that identity or its writable output path.
- The public key must be provisioned through a trusted out-of-band channel and pinned by the host operator. The private key must remain in an owner-controlled signing environment.
- The container entrypoint is a supported-path guard, not a defense against a privileged host operator, container override, or direct execution outside the controlled service. A host service/launcher and filesystem/identity policy are still required to make bypass materially harder.
- Revalidation immediately before optimizer updates and each checkpoint write remains to be integrated into the isolated worker execution path.

No grant was created, no key was generated, no corpus/tokenizer/checkpoint was written, no GPU instance was provisioned, and no training or deployment was performed.

## Follow-up hardening — immutable tokenizer handling

- Corrected the supplied-tokenizer path in `train_from_manifest`: when a tokenizer is provided, the training API now loads and validates it without calling `save()` on the supplied artifact. Tokenizer generation remains limited to the explicit no-tokenizer path.
- Added a regression test that marks the supplied tokenizer read-only, patches `ByteBPETokenizer.save` to fail if invoked, runs the fixture training path, and checks that the tokenizer bytes remain unchanged.
- Tightened the isolated worker command contract to require the manifest and tokenizer at the exact read-only mount paths in the reference Compose profile.
- These are code and test additions only. Tests have not yet been executed, and the production host identity/service boundary is still incomplete.

## Per-update authorization revalidation

- Added a worker-derived revalidator in `training_worker.py`. The child training CLI constructs it only when CUDA execution is requested and the protected grant/public-key environment is present; otherwise CUDA training fails closed before entering the trainer.
- The callback re-verifies the Ed25519 signature, expiry/not-before timestamps, manifest/tokenizer/config/training-plan/registry/authorization-state digests, source scope, provider and spending/runtime caps.
- `_train_native_impl` invokes the callback immediately before every optimizer update (including the scaler path) and before every checkpoint publication. Thus an expired, replaced, tampered, or out-of-scope grant blocks the next state-changing boundary.
- Added a focused test for repeated callback invocation. The callback is defense-in-depth within the controlled worker process; host-side identity separation, immutable mounts, and restricted output ownership remain essential and are not yet deployed or validated.

- Extended the signed scope to include the tokenizer sidecar SHA-256 and the complete runtime invocation (device, strategy/backend, input/output paths, authorization reference/window, budget/runtime values, streaming/resume and health-check mode). The reference worker rejects non-default strategy/backend overrides and verifies the sidecar as a root-owned read-only artifact.

## Additional worker hardening and regression coverage — 2026-11-14

- Protected grant, public-key, corpus manifest, tokenizer, tokenizer sidecar, source registry and owner-authorization artifacts are now opened relative to a pinned directory file descriptor. Both directory and file are checked for root ownership and disallowed write permissions; final-component symlinks are rejected with `O_NOFOLLOW`.
- SHA-256 calculation uses the already-open protected file descriptor rather than reopening a pathname after a separate check, reducing final-component replacement races.
- Added unit coverage for required-field uniqueness, sidecar inclusion, no-follow symlink rejection (when tests run as root), repeat grant revalidation, optimizer/checkpoint callback boundaries, and denial before checkpoint publication.
- The new tests are committed but not executed in this environment. GitHub Actions were not triggered. No real corpus, tokenizer, checkpoint, grant, key, GPU instance, or training run was created.
