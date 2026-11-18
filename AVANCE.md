# AVANCE — AXYRON ATOMIC AEE (Consolidación, Integridad y Operación)

**Fecha:** 2026-11-18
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
| 3. PostgreSQL real | Preparado y revalidado localmente en esta iteración (aislado) | 40% (preparado) | **Sí** (global 468/468; integración PG 185/185; sin staging/gestionado) |
| 4. Runtime distribuido | Preparado, evidencia local parcial | 35% | **Parcial** (2 procesos SQLite previo); **No** en PG/multi-host/30 workers |
| 5. Operación supervisada | Parcial | 35% | Parcial (health/métricas/supervisión/control gobernado) |

**Avance global real estimado: ~36%** (núcleo/coordinación y nuevas mutaciones gobernadas atómicas en rutas críticas probados localmente; atomicidad end-to-end de ejecución/cola, mensajería durable, journal hash-chain, PostgreSQL gestionado/staging y distribución multi-host/30 workers siguen pendientes).

### Bloque 1 — Atomicidad transaccional (prioridad máxima)
- **Previo (validado antes):** transición administrativa de worker unificada consume autorización + mutación en la misma transacción con rollback conjunto (PG mismo cliente/tx; SQLite tx governance reutilizable) en `POST /api/aee/orchestration/workers/:workerId/transition`.
- **Esta iteración (P1, implementado):** fundación tx-aware para orquestación y atomicidad auth+mutación en rutas API críticas:
  - `createPostgresAeeOrchestrationOps(db)` y reutilización de cliente/tx en store PG; wrapper pool mantiene `BEGIN/COMMIT` propio para `createObjectiveBundle` (`packages/db/src/aee/postgres/orchestration-store.ts`, export en `packages/db/src/index.ts`).
  - Store SQLite de orquestación reutiliza transacción activa (`sqlite.inTransaction ? work() : sqlite.transaction(work).immediate()`) para composición (`packages/db/src/aee/sqlite/orchestration-store.ts`).
  - `withAuthorizedMutation` en API: consume `AuthorizationService.consumeForActionInTransaction` y ejecuta mutación de dominio en la **misma transacción física** (PG: `client` + `createPostgresGovernanceTransaction(client)` + `createPostgresAeeOrchestrationOps(client)`; SQLite: `governanceStore.transaction(...)` + stores SQLite) con rollback conjunto (`apps/api/src/routes/aee-orchestration.ts`).
  - Aplicado a: `POST /objectives` (submit), `POST /objectives/:id/messages` (envío), `POST /objectives/:id/pause|resume|cancel` (interrupciones). `getOrchestrator` read-path y rutas `run/cycles/supervise/worker-transition`/listados conservan su flujo existente.
  - Hardening auth 2026-11-18: bcrypt de registro/reset/login pasa a API async (no bloquea el event loop); el umbral de intentos de login se evalúa por `email + IP` y su lock asesor usa esa misma clave, por lo que un atacante desde otra IP no puede bloquear el acceso legítimo. El límite global por IP sigue siendo el control primario de fuerza bruta.
- **Iteración 2026-11-18:** contratos core (`core/state`, `core/actions`, `summary`) consumen autorización y, si la mutación protegida falla, la liberan mediante `releaseConsumed` (CAS con ventana temporal); preflight de `run`/`cycles/run` rechaza objetivos terminales/inexistentes antes de consumir; `CycleService.advance` detecta conflicto de versión capturada al inicio. Sigue siendo compensación, no atomicidad física única en SQLite.
- **Falta:** atomicidad compuesta para `run/tick`, `cycles/run`, `supervise` y paths de ejecución/cola/receipts/outbox (patrón intención/recibo idempotente por paso gobernado; `run` largo no viable en una tx única); eliminar ventanas consumo↔mutación restantes; pruebas de fallo/rollback inyectado por operación demostrando “todo o nada” y ausencia de divergencia autorización↔estado↔journal↔outbox en PG y SQLite.

