# Fase 20 — Cierre técnico, corrección TypeScript y paquete de activación

> **Actualización F21:** el typecheck global pasó de **47 a 46 ocurrencias** al corregir el error propio de `apps/api`; los 46 restantes están todos en `packages/aee/src/` y quedan pendientes por el límite de seguridad. Ver `docs/model-native/phase21/PHASE21_TYPECHECK_REMEDIATION_REPORT.md`.

**Modo:** `PREPARATION_ONLY_NO_EXECUTION` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Este informe separa lo demostrado de lo pendiente. No se creó ninguna autorización de entrenamiento/evaluación/publicación, precio, medición, corpus, tokenizer, checkpoint ni peso. No se contactó GPU.ai ni se publicó nada. La autorización de gasto GPU vigente permite gastar hasta los fondos realmente disponibles, sin tope acumulado fijo; esta corrección no crea una autorización de entrenamiento.

## 1. TypeScript: qué se corrigió y qué sigue bloqueado

**Corregido en `@axyron/db`:**
- 4 archivos de test tenían regex doblemente escapadas (`TS1127 Invalid character`) en:
  - `packages/db/src/aee/postgres/worker-delivery.test.ts`
  - `packages/db/src/aee/postgres/worker-events.test.ts`
  - `packages/db/src/aee/postgres/worker-memory.test.ts`
  - `packages/db/src/aee/postgres/worker-queue.test.ts`
- Se corrigió la regex a `/^postgres(ql)?:\/\//i.test(url)`.
- Se anotaron workers de prueba con `AeeWorkerDefinition` en `worker-delivery.test.ts` y `worker-receipts.test.ts` para respetar `prohibited` como tupla readonly.
- Se corrigió un bug real de overflow de lease en `packages/db/src/aee/postgres/worker-queue.ts`: `MAX_DATE_MS = 8_640_000_000_000_000`; `nowMs + leaseMs > MAX_DATE_MS` ahora bloquea con `invalid_lease_ms`.
- Se corrigieron pruebas latentes de `worker-queue.test.ts`: regex `ON CONFLICT`, conflicto CAS `suspended -> retired`, expectativa de `COMMIT` y fecha hostil (`database_should_not_be_touched`).

**Resultado DB:**
- `./node_modules/.bin/tsc -p packages/db/tsconfig.json --noEmit` → **exit 0**.
- `npm run test -w @axyron/db` → **84 tests, 60 pass, 0 fail, 24 skipped**, exit 0.
- Baseline `d63a570`: 63 tests, 45 pass, 4 fail, 14 skipped; los 4 fallos eran archivos que no cargaban por `TS1127`. El arreglo desbloqueó 21 pruebas y expuso 4 fallos reales, ya corregidos.

**Bloqueo global (preexistente, fuera de alcance):**
- `npm run typecheck` → **exit 2**.
- **47 errores TS** actuales, todos en `apps/api` y `packages/aee` (src/tests). Baseline `d63a570`: **55 errores**; el delta **-8** corresponde exactamente a los `TS1127` de DB corregidos. No se introdujeron errores nuevos.
- `packages/aee/src/` está explícitamente prohibido para esta fase. Los errores incluyen `TS18047` en `cycle/service.ts`, `TS2551/TS2339/TS2352` en `workers/{dispatcher,runtime,scheduler}.ts`, `TS2322/TS2540/TS7006/TS2339` en tests de `packages/aee`, y `TS2322` en `apps/api/src/lib/aee-worker-maintenance.test.ts`.
- **No se ocultan**: el plano de software no está al 100%; el componente `software_repository_typecheck` puntúa **0/4** y el scorecard lo refleja.

## 2. Archivos creados/modificados

**TypeScript/DB:**
- `packages/db/src/aee/postgres/worker-queue.ts` (fix de producción).
- `packages/db/src/aee/postgres/worker-queue.test.ts`.
- `packages/db/src/aee/postgres/worker-delivery.test.ts`.
- `packages/db/src/aee/postgres/worker-events.test.ts`.
- `packages/db/src/aee/postgres/worker-memory.test.ts`.
- `packages/db/src/aee/postgres/worker-receipts.test.ts`.

