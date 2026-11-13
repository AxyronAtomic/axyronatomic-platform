# IMPLEMENTATION PROGRESS — AXYRON ATOMIC

## 2026-11-09 (branch `audit-fixes/credits-inference-lifecycle`, local)
| Area | Status | Evidence |
|---|---|---|
| Inference lifecycle/credits | Improved local implementation | `packages/db/src/ledger.ts` transactional/idempotent transitions; `apps/api/src/routes/chat.ts` reserves then queues without consuming on submit (`billing: reserved_pending_confirmed_result`). DB/API tests pass. **Not validated with real provider result callback/polling.** |
| QvaPay/billing/webhooks | Hardened local fail-closed | Server pricing source of truth, amount mismatch rejection, local `expectedCredits` only, webhook signature + amount/id mapping + event dedupe + idempotent ledger grant. Tests pass. **Merchant contract/signature not fully confirmed; no real payments.** |
| Auth/security | Improved local safeguards | `TRUST_PROXY` IP handling, email+IP login throttling, optional `REQUIRE_EMAIL_VERIFICATION`, session list/logout-all, admin adjust idempotency key. Existing flows preserved. Tests pass. |
| DB consistency | Improved SQLite dev consistency | Additive migrations for `gpu_jobs` lifecycle/provider fields and invoice webhook/provider fields; `balance_after`; tx helpers. **PostgreSQL/distributed validation pending.** |
| GPU Bridge | Targeted hardening | Idempotency required-key reason/status mapping fixed; protocol preserved; existing GPU Bridge/AEE tests pass. **No real OnlineGPU session validated.** |
| Frontend | Not changed in this pass | Web build still passes. |
| Runtime migration (Workers/edge) | Not completed | Node/SQLite/FS coupling remains; edge-safe split not claimable. |

## Weighted estimate (local evidence only, conservative)
- Implementation against audited critical items touched: **~48%** (up from prior local base; still incomplete for real provider flows).
- Verified locally (tests/typecheck/build): **~33%**.
- Real-service validation: **0%**.
- Production readiness: **~27%** (not production-ready).

## Actualización de preparación (2026-11-13, sin ejecución sensible)
- Fuentes C (9) investigadas con evidencia primaria registrada; 0 aprobadas, 5 excluidas mantenidas; priorización condicionada documentada en `data/domain/reviews/`.
- Preparación del tokenizer reforzada en `training/native/atomic_native/tokenizer_cli.py` (manifest/hash/train-only/trazabilidad/bloqueo C-D/validation-test) y pruebas en `tests/model-native/test_corpus_tokenizer_gates.py`; tokenizer definitivo no construido.
- Notebook oficial creado: `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` (celdas sensibles bloqueadas por defecto, sin ejecutar).
- Documentación OnlineGPU actualizada (`docs/gpu-training-prep/ONLINEGPU_CAPACITY_AND_DEPLOYMENT_PLAN.md`, `ONLINEGPU_FIRST_TRAINING_RUNBOOK.md`) con requisitos canónicos y distinción estimaciones/mediciones.
- Config canónica intacta: `configs/training_axyron_first_real_training_v1.json`. Sin entrenamiento, sin pesos/checkpoints, sin gasto, sin alquiler/publicación.

## Fase 2 — cierre de fuentes y preparación del corpus real (2026-11-13, sin ejecución sensible)
- 9/9 paquetes individuales de decisión de fuentes C en `data/domain/reviews/packages/`; matriz/priorización en `data/domain/reviews/SOURCE_COMPARISON_MATRIX.*`.
- Procedimientos de adquisición reproducible (9), inventarios/manifiestos preparados, estructura definitiva `data/domain/corpus_real/` (4 dominios × train/validation/test), controles de integridad/dedup/leakage y manifiestos en `data/domain/corpus_real/`.
- Notebook `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` integrado con manifiestos/controles reales y bloqueos de ejecución.
- Decisiones humanas exactas en `data/domain/reviews/owner_decisions/PHASE2_HUMAN_DECISIONS_REQUIRED.md`.
- Estado: 0 fuentes aprobadas, 0 registros incorporados; corpus no completo; sin entrenamiento/pesos/checkpoints/gasto/GPU/publicación. Config canónica intacta.