### Bloque 2 — Journal y auditoría
- **Hecho:** journal durable de eventos y decisiones por objetivo, trazabilidad (asignaciones/fencing/leases/resultados), reconciliación/supervisión (`supervise`, `health`, `metrics`), verificación por hash SHA-256/canonización y tarea `result_verification`.
- **Falta (para 100% del área/gates G6,G8,G18):** hash-chain verificable (prev/hash/secuencia) para eventos/decisiones, inmutabilidad reforzada (esquema/guards append-only), identificación/secuencia unificada, reconciliación completa, evidencia independiente verificable de resultados y auditoría integral encadenada de operaciones administrativas/autónomas.

### Bloque 3 — PostgreSQL real
- **Preparado:** migraciones `0019`/`0020`/`0021`, stores/cola/orquestación PG (claims, leases/fencing, requeue/recovery), integración `packages/db/src/aee/postgres-orchestration.integration.test.ts`.
- **Estado (2026-11-18):** revalidado localmente con PostgreSQL aislado (no producción). Suite global con `TEST_DATABASE_URL`: **468/468 PASS, 0 SKIP**. Script por archivo `scripts/run-postgres-integration-tests.mjs --only=all`: **185/185 PASS** (db+api). Se creó un rol/DB temporal y se eliminó al terminar.
- **Falta (G4):** PostgreSQL gestionado/staging autorizado, backup/restore verificable, failover/recuperación operativa, migraciones sobre datos existentes y paridad multi-instancia real. La validación local no equivale a G4 en producción.

### Bloque 4 — Runtime distribuido
- **Evidencia local previa:** `multiprocess.test.ts` 1/1 PASS (2 procesos Node, SQLite/WAL, coordinación fenced, sin duplicados).
- **Preparado:** claims atómicos, leases, fencing, requeue/recovery, reconciliación durables.
- **Falta (G8,G18):** validación con procesos independientes contra PostgreSQL real y, con infra autorizada, multi-host; despacho continuo 30 workers, expiración/reasignación segura, protección ante workers obsoletos, persistencia tras reinicios; demostrar coordinación segura de 30 workers distribuidos (no afirmado).

### Bloque 5 — Operación supervisada
- **Hecho:** endpoints/rutas gobernadas de salud/métricas/supervisión y control administrativo; sin auto-habilitación.
- **Falta (G7,G8,G18,G20):** supervisión continua como servicio, logs estructurados/alertas operativas integradas, recuperación operativa cerrada end-to-end, promoción gobernada con evidencia, observabilidad centralizada y SLO/runbooks validados.

---

## 2. Pruebas ejecutadas