**Preparación/evidencias:**
- `training/native/atomic_native/phase18_preparation.py` (scorecard dimensional; sin doble conteo).
- `training/native/atomic_native/phase20_activation_package.py` (nuevo paquete verificable).
- `tests/model-native/test_phase18_preparation.py` (expectativa actualizada a 51.0).
- `tests/model-native/test_phase20_activation_package.py` (nuevo; 5 pruebas).
- `docs/model-native/phase18/PHASE18_INTEGRATION_READINESS.json` (regenerado; 51.0).
- `docs/model-native/phase18/PHASE18_INTEGRATION_REPORT.md` (nota de recalibración).
- `docs/model-native/phase19/PHASE19_VERIFICATION_REPORT.md` (nota de recalibración).
- `docs/model-native/phase20/PHASE20_ACTIVATION_EVIDENCE_PACKAGE.json`.
- `docs/model-native/phase20/PHASE20_ACTIVATION_EVIDENCE_PACKAGE.md`.
- `docs/model-native/phase20/PHASE20_TECHNICAL_CLOSURE_REPORT.md` (este informe).

**Sin cambios:** `configs/training_axyron_first_real_training_v1.json`, `packages/aee/src/`, autorizaciones/alcances del propietario, datos, corpus, tokenizer y estado de entrenamiento.

## 3. Integración F13–F19

- **F13:** gates y aislamiento GSM8K; `execution_allowed=false`.
- **F14:** registro de evidencias y validadores; sin autorizaciones nuevas.
- **F15–F16:** integridad, recuperación, métricas y hardening; sin checkpoints.
- **F17:** matriz de dependencias/trazabilidad; `contradictions_detected=false`.
- **F18:** portabilidad, contrato reproducible, almacenamiento fail-closed y coste `UNKNOWN`.
- **F19:** verificación integral; `test_no_path_enables_training_execution` cubre que ningún camino habilita entrenamiento.
- **F20:** reutiliza esos validadores; no duplica la lógica de gates ni crea una segunda fuente de verdad.

## 4. Pruebas ejecutadas (cantidades exactas)

- Suite F13–F20: **82 passed**.
  - Incluye `test_phase13_launch_protocol.py`, `test_phase14_evidence_registry.py`, `test_phase15_checkpoint_integrity.py`, `test_phase15_recovery_protocol.py`, `test_phase15_metrics.py`, `test_phase15_training_orchestrator.py`, `test_phase16_checkpoint_hardening.py`, `test_phase16_metrics_hardening.py`, `test_phase16_orchestrator_evidence_hardening.py`, `test_phase16_recovery_hardening.py`, `test_phase17_integration.py`, `test_phase18_preparation.py`, `test_phase19_integration.py`, `test_phase20_activation_package.py`.
- F20: **5 passed** (`test_phase20_activation_package.py`).
- F19: **16 passed** (integrada en la suite anterior).
- DB: **84 tests, 60 pass, 0 fail, 24 skipped**.
- DB typecheck: **exit 0**.
- Full typecheck: **exit 2**, 47 errores preexistentes (baseline 55; delta -8 por DB).
- Barrido amplio no-torch de `tests/model-native`: **371 passed, 6 failed**. Los 6 fallos son preexistentes (F4–F6 y memoria RSS) y ajenos a F20; **22 módulos** requieren PyTorch y no son coleccionables en este entorno.

## 5. Paquete de evidencias: 6 autorizaciones + 9 evidencias operativas

Estado actual derivado del registro F14 y sondas reales: **0 válidas, 15 ausentes, 0 inválidas**. Ninguna evidencia fue creada o inferida.

| Autorización | Operación | Responsable | Estado |
|---|---|---|---|
| `auth_gpu_acquisition_use` | `gpu_acquisition_use` | Propietario | MISSING |
| `auth_source_incorporation_corpus_build` | `source_incorporation_corpus_build` | Propietario | MISSING |
| `auth_tokenizer_build` | `tokenizer_build` | Propietario | MISSING |
| `auth_training_execution` | `training_execution` | Propietario | MISSING |
| `auth_final_evaluation` | `final_evaluation` | Propietario | MISSING |
| `auth_huggingface_publication` | `huggingface_publication` | Propietario | MISSING |

