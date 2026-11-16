# AEE Central Orchestration Engine

**Estado:** implementación local gobernada del motor central del AEE, integrada sobre contratos, catálogo de 30 trabajadores, cola durable y servicios de autorización/evidencia/ciclo existentes. **No se han ejecutado efectos reales de infraestructura, entrenamiento, despliegue, publicación o mutación de pesos.**

## Capacidades implementadas

- **Orquestador central:** `packages/aee/src/orchestration/orchestrator.ts` recibe objetivos, persiste plan/DAG, ejecuta ciclos autónomos acotados, coordina dependencias, interrupciones y registra decisiones/eventos.
- **Planificador inteligente (determinista y gobernado):** `packages/aee/src/orchestration/planner.ts` descompone objetivos en DAGs validados. Soporta pasos explícitos en `metadata.steps` y plantillas por tipo (seguridad, investigación, evaluación, aprendizaje, entrenamiento-readiness, experimentación, recuperación, evolución/código, genérico). Detecta dependencias desconocidas, duplicadas, ciclos y exige verificación independiente cuando corresponde.
- **Motor de ejecución:** `packages/aee/src/orchestration/execution-engine.ts` construye payloads con resultados de dependencias, asigna trabajadores dinámicamente por capacidad/riesgo/carga/preferencia, reclama tareas específicas con lease/fencing, ejecuta handlers, verifica resultados, completa/falla y permite recuperación.
- **Descomposición y dependencias:** contratos y utilidades DAG en `packages/aee-contracts/src/orchestration.ts` (`assertAeeTaskGraph`, progreso, estados de objetivo/tarea).
- **Asignación dinámica de trabajadores:** selección entre trabajadores habilitados del catálogo aprobado, respetando `requiredCapabilities`, riesgo (`RISK_RANK`) y prohibiciones canónicas. No auto-habilita trabajadores ni concede permisos.
- **Paralelismo seguro:** tareas `read_only`/`proposal` independientes se ejecutan con concurrencia acotada; tareas `controlled_write` se ejecutan en serie dentro del ciclo. Las dependencias bloquean hasta resultados verificados.
- **Seguimiento de estado y progreso:** estados `planned/running/paused/blocked/completed/failed/canceled` para objetivos y `pending/queued/running/completed/failed/blocked/canceled` para tareas; progreso agregado por objetivo.
- **Prioridades:** prioridad de objetivo (0–100) y prioridad de tarea; la selección de tareas listas y de objetivos en ciclos autónomos prioriza mayor prioridad.
- **Recuperación de fallos:** reintentos acotados por política de verificación (`maxRetries`), re-encolado de `dead_letter` cuando procede, y fallo/bloqueo con decisión registrada cuando se agotan intentos o hay dependencias fallidas.
- **Interrupciones:** pausa, reanudación y cancelación de objetivos con actor/razón y registro de decisión/evento.
- **Verificación de resultados:** `packages/aee/src/orchestration/verification.ts` valida envoltorio, campos requeridos, canonización acotada y hash SHA-256; las tareas de `result_verification` realizan revisión independiente determinista y recomputan hashes de resultados dependientes.
- **Memoria de ejecución:** resultados y hashes en tareas, y journal durable/local de eventos y decisiones por objetivo (`aee_objective_events`, `aee_objective_decisions` en adaptadores persistentes).
- **Ciclos autónomos:** `runObjective` y `runAutonomousCycles` ejecutan ondas acotadas por ciclos, detienen por estado terminal, pausa, ausencia de progreso o presupuesto de ciclos.
- **Trazabilidad:** decisiones y eventos para envío, planificación, asignación implícita, ejecución, verificación, reintentos, recuperación, interrupciones, bloqueo, completado y fallo.

## Ejecución local determinista (handlers)

Los handlers por defecto (`packages/aee/src/orchestration/handlers.ts`) son **locales y deterministas**: analizan metadatos declarados del objetivo/tarea, validan estructura/procedencia declarada, comparan métricas baseline/candidate, planifican pruebas, generan propuestas acotadas y verifican hashes. No realizan crawling externo, escaneos activos, entrenamiento, aprovisionamiento GPU, despliegue, publicación ni mutación de pesos/modelos. El motor permite registrar handlers adicionales mediante `registerHandler`; cualquier handler con efectos reales debe permanecer fuera de permisos concedidos y bajo autorización/gobernanza explícita.

## Integración con implementaciones existentes

- Cola durable y trabajadores: `packages/db` (`aee_worker_tasks`, `aee_workers`) con nuevas operaciones `claimTask` y `requeue` (SQLite/Postgres) sin duplicar el runtime de colas.
- Catálogo y políticas de trabajadores: `@axyron/aee-contracts` y registro existente de 30 trabajadores en 10 equipos.
- Gobernanza/autorización: rutas de orquestación consumen autorizaciones de contrato (`AuthorizationService.consumeForAction`) para mutaciones administrativas, igual que rutas existentes.
- Canonización/hash: reutiliza `hashCanonical` del módulo de gobernanza.

## Persistencia

- **SQLite:** migración `0019_aee_orchestration` (migrador embebido) y `packages/db/migrations/sql/0019_aee_orchestration.sql`; store `createSqliteAeeOrchestrationStore`.
- **PostgreSQL:** store `createPostgresAeeOrchestrationStore` y migración SQL equivalente; paridad de comportamiento sujeta a validación en entorno PostgreSQL real.
- **Memoria en proceso:** `InMemoryAeeOrchestrationStore` para pruebas y uso local acotado.

## API administrativa

Montada en `/api/aee/orchestration` (admin + `admin:write` para mutaciones + autorización consumida):
- `GET /objectives`
- `POST /objectives`
- `GET /objectives/:id`
- `POST /objectives/:id/run`
- `POST /objectives/:id/pause`
- `POST /objectives/:id/resume`
- `POST /objectives/:id/cancel`
- `POST /cycles/run`

## Límites y pendientes

- Sin ejecución distribuida multi-host validada; el despacho operativo depende de workers habilitados y runtimes/hosts supervisados.
- Los handlers por defecto son deterministas/locales; no sustituyen inferencia/modelos, análisis externo ni herramientas operativas reales.
- PostgreSQL: adaptadores añadidos, pero la validación de paridad/producción requiere entorno PostgreSQL real.
- La habilitación de trabajadores sigue siendo una acción gobernada; el orquestador no auto-escala infraestructura ni auto-aprueba cambios.
- La coordinación con autorizaciones y mutaciones compuestas mantiene las limitaciones de atomicidad ya documentadas en el AEE; no se afirma producción autónoma.