### Esta iteración (2026-11-18, sesión actual)
| Prueba / comando | Resultado | Notas |
|---|---|---|
| `npm run typecheck` (global, 10 workspaces) | **PASS** | `api`, `web`, `aee`, `aee-contracts`, `atomic-layers`, `db`, `gpu-bridge`, `gpu-orchestrator`, `payments`, `shared`. |
| `npm test` (global, 10 workspaces, sin PG) | **463 tests: 433 PASS, 30 SKIP, 0 FAIL** (exit 0) | `api` 83/2 skip; `web` 1; `aee` 172; `aee-contracts` 22; `atomic-layers` 10; `db` 74/27 skip; `gpu-bridge` 53/1 skip; `gpu-orchestrator` 10; `payments` 9; `shared` 1. |
| `TEST_DATABASE_URL=<PG aislado> npm test` (global) | **468 tests: 468 PASS, 0 SKIP, 0 FAIL** (exit 0) | `api` 83; `web` 1; `aee` 172; `aee-contracts` 22; `atomic-layers` 10; `db` 106; `gpu-bridge` 54; `gpu-orchestrator` 10; `payments` 9; `shared` 1. Rol/DB temporales eliminados. |
| `scripts/run-postgres-integration-tests.mjs --only=all` (PG aislado) | **185/185 PASS** (exit 0) | DB+API por archivo, DB temporal por test, sin skip; migraciones/ledger/colas/recovery/rate-limit PG. |
| `npm run build` (global) | **PASS** (exit 0) | `@axyron/api` typecheck/build y `@axyron/web` Vite build. |
| `npm test -w @axyron/aee` | **172/172 PASS** | Incluye compensación de autorización, preflight de ciclo y concurrencia por versión. |
| `npm test -w @axyron/api` | **81 PASS, 2 SKIP, 0 FAIL** sin PG; **83/83 PASS** con PG | Incluye rollback compensado de contratos core, cancelación idempotente y rate-limit de login por IP. |
| `npm test -w @axyron/db` | **74 PASS, 27 SKIP, 0 FAIL** sin PG; **106/106 PASS** con PG | Incluye idempotencia de ledger, migración `0021` e integración PG. |
| `npm run typecheck -w @axyron/db` | **PASS** | Incluye `sameOptional` en ledger. |
| `npm run typecheck -w @axyron/aee` | **PASS** | Incluye el ajuste de concurrencia por versión en `CycleService`. |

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

**No ejecutadas:** PostgreSQL gestionado/staging, validación distribuida multi-host, E2E/staging/producción, drills backup/restore reales, pruebas de seguridad externas, despliegues/reinicios, carga/fault-injection.

---

## 3. Archivos principales

### Modificados en esta iteración (2026-11-18: contratos, compensación, ledger, ciclo, arranque productivo)
- `apps/api/src/lib/env.ts` — detección unificada `APP_ENV`/`NODE_ENV` para producción y test.
- `apps/api/src/lib/production-config.ts` — falla en arranque si `NODE_ENV=production`/`APP_ENV=production` con SQLite, driver explícito no PG, sin `TRUST_PROXY_HEADERS=true` o sin email Resend/`APP_BASE_URL` HTTPS válidos.
- `apps/api/src/node-server.ts` — valida email de producción antes de inicializar DB/servir.
- `apps/api/src/app.ts`, `apps/api/src/middleware/rate-limit.ts`, `apps/api/src/routes/auth.ts`, `apps/api/src/lib/gpu.ts` — usan la detección de producción unificada; evitan tokens dev/adapter de test si `NODE_ENV=production`.
- `apps/api/src/lib/production-config.test.ts` — cobertura de `NODE_ENV=production`, driver explícito SQLite, proxy de confianza y email inseguro/incompleto.
- `apps/api/src/lib/auth.ts` — variantes async de bcrypt para no bloquear el event loop.
- `apps/api/src/routes/auth.ts` — registro/reset/login con bcrypt async; lockout de login por `email + IP` en lugar de solo email.
- `apps/api/src/app.test.ts` — test de que 10 fallos desde una IP no bloquean el login correcto desde otra.
- `OWNER_ACTION_REQUIRED.md` — corrige `TRUST_PROXY` a `TRUST_PROXY_HEADERS=true`.
- `docs/OWNER_ACTION_REQUIRED.md`, `docs/AUDIT_EVIDENCE.md` — alinean proxy confiable, email obligatorio en producción y login con email verificado.
- `apps/api/src/routes/aee-contracts.ts` — `withContractAuthorization` envuelve `core/state`, `core/actions` y `summary`; libera la autorización consumida (`releaseConsumed`) si la mutación protegida falla.
- `apps/api/src/aee-contracts.test.ts` — prueba de rollback compensado de autorización; resource id alineado con la ruta (`core`).
- `packages/aee/src/authorization/service.ts` — `releaseConsumed` (CAS `consumed → approved`, ventana temporal, validación de actor/nonce).
- `packages/aee/src/authorization/service.test.ts` — cobertura de compensación y límites de ventana.
- `packages/aee-contracts/src/governance.ts` — contrato `releaseConsumedAuthorizationRequest`.
- `packages/db/src/governance/sql-store.ts` — implementación SQLite/PG de liberación de autorización consumida.
- `apps/api/src/routes/aee-orchestration.ts` — preflight (`objective_terminal`, `objective_not_found`) e `installWorkerCatalog` antes del consumo en `run`/`cycles/run`.
- `packages/aee/src/cycle/service.ts` — concurrencia optimista por versión capturada al inicio de `advance`; evita dos transiciones sobre la misma versión.
- `packages/aee/src/cycle/service.test.ts` — tests de ciclo alineados con autorización en `create`; conteo de consumo transaccional real.
- `packages/db/src/ledger.ts` — idempotencia normaliza `refType`/`refId` nulos vs. ausentes (`sameOptional`).
- `packages/db/src/db.test.ts` — migración `0021_login_attempts_rate_limit_idx` y longitud dinámica de migraciones.
- `apps/api/src/inference-jobs-transactional.test.ts` — cancelación SQLite confirma estado terminal del proveedor antes de liberar.
- `apps/api/src/routes/billing.ts` — corrección de typo `qvaPayAuthFromEnv` → `qvapayAuthFromEnv`.

