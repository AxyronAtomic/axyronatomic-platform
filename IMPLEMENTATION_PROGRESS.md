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

## 2026-11-13 — preparación material primer entrenamiento real (sin ejecución sensible)
- **Corpus/fuentes:** 9 fuentes C investigadas y enriquecidas con evidencia primaria verificable en `data/domain/sources.registry.json`; `source_review_2026-11-13.json` y `source_decision_packages_2026-11-13.json` actualizados. Clasificación/priorización condicionada a autorización; 0 aprobadas, ninguna incorporada.
- **Tokenizer:** gates y trazabilidad reforzados en `training/native/atomic_native/tokenizer_cli.py`; pruebas unitarias añadidas/actualizadas en `tests/model-native/test_corpus_tokenizer_gates.py`. Sin tokenizer definitivo.
- **Notebook:** `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` creado con controles bloqueados por defecto.
- **OnlineGPU:** documentación actualizada con requisitos canónicos, estimaciones vs mediciones, seguridad/persistencia/coste.
- **Canónico intacto:** `configs/training_axyron_first_real_training_v1.json` sin cambios. Sin entrenamiento/pesos/checkpoints/gasto/GPU/publicación.

## 2026-11-13 — Fase 2 cierre de fuentes y preparación corpus real
- Entregables: 9 paquetes de decisión (`data/domain/reviews/packages/`), matriz comparativa/priorización, 9 procedimientos de adquisición, inventarios y manifiestos preparados (`data/domain/corpus_real/inventories|snapshots|manifests|procedures`), estructura definitiva por dominio/split, controles de integridad/particiones, integración notebook y lista de decisiones humanas.
- Fuentes: 9 expedientes completos; 3 con snapshots/hashes staged no aprobados (cisa-kev, openai-gsm8k, python-docs-examples); `pysecpatch-72k` gated (aceptación owner requerida), `code-security-vulnerability-dataset` bloqueada por derechos upstream; 5 D excluidas mantenidas. 0 aprobadas, 0 incorporadas.
- Sin modelos de prueba, entrenamiento, checkpoints, gasto, alquiler GPU, publicación HF, datos no autorizados, ni cambios en config canónica/`packages/aee/src/`.
