# AEE Central Orchestration Engine

**Estado:** implementación local gobernada del motor central del AEE, integrada sobre contratos, catálogo de 30 trabajadores, cola durable, servicios de autorización/evidencia/ciclo existentes y ejecución real de los 30 contratos de trabajadores en proceso. **No se han ejecutado efectos reales de infraestructura, entrenamiento, despliegue, publicación o mutación de pesos.**

## Capacidades implementadas

- **Orquestador central:** `packages/aee/src/orchestration/orchestrator.ts` recibe objetivos, persiste plan/DAG, ejecuta ciclos autónomos acotados, coordina dependencias, interrupciones, supervisión, mensajes durables y registra decisiones/eventos.
- **Planificador inteligente (determinista y gobernado):** `packages/aee/src/orchestration/planner.ts` descompone objetivos en DAGs validados. Soporta pasos explícitos en `metadata.steps` y plantillas por tipo; detecta dependencias desconocidas, duplicadas, ciclos y exige verificación independiente cuando corresponde. Asigna `preferredWorkerId` según `AEE_TASK_ROUTES` (`packages/aee/src/orchestration/task-routing.ts`).
- **Motor de ejecución:** `packages/aee/src/orchestration/execution-engine.ts` construye payloads con resultados de dependencias, asigna trabajadores dinámicamente por capacidad/riesgo/carga/preferencia, reclama tareas específicas con lease/fencing, ejecuta handlers, verifica resultados, completa/falla y permite recuperación. Notifica asignaciones (`onAssigned`) para journalizar `task.assigned` con `fencingToken` y `leaseExpiresAt`.
- **Integración de los 30 workers:** `packages/aee/src/orchestration/worker-handlers.ts` (`createWorkerTaskHandlers`) mapea tipos de tarea del plan a `taskType` de contrato, construye inputs estrictos por worker, ejecuta `AeeWorkerOrganization.executeContractTask(...)` con `createAeeEngineInvoker`, envuelve resultados con `ok/mode/checks`/evidencia y aplica verificación estructural con `AeeResultVerifier`. La API registra estos handlers mediante `getOrchestrator(actorId)`.
- **Asignación dinámica de trabajadores:** selección entre trabajadores habilitados del catálogo aprobado, respetando `requiredCapabilities`, riesgo (`RISK_RANK`) y prohibiciones canónicas. No auto-habilita trabajadores ni concede permisos.
- **Paralelismo y dependencias:** tareas `read_only`/`proposal` independientes se ejecutan con concurrencia acotada; tareas `controlled_write` se ejecutan en serie dentro del ciclo. Las dependencias bloquean hasta resultados verificados.
- **Seguimiento de estado y progreso:** estados `planned/running/paused/blocked/completed/failed/canceled` para objetivos y `pending/queued/running/completed/failed/blocked/canceled` para tareas; progreso agregado por objetivo.
- **Recuperación y supervisión:** reintentos acotados, re-encolado de `dead_letter` cuando procede, reconciliación de tareas faltantes en cola (`queue_task_missing`), `supervise()` para reaper de leases y recuperación de objetivos con intentos agotados o bloqueos no recuperables. `tick` trata conflictos CAS como no-progreso en lugar de lanzar error, permitiendo coordinación multiproceso.
- **Mensajes entre trabajadores:** `sendWorkerMessage` / `listWorkerMessages` persisten mensajes como eventos `worker.message` en `aee_objective_events`, con `messageId`, idempotencia, ACL de colaboración de equipos (`assertAeeWorkerTeamsCanCollaborate`), `fromWorkerId`/`fromTeam`/`toWorkerId`/`toTeam`/`kind`/`payload`. No existe tabla dedicada de mensajes.
- **Verificación de resultados:** `packages/aee/src/orchestration/verification.ts` valida envoltorio, campos requeridos, canonización acotada y hash SHA-256; `result_verification` recomputa hashes de resultados dependientes y registra `producerWorkerId`/`targetHashes`/`recomputedHash`.
- **Observabilidad:** `metrics()` y `health()` exponen contadores agregados de objetivos/tareas, tareas stale/dead-letter y backlog de leases vencidos por objetivo.
- **Ciclos autónomos:** `runObjective` y `runAutonomousCycles` ejecutan ondas acotadas por ciclos; `runAutonomousCycles` incluye objetivos `blocked` para reanudación/recovery.
- **Trazabilidad:** decisiones y eventos para envío, planificación, encolado, asignación, ejecución, verificación, reintentos, recuperación, supervisión, interrupciones, mensajes, bloqueo, completado y fallo.