### Modificados en la iteración previa (P1 atomicidad)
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
| **PostgreSQL real y datos** (G4) | La BD aislada ya pasó migraciones, concurrencia/claims/leases/fencing, recuperación e idempotencia local (468/468; 185/185). Falta PostgreSQL gestionado/staging, migración de datos existentes, backup/restore verificado, failover y paridad multi-instancia real. |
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
| PostgreSQL gestionado/staging autorizado no disponible | G4 no puede cerrarse con backup/restore, failover y datos existentes; la validación local aislada no lo sustituye | Provisión/credenciales de staging o PG gestionado autorizado (no producción) |
| Sin entorno multi-host/procesos distribuidos contra PG real | Bloque 4/P3 no cerrables; no afirmar 30 workers distribuidos | Infra/hosts autorizados y ejecución supervisada |
| Autorización para despliegue/reinicio/cambios de infra real | Staging/prod, drills reales, hardening perimetral efectivo no ejecutables | Aprobación explícita y acceso controlado |
| Secretos/credenciales e integraciones (QvaPay, email, storage, inferencia) y docs oficiales | G5/G15/G16/G20 no cerrables end-to-end | Accesos/entornos autorizados y contratos validados |
| Autorizaciones independientes: entrenamiento, evaluación, publicación | G9–G14/G19 bloqueados por gobernanza (y excluidos de alcance) | Aprobación expresa; GPU.ai únicamente, ≤25 USD, datos aprobados |
| Complejidad de refactor transaccional, mensajería durable y hash-chain | Riesgo de regresión transversal | Implementación incremental con pruebas de rollback/cadena/concurrencia y revisión |

---

## 6. Commits y acciones operativas

- **Commits realizados:** 0.
- **Cambios:** no commiteados (iteración actual: compensación de autorización en contratos, preflight de orquestación, concurrencia de ciclo, idempotencia de ledger, hardening de arranque productivo y auth, y ajustes de tests; ver sección 3).
- **Verificación local:** `npm run typecheck` PASS; `npm run build` PASS; `npm test` 463 tests, 433 PASS, 30 SKIP, 0 FAIL (sin PG); `TEST_DATABASE_URL=<PG aislado> npm test` 468/468 PASS; integración PG por archivo 185/185 PASS. Sin skips con PG.
- **No realizado:** despliegue, reinicio de servicios, modificación de infraestructura/DNS/TLS/BD/contenedores reales, contratación de GPU, ejecución de entrenamiento.

---
*Documento basado en evidencia local ejecutada; actualizar con commits, resultados adicionales y evidencias de entorno autorizado (PostgreSQL real, distribuido, staging/producción) a medida que se consoliden.*
