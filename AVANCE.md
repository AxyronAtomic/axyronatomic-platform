> **CORTE HISTÓRICO AEE — 2026-11-16.** Este documento describe el estado local de una iteración anterior y no sustituye el tablero vigente de plataforma [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md). Su estimación AEE de ~36% se conserva como evidencia histórica conservadora, no como validación actual de producción. El modelo nativo, su runtime y su documentación específica ya están separados en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# AVANCE — AXYRON ATOMIC AEE (Consolidación, Integridad y Operación)

**Fecha:** 2026-11-16  
**Rama/base:** `master` @ `38ce55c` (worktree con muchos cambios no commiteados/preexistentes y de iteraciones previas en API, packages, docs/ops, infra, training; no revertidos ni atribuidos a esta iteración).  
**Alcance:** motor central AEE (plataforma/orquestación/gobernanza/persistencia). **Excluido:** modelo fundacional, arquitectura del modelo y entrenamiento.  
**Restricciones respetadas:** sin despliegue, sin reinicios, sin cambios en infraestructura/DNS/TLS/DB/contenedores reales, sin contratación de GPU, sin ejecución de entrenamiento. Sin credenciales/URLs inventadas. Sin auto-habilitación de workers ni operaciones privilegiadas sin autorización.

> Los 30 workers, 10 motores y el flujo objetivo→planificación→ejecución→verificación se tratan como punto de partida ya implementado; no reconstruidos. **No se declaran porcentajes globales de producción**: el avance es estimación conservadora local y queda pendiente de consolidación/aceptación frente a gates (`docs/PRODUCTION_GATES.md`, `docs/PROJECT_PROGRESS.md`).

---

## 1. Estado por bloque (estimación conservadora, evidencia local)

| Bloque | Estado | % real | Validado |
|---|---|---:|---|
| 1. Atomicidad transaccional | Parcial (avance P1 en mutaciones gobernadas clave) | 40% | Parcial (transición worker, submit/mensajes/interrupts atómicos auth+mutación; suite parcial) |
| 2. Journal y auditoría | Parcial | 30% | Parcial (journal/decisiones/hashes; sin hash-chain fuerte) |
| 3. PostgreSQL real | Preparado, no revalidado en esta iteración | 40% (preparado) | **No en esta iteración** (sin `TEST_DATABASE_URL` activo ahora) |
| 4. Runtime distribuido | Preparado, evidencia local parcial | 35% | **Parcial** (2 procesos SQLite previo); **No** en PG/multi-host/30 workers |
| 5. Operación supervisada | Parcial | 35% | Parcial (health/métricas/supervisión/control gobernado) |

**Avance global real estimado: ~36%** (núcleo/coordinación y nuevas mutaciones gobernadas atómicas en rutas críticas probados localmente; atomicidad end-to-end de ejecución/cola, mensajería durable, journal hash-chain, validación PostgreSQL real actual y distribución multi-host/30 workers siguen pendientes).

### Bloque 1 — Atomicidad transaccional (prioridad máxima)
- **Previo (validado antes):** transición administrativa de worker unificada consume autorización + mutación en la misma transacción con rollback conjunto (PG mismo cliente/tx; SQLite tx governance reutilizable) en `POST /api/aee/orchestration/workers/:workerId/transition`.
- **Esta iteración (P1, implementado):** fundación tx-aware para orquestación y atomicidad auth+mutación en rutas API críticas:
  - `createPostgresAeeOrchestrationOps(db)` y reutilización de cliente/tx en store PG; wrapper pool mantiene `BEGIN/COMMIT` propio para `createObjectiveBundle` (`packages/db/src/aee/postgres/orchestration-store.ts`, export en `packages/db/src/index.ts`).
  - Store SQLite de orquestación reutiliza transacción activa (`sqlite.inTransaction ? work() : sqlite.transaction(work).immediate()`) para composición (`packages/db/src/aee/sqlite/orchestration-store.ts`).
  - `withAuthorizedMutation` en API: consume `AuthorizationService.consumeForActionInTransaction` y ejecuta mutación de dominio en la **misma transacción física** (PG: `client` + `createPostgresGovernanceTransaction(client)` + `createPostgresAeeOrchestrationOps(client)`; SQLite: `governanceStore.transaction(...)` + stores SQLite) con rollback conjunto (`apps/api/src/routes/aee-orchestration.ts`).
  - Aplicado a: `POST /objectives` (submit), `POST /objectives/:id/messages` (envío), `POST /objectives/:id/pause|resume|cancel` (interrupciones). `getOrchestrator` read-path y rutas `run/cycles/supervise/worker-transition`/listados conservan su flujo existente.