## Ejecución local gobernada

Los handlers por defecto de `handlers.ts` siguen siendo locales y deterministas para planificación/verificación declarativa. Los handlers de workers (`worker-handlers.ts`) ejecutan la lógica real de cada contrato de worker con invocadores de motores gobernados; no realizan crawling externo, escaneos activos, entrenamiento, aprovisionamiento GPU, despliegue, publicación ni mutación de pesos/modelos. El motor permite registrar handlers adicionales mediante `registerHandler`; cualquier handler con efectos reales debe permanecer fuera de permisos concedidos y bajo autorización/gobernanza explícita.

## Integración con implementaciones existentes

- Cola durable y trabajadores: `packages/db` (`aee_worker_tasks`, `aee_workers`) con `claimTask` y `requeue` (SQLite/Postgres) sin duplicar el runtime de colas.
- Catálogo y contratos de trabajadores: `@axyron/aee-contracts` y 30 trabajadores en 10 equipos con `AeeWorkerOrganization` y colaboración.
- Motores: `createAeeEngineInvoker` conecta la ejecución de workers con los 10 motores existentes y sus restricciones de riesgo.
- Gobernanza/autorización: rutas de orquestación consumen autorizaciones de contrato (`AuthorizationService.consumeForAction`) para mutaciones administrativas.
- Canonización/hash: reutiliza `hashCanonical` del módulo de gobernanza.

## Persistencia

- **SQLite:** migrador embebido incluye `0020_aee_orchestration`; store `createSqliteAeeOrchestrationStore`.
- **PostgreSQL:** migración `packages/db/migrations/sql/0020_aee_orchestration.sql`; store `createPostgresAeeOrchestrationStore`. Validado en PostgreSQL real local (`127.0.0.1:5432`, DB/rol de test) para migración, persistencia de objetivo/tareas/eventos/mensajes y concurrencia con fencing.
- **Memoria en proceso:** `InMemoryAeeOrchestrationStore` para pruebas y uso local acotado.

## API administrativa

Montada en `/api/aee/orchestration` (admin + `admin:write` para mutaciones + autorización consumida):
- `GET /objectives`
- `POST /objectives`
- `GET /objectives/:id`
- `GET /objectives/:id/messages`
- `POST /objectives/:id/messages` (acción `worker_message_send`)
- `POST /objectives/:id/run`
- `POST /objectives/:id/pause`
- `POST /objectives/:id/resume`
- `POST /objectives/:id/cancel`
- `POST /objectives/:id/supervise` (acción `objective_supervise`)
- `POST /cycles/run`
- `GET /metrics`
- `GET /health`

## Evidencia verificada (local)

- `@axyron/aee`: 169/169 tests; incluye integración worker real (3), multiproceso real con dos procesos hijos (1), routing/handlers/orquestación y suites previas.
- `@axyron/aee-contracts`: 22/22 tests.
- `@axyron/db`: 106/106 tests con `TEST_DATABASE_URL` PostgreSQL local, incluyendo `postgres-orchestration.integration.test.ts` (3).
- `apps/api`: 75/75 tests, incluyendo `aee-orchestration.test.ts` (1) para envío, ejecución, mensajes durables, idempotencia y supervisión.
- Suite completa del repositorio: 457/457 tests en 10 workspaces con PostgreSQL de test configurado.
- `npm run typecheck`: OK en todas las workspaces.

## Límites y pendientes

- Sin ejecución distribuida multi-host validada ni dispatch autónomo a hosts remotos supervisados; los workers ejecutan en proceso mediante handlers/orquestador local y se coordina multiproceso por cola durable/fencing.
- No hay proceso supervisor/worker independiente desplegado fuera de `runObjective`/ciclos API; la coordinación compuesta autorización+mutación mantiene las limitaciones ya documentadas.
- No hay tabla dedicada de mensajes; la idempotencia de mensajes consulta los últimos 500 eventos del objetivo.
- La ejecución de workers es gobernada/local y no realiza efectos reales externos, entrenamiento, publicación, despliegue, aprovisionamiento GPU ni mutación de pesos.
- Persistencia/colas PostgreSQL validadas en entorno de test local aislado; validación productiva externa sigue pendiente.