| Evidencia operativa | Responsable | Formato/validación | Estado |
|---|---|---|---|
| `op_budget_approved` | Propietario | F14 `budget_approval`; `validate_budget_evidence` | MISSING |
| `op_real_gpuai_price` | GPU.ai/propietario | precio real con referencia/fecha; `validate_budget_evidence` + `_validate_price_evidence` | MISSING |
| `op_hardware_gpuai_identity` | OnlineGPU/propietario | F14 `hardware_evidence` MEASURED/PROVIDER_CONFIRMED; `require_real_measurement=True` | MISSING |
| `op_real_preflight` | OnlineGPU/operador | F14 `preflight_real` real; `require_real_measurement=True` | MISSING |
| `op_persistent_volume_mount` | Operador del host | sonda `/mnt/vol` con `is_mount=true`; `assert_persistent_volume_ready` | MISSING |
| `op_persistent_storage_integrity` | Operador del host | sonda + checksums/manifiesto; F15 integridad | MISSING |
| `op_corpus_build_verified` | Operador autorizado | F14 `corpus_integrity` `executed_build_verified`; separación de splits | MISSING |
| `op_tokenizer_build_verified` | Operador autorizado | F14 `tokenizer_integrity` ByteBPE 8192 train-only | MISSING |
| `op_final_launch_approval` | Propietario | F14 `final_launch_approval` independiente y vigente | MISSING |

Cada ítem del JSON incluye: propósito, responsable, formato esperado, campos requeridos, métodos de validación, requisito de hash/procedencia, condición exacta de validez y operaciones bloqueadas mientras falte.

## 6. Bloqueos operativos reales

- Sin autorizaciones independientes del propietario (GPU, corpus, tokenizer, entrenamiento, evaluación final, publicación).
- Sin presupuesto máximo/límite aprobado y sin precio real GPU.ai confirmado; coste `UNKNOWN`.
- Sin hardware real GPU.ai ni preflight medido/confirmado.
- `/mnt/vol` no existe/montado/verificado en este entorno; almacenamiento persistente bloqueado.
- Corpus y tokenizer ByteBPE 8192 train-only no construidos ni verificados.
- Sin aprobación final de lanzamiento ni ventana de ejecución habilitada (mínimo 2026-12-01).
- No se contactó GPU.ai ni se consumieron créditos.

## 7. Porcentaje de preparación técnica recalculado (sin doble conteo)

**51.0%** de preparación para lanzamiento autorizado.

| Dimensión | Peso | Puntos | Cálculo |
|---|---:|---:|---|
| Software | 40 | 36 | 7 controles distintos (36) + typecheck fallido (0/4) |
| Datos | 25 | 15 | fuentes autorizadas (8) + aislamiento GSM8K (7); corpus/tokenizer ausentes (0/10) |
| Operatividad | 25 | 0 | presupuesto/precio, hardware, preflight y storage pendientes |
| Autorización | 10 | 0 | autorizaciones independientes y aprobación final pendientes |
| **Total** | **100** | **51** | **51.0%** |

- **Software+datos:** **78.46%** (51/65), no “98%”.
- El método anterior de 98.0% sumaba cierres de fase y no separaba dimensiones; F20 puntúa dimensiones disjuntas y asigna peso una sola vez. No se otorgan puntos por documentación ni por repetir validaciones.
- El typecheck global fallido se refleja explícitamente: software **36/40**, no 40/40.

## 8. Entrenamiento real

**0%.** No se inicializó el modelo, no se construyó corpus/tokenizer, no se generaron pesos/checkpoints, no se descargaron datos y no se ejecutó entrenamiento.

## 9. Confirmación de no ejecución

**`execution_allowed=false`** en gates F13, registro F14, orquestación F15–F16, matriz F17, readiness F18, verificación F19 y paquete F20. Todas las rutas probadas siguen bloqueadas sin todas las evidencias y autorizaciones.

## 10. Commit y sincronización

El SHA del commit F20 y el estado de `master`, `main`, `origin/master` y `origin/main` se registran en la confirmación final de la fase. Push normal, fast-forward seguro de `main`, sin force push.
