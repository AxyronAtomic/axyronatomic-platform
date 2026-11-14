# Phase 27 — Immutable Snapshot Binding Report

Date: 2026-11-14

## Changes

- Source adapters now compute the SHA-256 of each staged input snapshot once per adapter invocation and bind it to every emitted record as `snapshot_sha256`.
- The source registry now requires an explicit source version (or the legacy `version` field) and a supported domain for every approved source.
- Manifest verification now requires every row to match the approved source's exact `source_version`, `snapshot_sha256`, `domain`, `license`, and `authorization_reference`.
- Missing or mismatched snapshot/version/domain bindings fail closed.
- Added security tests for matching metadata and altered snapshot hashes, versions, and domains.

## Safety

- No real source was acquired or ingested.
- No real corpus, tokenizer, model weights, or checkpoints were generated.
- No training, evaluation, GPU provisioning, payment, or Hugging Face publication occurred.
- All operational permissions remain explicitly denied.
- GSM8K test remains reserved for final evaluation only.

## Verification status

The changes are committed to `master`. VPS tests have not yet been run for this update. The new tests are pending owner-side execution.

## Remaining Phase 27 work

- Verify the registry's snapshot hash against the actual immutable snapshot artifact at the point where the artifact is available, not only against record metadata.
- Validate source URL/domain ownership and exact license-evidence scope.
- Audit all corpus/tokenizer/training/evaluation/publication entry points for bypasses.
- Add tamper/revocation and path traversal tests around snapshot loading.
- Preserve fail-closed behavior and do not grant execution permissions.
