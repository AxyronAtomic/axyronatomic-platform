# F27 — Source registry identity and revocation hardening

Date: 2026-11-14
Branch: `master`

## Changes

- Source authorization gates now reject a source when flat revocation fields are active:
  - `revoked=true`
  - `revocation_status` is `REVOKED`, `REVOKED_PENDING`, `SUSPENDED`, or `WITHDRAWN`
- The same deny conditions are enforced for a structured `revocation` object.
- Because operation gates call the shared source blocker, revocation also blocks ingestion, tokenizer, training, evaluation, and publication gates.
- Source-registry entries now require unique source IDs across all registry statuses. A pending/other-status duplicate cannot coexist with an approved entry under the same ID.
- Revoked or suspended approved registry entries are rejected.
- Corpus records are now matched to approved sources only by their explicit `source_id`; display-name and URL fallback matching has been removed.
- When the registry declares `source_version` or `version`, every record must match it exactly.

## Added tests

- Existing source authorization tests extended for flat and nested revocation, case normalization, and operation-gate blocking.
- New `tests/model-native/test_source_registry_security.py` covers duplicate source IDs and flat/nested revocation in approved registry entries.

## Safety boundaries retained

- No source was added or approved.
- The registry's source list remains unchanged.
- No execution permission was granted.
- Ingestion, tokenizer generation, training, evaluation execution, and publication remain unauthorized.
- No corpus, tokenizer, checkpoint, model weights, or GPU job was created or modified.

## Validation status

GitHub file updates were accepted on `master`. Runtime tests have not been executed in the VPS or CI by this change. VPS validation is required before this hardening can be marked verified.