- **Falta:** atomicidad compuesta para `run/tick`, `cycles/run`, `supervise` y paths de ejecución/cola/receipts/outbox (patrón intención/recibo idempotente por paso gobernado; `run` largo no viable en una tx única); eliminar ventanas consumo↔mutación restantes; pruebas de fallo/rollback inyectado por operación demostrando “todo o nada” y ausencia de divergencia autorización↔estado↔journal↔outbox en PG y SQLite.

### Bloque 2 — Journal y auditoría
- **Hecho:** journal durable de eventos y decisiones por objetivo, trazabilidad (asignaciones/fencing/leases/resultados), reconciliación/supervisión (`supervise`, `health`, `metrics`), verificación por hash SHA-256/canonización y tarea `result_verification`.
- **Falta (para 100% del área/gates G6,G8,G18):** hash-chain verificable (prev/hash/secuencia) para eventos/decisiones, inmutabilidad reforzada (esquema/guards append-only), identificación/secuencia unificada, reconciliación completa, evidencia independiente verificable de resultados y auditoría integral encadenada de operaciones administrativas/autónomas.

### Bloque 3 — PostgreSQL real
- **Preparado:** migraciones `0019`/`0020`, stores/cola/orquestación PG (claims, leases/fencing, requeue/recovery), integración `packages/db/src/aee/postgres-orchestration.integration.test.ts`.
- **Estado:** **no revalidado en esta iteración** (no se configuró `TEST_DATABASE_URL`/entorno aislado). Sesión previa documentada: suite completa `457/457` con `TEST_DATABASE_URL='postgres://axyron_test:axyron_test@127.0.0.1:5432/axyron_test'` y DB tests incluyendo integración PG.
- **Falta (G4):** ejecutar en BD PostgreSQL de pruebas aislada (no producción): migraciones, persistencia objetivos/tareas/mensajes/eventos/decisiones, concurrencia, claims, leases/fencing, recuperación tras interrupciones, idempotencia y ausencia de duplicados; evidencia reproducible y paridad SQLite/PG.

### Bloque 4 — Runtime distribuido
- **Evidencia local previa:** `multiprocess.test.ts` 1/1 PASS (2 procesos Node, SQLite/WAL, coordinación fenced, sin duplicados).
- **Preparado:** claims atómicos, leases, fencing, requeue/recovery, reconciliación durables.
- **Falta (G8,G18):** validación con procesos independientes contra PostgreSQL real y, con infra autorizada, multi-host; despacho continuo 30 workers, expiración/reasignación segura, protección ante workers obsoletos, persistencia tras reinicios; demostrar coordinación segura de 30 workers distribuidos (no afirmado).

### Bloque 5 — Operación supervisada
- **Hecho:** endpoints/rutas gobernadas de salud/métricas/supervisión y control administrativo; sin auto-habilitación.
- **Falta (G7,G8,G18,G20):** supervisión continua como servicio, logs estructurados/alertas operativas integradas, recuperación operativa cerrada end-to-end, promoción gobernada con evidencia, observabilidad centralizada y SLO/runbooks validados.

---

## 2. Pruebas ejecutadas

### Esta iteración (2026-11-16, sesión actual)
| Prueba / comando | Resultado | Notas |
|---|---|---|
| `npm run typecheck -w @axyron/db` | **PASS** | Incluye cambios en stores PG/SQLite de orquestación y exports. |
| `npm run typecheck -w @axyron/api` | **PASS** | Tras adaptar `withAuthorizedMutation` y rutas. |
| `npm run typecheck -w @axyron/aee` | **PASS** | Sin cambios funcionales; verificación de no regresión. |
| `npm test -w @axyron/aee` | **169/169 PASS** | Núcleo/orquestación/workers/gobernanza (suite completa del paquete). |
| `npm test -w @axyron/api` | **73 PASS, 2 SKIP, 0 FAIL** | Suite completa del paquete en estado actual del worktree. |

