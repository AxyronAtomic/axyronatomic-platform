# FASE 13 — Matriz de autorizaciones (preparación, sin concesiones automáticas)

Generado: 2026-11-13T22:48:07+00:00
- `execution_allowed_default`: **false**
- Sin herencia entre operaciones; cada autorización requiere decisión expresa del propietario, fecha, alcance, operación, referencia y revocabilidad antes del inicio; revocación auditada.

## Operaciones
| Operación | Estado por defecto | Requisitos | Hereda a |
|---|---|---|---|
| acquisition | BLOCKED | explicit_owner_grant, reference, date, scope, non_revoked, independent_verification | (ninguna) |
| incorporation | BLOCKED | explicit_owner_grant, reference, date, scope, non_revoked, independent_of_acquisition | (ninguna) |
| corpus | BLOCKED | explicit_owner_grant, reference, date, scope, non_revoked, prior_incorporation_verified, no_execution_without_auth | (ninguna) |
| tokenizer | BLOCKED | explicit_owner_grant, reference, date, scope, non_revoked, authorized_train_corpus_only, gsm8k_test_excluded | (ninguna) |
| training | BLOCKED | explicit_owner_grant, reference, date>=2026-12-01, scope, non_revoked, all_prelaunch_gates_pass, budget_hardware_preflight_verified, separate_from_prior_ops | (ninguna) |
| publication | BLOCKED | separate_explicit_owner_grant, privacy_integrity_license_checks, destination_repo_verification, weights_authorized destino=AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE | (ninguna) |

## Fuentes
- CISA KEV: AUTHORIZED_INCORPORATION_APPLIED_PHASE10 / REQUIRES_SEPARATE_EXPLICIT_EXECUTION_AUTHORIZATIONS
- OpenAI GSM8K: AUTHORIZED_INCORPORATION_APPLIED_PHASE10 / REQUIRES_SEPARATE_EXPLICIT_EXECUTION_AUTHORIZATIONS (test: 1319_eval_only_never_train_tokenizer_vocab_hparams_checkpoint_selection)
- Otras: NOT_AUTHORIZED_FOR_INCORPORATION

## Publicación futura (no ejecutada)
- Destino exclusivo existente: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. Requiere autorización independiente y comprobaciones de privacidad, integridad y licencia. Sin pesos/datos publicados en esta fase.