### Evidencia previa relevante (misma fase, 2026-11-16)
| Prueba / comando | Resultado | Notas |
|---|---|---|
| `TEST_DATABASE_URL='postgres://axyron_test:axyron_test@127.0.0.1:5432/axyron_test' npm test` (global) | **457/457 PASS** (10 workspaces) | `@axyron/api` 75, `@axyron/web` 1, `@axyron/aee` 169, `@axyron/aee-contracts` 22, `@axyron/atomic-layers` 10, `@axyron/db` 106, `@axyron/gpu-bridge` 54, `@axyron/gpu-orchestrator` 10, `@axyron/payments` 9, `@axyron/shared` 1. |
| `node --test --import tsx packages/aee/src/orchestration/multiprocess.test.ts` | **1/1 PASS** | 2 procesos independientes, SQLite/WAL, fenced, sin duplicados. |
| `node --test --import tsx packages/db/src/aee/postgres-orchestration.integration.test.ts` | **1 PASS, 2 SKIP** (sin BD aislada en ese entorno) | Orden/migraciones/tablas OK; skips por falta de `TEST_DATABASE_URL`. |
| `node --test --import tsx apps/api/src/aee-orchestration.test.ts` | **1/1 PASS** | E2E gobernado (en iteración previa documentada). |
| `node --test --import tsx apps/api/src/aee-governance.test.ts` | **2/2 PASS** | Fail-closed store no disponible. |
| `node --test --import tsx apps/api/src/aee-worker-maintenance.test.ts` | **4/4 PASS** | Mantenimiento/registro catálogo. |
| `node --test --import tsx packages/db/src/db.test.ts` | **18/18 PASS** | Persistencia/migraciones/colas/recuperación. |

**No ejecutadas:** revalidación global 457/457 en esta sesión, suite PG real aislada ahora, validación distribuida multi-host/PG, E2E/staging/producción, drills backup/restore reales, pruebas de seguridad externas, despliegues/reinicios.

---

## 3. Archivos principales

### Modificados en esta iteración (P1 atomicidad)
- `apps/api/src/routes/aee-orchestration.ts` — `withAuthorizedMutation` (consume+mutación en misma tx PG/SQLite) aplicado a submit de objetivos, envío de mensajes worker y pause/resume/cancel; imports/ops tx-aware.
- `packages/db/src/aee/postgres/orchestration-store.ts` — `createPostgresAeeOrchestrationOps` (ops sobre `Pool`/`PoolClient`) y `createObjectiveBundleOn`; `createPostgresAeeOrchestrationStore` usa tx propia sobre pool.
- `packages/db/src/aee/sqlite/orchestration-store.ts` — `tx` reutiliza transacción activa (`inTransaction`) para composición atómica.
- `packages/db/src/index.ts` — export de `createPostgresAeeOrchestrationOps`.

### Componentes clave relacionados (previos/contexto, no rehechos)
- `apps/api/src/routes/aee-orchestration.ts` — rutas gobernadas, health/métricas/supervisión, transición de worker atómica.
- `packages/aee/src/authorization/service.ts`, `packages/aee/src/authorization/policy.ts` — `consumeForActionInTransaction`, políticas de orquestación/mensajes.
- `packages/aee/src/orchestration/{orchestrator.ts,execution-engine.ts,task-routing.ts,worker-handlers.ts}` — planificación/DAG, ejecución, leases/fencing, handlers 30 workers.
- `packages/aee-contracts/src/orchestration.ts`, `packages/aee-contracts/src/composite-transaction.ts` — contratos (composite tx aún sin adaptador unificado completo).
- `packages/db/src/governance/sql-store.ts` — `createPostgresGovernanceTransaction`, tx governance reutilizable/anidable en SQLite.
- `packages/db/src/aee/postgres/{worker-queue.ts,outbox.ts,worker-events.ts,worker-delivery.ts,worker-receipts.ts}` — cola/leases, outbox, completion+publish, delivery/receipts.
- `packages/db/src/aee/sqlite/{worker-queue.ts}` y stores SQLite equivalentes.
- `packages/db/migrations/sql/0020_aee_orchestration.sql`, `0019_aee_worker_memory_team_compatibility.sql`, `packages/db/src/migrate-postgres.ts`, `packages/db/src/migrator.ts` — esquema/migraciones.
- `docs/aee/AEE_CENTRAL_ORCHESTRATION_ENGINE.md`, `docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md` — arquitectura y evidencia/limitaciones.

**Nota:** el worktree contiene otros `M/??` preexistentes ajenos (middlewares/rutas API, workers/collaboration, docs/ops/infra, training, etc.) no realizados ni atribuidos a esta iteración.

---

## 4. Lo que falta para llegar al 100% (por áreas/gates)

> “100%” = gates aplicables en `docs/PRODUCTION_GATES.md` con evidencia verificable (incluida validación externa/producción) y autorizaciones humanas. No hay porcentaje global de producción declarado.

| Área / Gates | Faltante concreto |
|---|---|
| **Atomicidad e integridad** (G4, G5, G8) | Patrón intención/recibo idempotente y atomicidad por paso para `run/tick`, `cycles/run`, `supervise`, dispatch/cola/receipts/outbox; cubrir todos los caminos (objetivo/tarea/evento/decisión/outbox/mensajería/mantenimiento) en PG y SQLite; pruebas de fallo/rollback inyectado demostrando todo-o-nada y no divergencia auth↔estado↔journal↔outbox. |
| **Journal y auditoría** (G6, G8, G18) | Hash-chain verificable (prev/hash/secuencia) eventos/decisiones, append-only/inmutabilidad reforzada, secuencia unificada, reconciliación completa, evidencia independiente verificable de resultados y auditoría integral encadenada. |
| **PostgreSQL real y datos** (G4) | Ejecución con BD aislada: migraciones 0019/0020, persistencia completa, concurrencia/claims/leases/fencing, recuperación tras interrupciones, idempotencia sin duplicados, paridad SQLite/PG y drills backup/restore donde aplique. |
| **Runtime distribuido y resiliencia** (G8, G18) | Procesos independientes contra PG real y multi-host autorizado; despacho continuo 30 workers, expiración/reasignación segura, anti-workers obsoletos, persistencia tras reinicios; coordinación segura demostrada de 30 workers (no afirmar sin evidencia). |
| **Operación supervisada** (G7, G8, G18, G20) | Supervisión continua, health/metrics/logs estructurados+alertas, recuperación cerrada end-to-end, promoción gobernada, observabilidad centralizada, SLO/runbooks validados. |
| **Mensajería durable (P2, soporte G8/G18)** | Tabla dedicada de mensajes/ACK/reintentos/idempotencia persistente ilimitada/orden/obsolescencia/retención segura (hoy: eventos en journal, idempotencia limitada). |
| **Dispatcher/supervisor multi-host (P3, soporte G8/G18)** | Registro de hosts/heartbeats, dispatcher-supervisor independiente, leases/fencing multi-host, observabilidad y control operativo. |
| **Seguridad e integraciones externas** (G5, G6, G15, G16, G20) | QvaPay (contrato/firma/webhooks/reconciliación), email/storage/adaptadores, inferencia privada autorizada, hardening perimetral real, gestión/rotación de secretos, CI seguridad y pruebas adversariales, con accesos/entornos autorizados. |
| **Staging/producción y release** (G1–G3, G7, G20, G21–G23 según aplique) | CI/CD, entornos autorizados, despliegue controlado, rollback probado, configuración por entorno sin dependencias temporales, evidencia de aceptación. |
| **Modelo/datos/propiedad intelectual** (G9–G14, G17, G19; fuera de esta línea) | **No ejecutado (excluido).** Entrenamiento/evaluación/publicación solo con autorización expresa; GPU.ai únicamente, ≤25 USD; corpus aprobado/verificado; HF canónico privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` solo con artefactos aprobados.

---

## 5. Bloqueos y autorizaciones pendientes

| Bloqueo / autorización | Impacto | Desbloqueo requerido |
|---|---|---|
| PostgreSQL de pruebas aislado no disponible en esta sesión (`TEST_DATABASE_URL`/`AXYRON_TEST_DATABASE_URL`) | No revalidación de Bloque 3 ni paridad/concurrencia/recuperación real en PG | Provisión/credenciales de BD aislada autorizada (no producción) |
| Sin entorno multi-host/procesos distribuidos contra PG real | Bloque 4/P3 no cerrables; no afirmar 30 workers distribuidos | Infra/hosts autorizados y ejecución supervisada |
| Autorización para despliegue/reinicio/cambios de infra real | Staging/prod, drills reales, hardening perimetral efectivo no ejecutables | Aprobación explícita y acceso controlado |
| Secretos/credenciales e integraciones (QvaPay, email, storage, inferencia) y docs oficiales | G5/G15/G16/G20 no cerrables end-to-end | Accesos/entornos autorizados y contratos validados |
| Autorizaciones independientes: entrenamiento, evaluación, publicación | G9–G14/G19 bloqueados por gobernanza (y excluidos de alcance) | Aprobación expresa; GPU.ai únicamente, ≤25 USD, datos aprobados |
| Complejidad de refactor transaccional, mensajería durable y hash-chain | Riesgo de regresión transversal | Implementación incremental con pruebas de rollback/cadena/concurrencia y revisión |

---

## 6. Commits y acciones operativas

- **Commits realizados:** 0.
- **Cambios:** no commiteados (esta iteración: P1 atómico en rutas/store/exports; ver sección 3).
- **No realizado:** despliegue, reinicio de servicios, modificación de infraestructura/DNS/TLS/BD/contenedores reales, contratación de GPU, ejecución de entrenamiento.

---
*Documento basado en evidencia local ejecutada; actualizar con commits, resultados adicionales y evidencias de entorno autorizado (PostgreSQL real, distribuido, staging/producción) a medida que se consoliden.*
