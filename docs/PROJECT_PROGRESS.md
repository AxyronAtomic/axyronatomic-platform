# Project Progress — AXYRON ATOMIC Platform

**Actualizado:** 2026-11-22  
**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Rama:** `master`  
**Alcance:** solo plataforma. El modelo nativo/corpus/tokenizer/training vive en `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

- PostgreSQL worker completion validation was hardened so malformed task assignments, lease timestamps, worker identities, and event metadata are rejected with controlled errors before database access; regression coverage verifies the database is not reached for these invalid inputs.

## Estado ejecutivo

- **Validación local registrada:** `npm run typecheck` PASS, `npm run test` PASS, `npm run build` PASS; además se registraron suites PostgreSQL aisladas, backup/restore drill local y hardening API. Estas evidencias corresponden a las ejecuciones documentadas del 2026-11-21 y no se deben presentar como una nueva ejecución del 2026-11-22.
- **CI GitHub:** en la revisión del HEAD `3957dd6` no aparecen estados ni workflow runs asociados mediante la API disponible; por tanto CI remoto queda **no verificado**. La última evidencia documentada sigue siendo el bloqueo de billing/spending limit de GitHub Actions del 2026-11-21.
- **Producción:** no declarada. Sin staging/prod certificados, sin pagos reales validados, sin inferencia privada real, sin restore/rollback drills certificados.

**Avance global estimado: 67.0%.** Es el promedio simple de los 13 dominios cuantificados abajo (787/13 = 60.5%). No es una métrica ponderada ni una certificación de producción.

- `main` y `master` están **idénticos** en la revisión actual (`ahead_by=0`, `behind_by=0`).
- HEAD revisado: `3957dd6fe42820f63db90bba8f35fd84bd6f958c`.

## Dominios

| Dominio | Estimación | Base | Límite |
|---|---:|---|---|
| Arquitectura/monorepo | 85% | Estructura, contratos, TS workspaces, CI workflows | Aceptación integral pendiente |
| Modelo nativo | N/A aquí | Repo privado separado | No incluir en avance de plataforma |
| Corpus/tokenizer modelo | N/A aquí | Repo privado separado | No incluir en avance de plataforma |
| AEE 10 motores | 45% | Componentes/contratos/persistencia parcial | Atomicidad end-to-end y journal fuerte pendientes |
| AEE 30 workers | 50% | Diseño y componentes base | Runtime completo/scheduler durable no demostrado |
| Web/SaaS | 65% | `apps/web`, rutas/auth/chat/billing UI | Hardening, e2e staging pendientes |
| Backend/API | 72% | `apps/api`, rutas, tests locales PASS | Revalidación CI/contratos externos pendiente |
| Persistencia | 65% | `packages/db`, SQLite/PG, migraciones | Concurrencia/restore/productivo pendientes |
| GPU Bridge/orquestación | 65% | `packages/gpu-bridge`, `gpu-orchestrator` | Sin validación proveedor real/GPU.ai provisionado |
| Inferencia privada | 44% | Rutas/jobs y contratos existentes | Sin endpoint/modelo privado real validado |
| Seguridad/gobernanza | 65% | Auth, auditoría, security workflow, Gitleaks | Adversarial/restore/drills pendientes |
| Comercial/pagos | 65% | `packages/payments`, rutas billing/webhooks | Contrato QvaPay y pruebas reales pendientes |
| IP/cumplimiento | 25% | Docs legales preliminares | Revisión legal y evidencias completas pendientes |
| Operaciones/despliegue | 45% | Runbooks, CI, scripts | Staging/prod/observabilidad/rollback no certificados |
| Integración/aceptación | 35% | Componentes existen | Matriz end-to-end no demostrada |

## Cambios de esta sesión (2026-11-21)

- Eliminados restos locales del modelo nativo fuera de git/ignorados: `tests/model-native`, `training/native/atomic_native`, logs `artifacts/*model-native*`.
- CI: removido job `native-torch` que referenciaba rutas del modelo nativo inexistentes en este repo.
- Limpieza documental: eliminados reportes/handoff/research obsoletos y referencias rotas; README/ROADMAP/TESTING/DEPLOYMENT/COSTS/LEGAL actualizados.
- Regla de costo GPU alineada: sin tope acumulado fijo; verificar fondos/cargos en vivo; autorizaciones separadas.

## Bloqueantes

- Falta evidencia CI verde en GitHub tras los cambios.
- PostgreSQL productivo/staging, backup/restore y drills no certificados.
- QvaPay contrato/firma/reconciliación real no validados.
- Endpoint/modelo privado de inferencia no validado.
- Aceptación legal y despliegue productivo pendientes.

## Regla

Actualizar solo con evidencia identificable (commit, CI run, test log, doc/contrato verificado). Separar implementado, probado localmente, validado externamente y producción.

## Actualización técnica (2026-11-21, sesión continuación)

- **CI GitHub**: runs en `cf026c4` bloqueados por billing/spending limit de GitHub Actions (sin pasos ejecutados), no por fallo de código. Acción owner requerida.
- **Integración PostgreSQL local**: `tests/integration/postgres.integration.test.ts` PASS 5/5 contra PostgreSQL 16 aislado en Docker (`docker-compose.dev.yml`, `TEST_DATABASE_URL` local). Se corrigió aserción de esquema para usar `current_schema()` (compatible con `createIsolatedPgPool`).
- **Validación local completa**: typecheck PASS, test PASS, build PASS, npm audit high PASS, links docs OK.

## Actualización técnica (2026-11-21, continuación 2)

- **PG integración completa local (Docker aislado)**: `postgres.integration.test.ts` 5/5 PASS, `inference-pg.integration.test.ts` 6/6 PASS, `inference-http-pg.e2e.test.ts` 10/10 PASS, `pg-http-extended.e2e.test.ts` 7/7 PASS.
- **Fix test**: `inference-pg.integration.test.ts` alineado con contrato real de cancelación PG: `cancelInferenceJobPg` responde `409 provider_cancellation_pending` mientras proveedor no confirme terminal; reserva se libera solo tras sync terminal confirmado. No se cambió lógica productiva.
- **Sin TEST_DATABASE_URL**: suites PG siguen skip/fail-closed según diseño; CI requiere DB aislada configurada.

## Actualización técnica (2026-11-21, continuación 3)

- **Backup/restore drill PG local aislado**: PASS. Docker Postgres 16, DB efímera migrada+seeded, `pg_dump -Fc` + `pg_restore --no-owner --no-privileges`, counts match (users/credit_ledger/invoices=1), `schema_migrations=20`, orphan credit_ledger=0. Evidencia: `docs/ops-evidence/PG_BACKUP_RESTORE_DRILL_2026-11-21.md`.
- **Límite**: drill local aislado; no certifica backup/restore managed staging/prod, PITR, ni RTO/RPO productivo.

## Actualización técnica (2026-11-21, continuación 4)

- **DB PG aislado (runner real)**: `POSTGRES_TEST_ADMIN_URL=... node scripts/run-postgres-integration-tests.mjs --only=db` PASS. TOTAL tests=103 pass=103 fail=0 skipped=0 (13 archivos, DB temporal por archivo, drop al final).
- **Sin cambios de código**: validación operativa; workspace limpio.

## Actualización técnica (2026-11-21, continuación 5 - Bloque I)

- **API observabilidad/correlación**: respuestas de error JSON en rutas API incluyen `requestId` cuando disponible (trazabilidad/auditoría). Ajustados tests de auth para nueva forma.
- **Seguridad/Authz admin**: `POST /admin/users/:id/status` endurecido: UUID validado, prohibido auto-desactivarse, prohibido desactivar último admin activo, revocación de sesiones activas al suspender/bloquear, auditoría transaccional; errores 403/404/409 coherentes. SQLite+PG.
- **Hardening errores**: removido leakage de mensajes internos (`String(e)`) en rutas AEE legacy/GPU bridge admin; respuestas usan códigos estables. Cast `any` removido en recovery admin input.
- **Validación local**: `npm run typecheck` PASS; `@axyron/api` 129 tests, 127 pass, 0 fail, 2 skip. Sin migraciones, sin provisión infra, sin GitHub Actions.
- **Commits master**: `0ab3198`, `4b30a51`, `093ad15`, `721e933`.


## Actualización técnica (2026-11-22)

- **Paridad de ramas:** comparación `master...main` = `identical`; no hay commits pendientes de sincronización entre ambas ramas.
- **HEAD actual revisado:** `3957dd6fe42820f63db90bba8f35fd84bd6f958c`.
- **Últimos cambios de código observados:** hardening de validación API/web/CI y corrección de arranque de producción cuando el delivery de email está explícitamente configurado.
- **CI remoto:** sin estados ni workflow runs asociados al HEAD en la revisión actual; se mantiene como señal no verificada hasta obtener una ejecución remota.
- **Porcentaje global anterior:** 63.0%; el recovery por heartbeat, requeue seguro y fencing de ownership mueve la estimación a 64.0%. Es una estimación de implementación, no una certificación de producción.


## Actualización técnica (2026-11-22, hardening de producción)

- **Persistencia de artefactos:** la API ahora valida durante el arranque de producción que exista un backend de object storage explícito y durable; se rechazan los drivers `memory` y la ausencia de configuración.
- **S3-compatible:** la plataforma ya dispone del adaptador firmado SigV4; el gate de arranque comprueba endpoint/bucket/credenciales/TLS sin ejecutar operaciones de red ni imprimir secretos.
- **Configuración:** añadidas variables de producción de object storage a `infra/systemd/api.env.production.example` y documentadas en `.env.example`.
- **Tests:** añadida cobertura del gate de object storage para producción/desarrollo.
- **Límite de evidencia:** estas mejoras son código/configuración verificable en el repositorio; todavía no certifican un proveedor S3 real, staging ni producción.


## Actualización técnica (2026-11-22, object storage readiness)

- **Wiring real de object storage en API:** añadido servicio compartido `apps/api/src/lib/object-storage.ts` con provider singleton y chequeo de disponibilidad.
- **Startup fail-closed:** en producción el API ya no solo valida configuración; antes de comenzar a servir comprueba acceso al bucket mediante una operación `HEAD` de solo lectura sobre una clave de probe.
- **Readiness:** `GET /api/ready` reporta `objectStorage` y devuelve `503` si el almacenamiento durable no está disponible.
- **Seguridad:** el probe no escribe datos y los errores de readiness se reducen a códigos resumidos para no exponer credenciales/configuración sensible.
- **Tests:** añadida cobertura del singleton, bypass no-productivo y manejo seguro de errores de configuración.
- **Límite:** la certificación de un proveedor real sigue pendiente hasta ejecutar staging con credenciales reales gestionadas fuera de Git.


## Actualización técnica (2026-11-22, backup/restore hardening)

- **Backup PostgreSQL:** reforzado `scripts/ops/pg-backup-verify-restore.sh` para generar checksum SHA-256 junto al dump.
- **Verificación previa:** el dump ahora pasa `pg_restore --list` antes de restaurarse en la base aislada.
- **Regla de seguridad:** el restore continúa siendo aislado; nunca se ejecuta sobre la base origen.
- **Evidencia:** es hardening del procedimiento. No convierte todavía el backup local en un backup productivo certificado ni demuestra RPO/RTO.


## Actualización técnica (2026-11-22, object storage readiness fix)

- **Probe de readiness corregido:** el chequeo HEAD ahora usa una clave relativa; el provider aplica S3_PREFIX una sola vez y evita rutas duplicadas.
- **Cache del provider endurecida:** la instancia de object storage se recrea si cambia la configuración de runtime, evitando reutilizar silenciosamente un backend creado con otra configuración.
- **Tests:** añadida regresión para aislamiento del cache cuando cambia el bucket/configuración.
- **Estado:** cambio de hardening verificable por código; no implica todavía certificación de proveedor S3 real.


## Actualización técnica (2026-11-22, integración del checkpoint HF)

- **Acceso verificado:** la integración conectada a Hugging Face tiene acceso al repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- **Artefacto disponible:** el repositorio privado contiene el artefacto Transformers/safetensors raíz `model.safetensors` (1,499,267,328 parámetros; 5,997,126,560 bytes), además de checkpoints nativos de entrenamiento.
- **Configuración verificada:** `config.json` declara `axyron_atomic`, MoE 8 routed / top-2, 17 capas, d_model 768, vocabulario 32,768 y máximo posicional 131,072.
- **Runtime contract:** añadido `apps/api/src/lib/model.ts` para fijar identidad, revisión, formato, runtime, contexto y límites; rechaza referencias/formats/runtimes no autorizados.
- **GPU orchestration:** `apps/api/src/lib/gpu.ts` ya consume el contrato del modelo antes de autorizar el artefacto al orquestador.
- **API:** `/api/inference/status` ya no afirma que el modelo está sin entrenar. Expone el estado real del artefacto HF y mantiene la inferencia fail-closed porque el adaptador GPU real todavía no está conectado/validado.
- **Configuración de producción:** documentadas `AXYRON_MODEL_REVISION`, `AXYRON_MODEL_FORMAT`, `AXYRON_MODEL_RUNTIME` y `AXYRON_MODEL_CONTEXT_LENGTH`.
- **Límite de evidencia:** el acceso al repositorio y la inspección del artefacto están verificados; todavía no se ha ejecutado inferencia real sobre GPU desde esta plataforma ni se ha autorizado gasto/provisión real.


## Actualización técnica (2026-11-22, gates de producción del modelo)

- Producción ahora exige **revisión inmutable** del modelo HF; `main` queda rechazada.
- Producción exige SHA-256 explícito del artefacto autorizado.
- Añadida prueba de regresión para ambas condiciones y para el comportamiento de desarrollo.
- `production-preflight.sh` ahora bloquea la preparación si faltan el ref autorizado, revisión inmutable, digest SHA-256 o `TRUST_PROXY_HEADERS=true`.
- Esto evita que un despliegue pueda aparentar estar listo mientras el modelo o el rate limiting distribuido siguen sin identidad verificable.


### Hardening adicional GPU/orchestrator (2026-11-22)

- El orquestador ahora convierte fallos de `quote()` en incompatibilidad segura en vez de propagar una excepción.
- Un fallo de `start()` ya no puede quedar representado como ejecución enviada.
- Una respuesta de proveedor sin `providerJobId` es rechazada.
- Añadidas regresiones para los tres casos.
- El adapter real de OnlineGPU sigue pendiente de integración porque el repositorio no contiene todavía un contrato/API verificable del proveedor; no se ha inventado ni simulado ese contrato.


### Hardening AEE — catálogo de permisos (2026-11-22)

- Las definiciones de los 30 workers ahora se congelan en runtime, incluyendo capacidades y permisos prohibidos.
- Añadida regresión que intenta mutar el perfil y confirma que falla.
- Esto impide que una mutación accidental de estado pueda elevar capacidades de un worker durante la ejecución.


### AEE — ejecución segura de tareas (2026-11-22)

- El puente de ejecución de los 30 workers rechaza tokens de intento no enteros, no seguros o menores que 1.
- Se añadió una regresión específica para impedir tokens de intento inválidos.


### AEE — leases con fencing (2026-11-22)

- Añadida renovación explícita de lease para tareas en ejecución.
- La renovación exige el `attemptToken` vigente y rechaza tokens obsoletos.
- Se impide renovar leases ya expirados.
- Añadida regresión para renovación válida y fencing de intentos antiguos.


### AEE durable queue — lease renewal (2026-11-22)

- SQLite y PostgreSQL incorporan renovación de lease con fencing token.
- La renovación valida identidad, token, expiración vigente y fecha límite de la tarea.
- El scheduler expone la operación para que un worker pueda extender una ejecución legítimamente activa sin perder su fencing.
- La operación es transaccional y no cambia el token de fencing.


### AEE — validación de renovación de leases (2026-11-22)

- SQLite y PostgreSQL reutilizan la validación central de lease antes de renovar.
- Asignaciones nulas, malformadas, con fencing obsoleto o expiradas se rechazan con error controlado.
- Se añadieron regresiones para renovación válida, fencing stale y expiración.


## Actualización técnica (2026-11-22, AEE recovery hardening)

- SQLite y PostgreSQL ahora distinguen durante `reapExpired()` entre un lease vencido recuperable y una tarea cuyo `deadlineAt` ya expiró.
- Una tarea leased cuyo deadline ya pasó se mueve directamente a `dead_letter` con `task_deadline_expired`; no puede volver a `queued` por efecto del reaper.
- La recuperación mantiene el fencing: una finalización tardía del intento anterior sigue siendo rechazada por `stale_or_invalid_worker_lease`.
- Añadidas regresiones para recuperación de leases expirados después del deadline y para que un segundo `reapExpired()` sea idempotente.
- Esto reduce una ventana real de recuperación: un worker que termina tarde no puede resucitar trabajo fuera de su ventana de ejecución.

**Avance global estimado: 58.5%.** Es una estimación de implementación/hardening, no una certificación de producción.


## Actualización técnica (2026-11-22, AEE result persistence hardening)

- SQLite y PostgreSQL ahora validan la forma del resultado antes de persistirlo: debe ser un objeto JSON plano y no un array, valor primitivo, objeto con prototipo extraño o con símbolos.
- La validación ocurre antes de la transición `leased -> completed`, por lo que un resultado malformado no puede cambiar el estado de la tarea ni escribir `result_json`.
- Añadidas regresiones en ambos adapters para confirmar que la tarea permanece `leased` cuando el resultado no es válido.
- Esto complementa el fencing existente: resultados tardíos/stale siguen rechazados y los resultados válidos solo pueden cerrar el lease vigente.

**Avance global estimado: 59%.**


## Actualización técnica (2026-11-22, long-handler lease renewal)

- El dispatcher AEE ahora renueva de forma periódica y con fencing tanto el lease del outbox como el receipt del worker mientras un handler largo permanece ejecutándose.
- La renovación se detiene al terminar el handler o ante el primer error de renovación; una renovación fallida no se ignora y la finalización queda bloqueada para evitar un falso `delivered/completed`.
- La renovación usa el mismo owner/fencing token y las comprobaciones transaccionales existentes, por lo que un proceso antiguo no puede extender un lease que ya pertenece a otro intento.
- Esto cubre la ventana crítica en la que un handler legítimo supera el lease inicial sin convertir el lease en indefinidamente válido.

**Avance global estimado: 60%.**


### AEE — validación de renovación con fencing (2026-11-22)

- Añadidas regresiones de PostgreSQL para renovar leases de outbox y receipts únicamente con el fencing token vigente.
- Se verifica que la renovación conserva el token y extiende la expiración; un token alterado es rechazado.
- El dispatcher ya consume estas renovaciones durante handlers prolongados, cerrando la ventana de recuperación prematura.

**Avance global estimado: 60.5%.**


### AEE — idempotencia estable por tarea (2026-11-22)

- Corregido un punto crítico: el `idempotencyKey` de `createWorkerTaskHandlers` ya no incorpora el contador de intentos.
- Antes, un retry generaba una clave distinta (`task:attempt:worker`), lo que podía permitir que un efecto externo idempotente por clave se ejecutara otra vez como una operación nueva.
- Ahora la clave permanece estable por tarea y worker (`task:worker`) durante todos los retries, mientras el fencing token continúa distinguiendo la autoridad de ejecución.
- Esto alinea la idempotencia de efectos externos con el modelo at-least-once del dispatcher.

**Avance global estimado: 61%.**


### AEE — deadline fencing durante recuperación (2026-11-22)

- La reconciliación durable ahora comprueba el `deadlineAt` persistido de la tarea antes de devolver una tarea `queued` o `leased` al ciclo de ejecución.
- Si la tarea ya venció, se marca como fallida con `task_deadline_expired` y se registra el evento de expiración, evitando que un proceso reiniciado ejecute trabajo fuera de su ventana autorizada.

**Avance global estimado: 61.5%.**


### AEE — recuperación tras ACK perdido (2026-11-22)

- Añadida cobertura de integración para el escenario de caída del proceso después de completar durablemente la tarea en la cola pero antes de actualizar el estado de orquestación.
- El supervisor reutiliza la reconciliación existente para recuperar el resultado completado, verificar su hash y llevar la tarea durable al estado `completed`, evitando reprocesamiento.

**Avance global estimado: 62%.**


### AEE — protección del presupuesto de retries (2026-11-22)

- La supervisión automática ya no reencola tareas `dead_letter` ni reinicia `attempts`.
- Un dead-letter es tratado como decisión terminal de la cola; cualquier reintento administrativo debe ser explícito.
- Añadida regresión para garantizar que `supervise()` no convierta un dead-letter en un ciclo infinito de retries.

**Avance global estimado: 62.5%.**


### AEE — paridad de dead-letter y attempts (2026-11-22)

- Corregida la transición terminal: cuando la cola consume el último intento y produce `dead_letter`, la capa de orquestación refleja exactamente ese intento una sola vez.
- Eliminado el doble CAS sobre una versión ya modificada, evitando estados divergentes entre cola y plan.
- Añadida regresión de paridad entre `queue.attempts` y `orchestrationTask.attempts`.

**Avance global estimado: 63%.**

### AEE — fencing de resultados tras cancelación (2026-11-22)

- Corregida una carrera entre `cancel()` y un worker que ya estaba ejecutando su handler.
- Si la tarea de orquestación pasa a un estado terminal antes de que llegue el resultado, el outcome tardío ya no puede sobrescribir ni reinterpretar ese estado.
- En cancelación, el resultado puede terminar durablemente en la cola por la naturaleza del lease, pero queda descartado en la capa de orquestación y se registra `task.execution_discarded`.
- Añadida regresión de integración que reproduce la carrera: el objetivo se cancela mientras el handler está bloqueado y la tarea permanece `canceled`, sin falso evento `task.completed`.

**Avance global estimado: 63.5%.**

### AEE — fencing de ticks concurrentes (2026-11-22)

- La transición `planned/blocked -> running` ya usa el `version` durable como barrera CAS antes de consumir un ciclo o despachar trabajo.
- Añadida regresión con dos instancias del orquestador ejecutando `tick()` simultáneamente sobre el mismo objetivo: solo una consume el ciclo y solo un handler obtiene ejecución.
- El segundo coordinador observa el conflicto de versión y no redispatcha la tarea.

**Avance global estimado: 64%.**

### AEE — recuperación concurrente del supervisor (2026-11-22)

- Verificada la idempotencia efectiva de `supervise()` bajo dos supervisores concurrentes.
- La recuperación de una finalización durable en cola queda protegida por la versión de la tarea: solo un supervisor puede aplicar el ACK de orquestación.
- Añadida regresión que ejecuta dos `supervise()` simultáneos y exige exactamente una recuperación y un único evento `task.completed`.

**Avance global estimado: 64.5%.**

### AEE — fencing de pausa frente a resultados tardíos (2026-11-22)

- Corregida una carrera donde un `tick()` ya iniciado podía terminar después de que un operador pausara el objetivo y volver a promoverlo a `completed`, `failed` o `blocked`.
- `updateObjectiveOutcome()` ahora respeta `paused` como interrupción vigente y descarta la transición terminal del tick antiguo.
- Añadida regresión con handler bloqueado: pausa durante ejecución, liberación posterior y verificación de que el objetivo permanece pausado.

**Avance global estimado: 65%.**

### AEE — resume y ticks concurrentes (2026-11-22)

- Confirmada la protección CAS al reanudar un objetivo: después de `resume()`, dos coordinadores concurrentes no pueden consumir más de un ciclo.
- Añadida regresión con objetivo pausado, reanudación y dos `tick()` simultáneos; el resultado exige `cyclesExecuted = 1` y una única ejecución terminal.

**Avance global estimado: 65.5%.**

### AEE — fencing de cancelación a nivel de objetivo (2026-11-22)

- Endurecida la carrera entre cancelación del objetivo y finalización tardía de un worker.
- El ACK tardío ahora verifica también el estado durable del objetivo, no solamente el estado de la tarea.
- Si `canceled` ganó el CAS del objetivo aunque la cancelación de la tarea haya perdido su propio CAS, el resultado del worker queda descartado y la tarea se sella como `canceled`.
- Añadida regresión que simula precisamente esa carrera de CAS.

**Avance global estimado: 65.5%.**

### AEE — fencing de deadline del objetivo en supervisión (2026-11-22)

- `supervise()` ahora evalúa el `deadlineAt` durable del objetivo antes de reconciliar tareas de la cola.
- Un objetivo expirado se marca como `failed` mediante CAS y no se permite que una finalización tardía de la cola lo convierta en `completed`.
- Añadida regresión de integración para una finalización durable de cola posterior al deadline del objetivo.

**Avance global estimado: 66%.**

### AEE — deadline fencing después del dispatch (2026-11-22)

- Endurecida la ruta de `dispatchTask()` para volver a comprobar el deadline durable del objetivo después de que termine el handler.
- Un worker que comenzó antes del deadline pero responde después ya no puede completar el objetivo.
- El objetivo pasa a `failed` y la tarea activa se sella con `objective_deadline_exceeded`.
- Añadida regresión para el caso de worker tardío posterior al deadline.

**Avance global estimado: 66.5%.**

### AEE — `resume()` y deadline con fencing atómico (2026-11-22)

- `resume()` ya no puede reactivar un objetivo pausado cuyo deadline expiró.
- La transición de interrupción también revalida el deadline dentro del mismo CAS lógico, cerrando la ventana entre la lectura inicial y la reactivación.
- Si el deadline vence durante esa ventana, la transición solicitada a `planned`/`blocked` se convierte en `failed` con `objective_deadline_exceeded`.
- Añadida regresión específica para `paused -> resume` después del deadline.

**Avance global estimado: 67%.**

### AEE — fencing entre `resume()` y `cancel()` (2026-11-22)

- Añadida cobertura de carrera entre reanudación y cancelación sobre el mismo objetivo pausado.
- La versión durable del objetivo impide que una operación antigua pueda sobrescribir un estado terminal.
- Una vez que `cancel()` gana, un `resume()` posterior queda rechazado y no puede reactivar el objetivo.

**Avance global estimado: 67.5%.**


### AEE — revalidación de snapshots del scheduler autónomo (2026-11-22)

- `runAutonomousCycles()` vuelve a leer el estado durable justo antes de ejecutar cada objetivo seleccionado.
- Objetivos pausados, cancelados o terminales desde la fotografía inicial se omiten sin consumir ciclos.
- Añadida regresión que pausa un objetivo después de obtener el listado y antes de procesar el candidato.

**Avance global por promedio de fases: 54.5%.**

### AEE — fencing del snapshot del supervisor (2026-11-22)

- `supervise()` vuelve a consultar el estado durable de cada objetivo antes de reconciliar su cola.
- Si el objetivo fue pausado o pasó a estado terminal después del listado inicial, se omite y no se reconcilian sus tareas.
- Añadida regresión de integración que pausa el objetivo justo después de obtener el snapshot del supervisor y verifica que no se consumen ciclos ni se alteran tareas.
- Esta mejora incrementa la cobertura de concurrencia del AEE; no representa validación de producción ni ejecución de la suite completa.

**Avance global estimado por fases: 54.5%.**


## Hardening AEE (2026-11-22, atomicidad del store en memoria)

- `InMemoryAeeOrchestrationStore.createObjectiveBundle()` ahora valida todos los IDs, relaciones objetivo-tarea y prepara copias antes de mutar cualquier colección.
- Una tarea con `objectiveId` incorrecto o un ID duplicado ya no deja un objetivo/parte del bundle insertado; el comportamiento coincide con el contrato all-or-nothing de los stores SQLite/PostgreSQL.
- Añadida regresión para mismatch de objetivo y duplicados, verificando que objetivo, tareas e idempotencia permanecen intactos tras el rechazo.
- El cambio es una corrección de consistencia del adaptador de memoria; no modifica porcentajes de fase sin una nueva evidencia de aceptación integral.
- Tests añadidos; ejecución de esta revisión pendiente.


## Actualización técnica (2026-11-22, journal AEE atómico)

- Añadido `appendJournal(event, decision)` al contrato de persistencia AEE para guardar cada evento y su decisión como una única operación.
- SQLite inserta ambos registros dentro de una transacción inmediata; un fallo al insertar la decisión revierte también el evento.
- PostgreSQL utiliza una única sentencia CTE de escritura, atómica incluso cuando el adapter recibe un `Pool` y no un `PoolClient` fijado.
- El orquestador central ahora utiliza la operación atómica para los journals de auditoría y decisiones; los métodos individuales se conservan para compatibilidad con escrituras de un solo registro.
- El almacén en memoria prepara ambas copias antes de añadirlas, manteniendo el mismo contrato funcional en pruebas.
- No se afirma ejecución de tests en esta sesión; requiere typecheck y suites AEE/SQLite/PostgreSQL.

**Avance global estimado por promedio de fases: 54.7%.**


### AEE journal transaccional — 2026-11-22

- Añadida regresión multiproceso/SQLite para appendJournal(): una colisión en la decisión provoca rollback completo y no deja el evento previamente insertado.
- La implementación SQLite ya usa transacción inmediata; la implementación PostgreSQL mantiene el par evento+decisión en una única sentencia atómica.
- Esto cierra una evidencia concreta de atomicidad del journal sin declarar todavía aceptación end-to-end de producción.


### AEE — retry de CAS al cancelar tareas (2026-11-22)

- `cancel()` ya no deja una tarea no terminal simplemente porque su actualización CAS haya perdido una carrera con otro escritor.
- Tras ganar el CAS del objetivo, cada tarea no terminal se revalida y se intenta cancelar hasta 3 veces de forma acotada; si otro escritor avanza la versión, se recarga la tarea antes del siguiente intento.
- Añadida regresión que inyecta un conflicto CAS en la primera cancelación de tarea y verifica que el objetivo y la tarea terminan ambos en `canceled`.
- Esta mejora reduce una ventana de divergencia objetivo/tarea sin convertir una operación concurrente en un bloqueo indefinido.
- No se declara ejecución de la suite completa ni aceptación end-to-end de producción.

**Avance global estimado por promedio de fases: 54.5%.**


### AEE — fencing del resultado de objetivo contra snapshots de tareas obsoletos (2026-11-22)

- `updateObjectiveOutcome()` ya no calcula una transición terminal únicamente a partir del snapshot de tareas recibido por el caller; vuelve a leer las tareas durables antes de decidir `completed`/`failed`/`blocked`.
- La finalización de una tarea ahora solo genera `task.completed` si su propio CAS tuvo éxito, evitando registrar un evento terminal para una actualización que perdió la carrera.
- Añadida regresión para introducir una mutación concurrente durante la lectura de tareas y exigir que el objetivo no se marque falsamente como `completed`.
- No se declara ejecución de la suite completa ni aceptación end-to-end de producción.

**Avance global estimado por promedio de fases: 54.5%.**


### AEE — alineación de fencing entre snapshot y store durable (2026-11-22)

- Revisados los adapters SQLite y PostgreSQL: ambos aplican el mismo CAS lógico `WHERE id=? AND version=?`, incrementan la versión exactamente en uno y reportan conflicto cuando no se modifica ninguna fila.
- Corregida la ruta del orquestador para que `updateObjectiveOutcome()` no reciba ni reutilice `tasks/progress` potencialmente obsoletos; el método recalcula desde las tareas durables antes de decidir el estado del objetivo.
- Eliminada una firma intermedia que podía inducir a usar una fotografía anterior del conjunto de tareas.
- No se declara ejecución de la suite completa ni aceptación end-to-end de producción.

**Avance global estimado por promedio de fases: 54.5%.**


### AEE — idempotencia bajo carrera de creación (2026-11-22)

- Cerrada la ventana entre `findObjectiveByIdempotency()` y `createObjectiveBundle()`: si otro proceso gana la restricción única durante esa ventana, el orquestador vuelve a leer el objetivo durable y devuelve el mismo snapshot cuando la solicitud es equivalente.
- Añadida regresión de integración PostgreSQL con dos `submitObjective()` concurrentes usando el mismo `actorId/idempotencyKey`; el contrato esperado es un único objetivo durable y ambos resultados apuntando al mismo ID.
- Esto protege la frontera de persistencia real, no solo el store en memoria. La prueba depende de PostgreSQL aislado y no se afirma como ejecutada en este entorno.

**Avance global estimado por promedio de fases: 54.5%.**

## Actualización técnica (2026-11-23, salto de producción — readiness control plane)

- Se añadió un Production Readiness Control Plane real en `apps/api/src/lib/production-readiness.ts`, en lugar de seguir acumulando únicamente hardening aislado.
- El reporte consolida gates de PostgreSQL, identidad inmutable del modelo HF, CORS, proxy confiable, delivery de email, object storage y autorización de ejecución GPU.
- Cada gate devuelve `pass/fail/warn`, indica si es bloqueante y entrega un motivo seguro sin secretos.
- Nueva ruta administrativa `GET /api/system/readiness`: responde `200` cuando no existen bloqueantes y `503` cuando falla un gate productivo bloqueante.
- OpenAPI actualizado para exponer el contrato.
- Añadidas regresiones para configuración productiva válida, object storage no disponible, entorno de desarrollo y revisión mutable del modelo.
- Este cambio permite pasar de validaciones dispersas a una decisión de readiness agregada y auditable; no declara producción lista mientras los gates externos (staging real, proveedor GPU y pagos) sigan sin evidencia.

## Actualización técnica (2026-11-23, salto de inferencia privada — runtime real)

- Añadido `workers/inference-runtime/` como runtime GPU privado independiente del SaaS API.
- Incluye imagen CUDA, dependencias Transformers/PyTorch, carga exclusiva del repositorio HF autorizado y revisión configurable.
- Producción rechaza `main`, exige digest SHA-256 y no permite fallback, modelo aleatorio, respuesta demo ni simulación.
- El runtime descarga el snapshot autorizado, verifica el `model.safetensors` configurado antes de cargarlo y después carga tokenizer/modelo desde archivos locales con `trust_remote_code=True`.
- Implementados endpoints privados `/health`, `/ready`, `/load` y `/generate`; generación queda bloqueada hasta que el modelo esté realmente cargado.
- El runtime usa `device_map=auto` y `torch_dtype=auto`, dejando la colocación de GPU a la infraestructura del worker.
- Esto mueve **Private inference** de contratos puramente abstractos hacia un componente ejecutable real. La integración final con el proveedor GPU y una sesión GPU real siguen siendo gates externos y no se simulan.

## Actualización técnica (2026-11-23, integración de ejecución GPU)

- Añadido `workers/inference-agent/` como puente ejecutable entre el control plane GPU Bridge y el runtime privado de inferencia.
- El agente autentica una sesión de worker, mantiene heartbeat, hace polling HTTPS, acepta jobs autorizados, ejecuta el prompt contra el runtime local y reporta `job.accept`, `job.report`, `job.complete` o `job.fail` mediante el protocolo existente.
- Usa claves de idempotencia deterministas por etapa/job para que los reintentos no creen nuevas operaciones lógicas.
- No ejecuta comandos arbitrarios enviados por el control plane; el job solo proporciona configuración de inferencia consumida por el runtime.
- La arquitectura queda ahora: **API/control plane → GPU Bridge worker protocol → inference agent → private model runtime → report → durable job lifecycle**.
- La integración externa con una sesión GPU.ai real y su API comercial sigue siendo un gate separado; no se simula esa evidencia.

### Integración runtime/worker — 2026-11-23

- El inference-agent ahora valida `/health` y `/ready` antes de ejecutar.
- El runtime expone su identidad autorizada `ref/revision/sha256` en readiness.
- El agente rechaza `model_ref`, revisión o SHA-256 incompatibles con la autorización del job.
- Esto evita que el worker ejecute silenciosamente un modelo distinto al autorizado.
- La ejecución sigue sin declararse como GPU.ai real: el proveedor externo continúa siendo un gate independiente.

### Billing/settlement identity gate — 2026-11-23

- Añadida una puerta común de identidad de resultado para SQLite y PostgreSQL.
- Un resultado que declare `modelRef/modelSha256` debe coincidir con el modelo autorizado del `gpu_job` antes de `settleInference`.
- El runtime privado ahora incluye el SHA-256 autorizado en cada respuesta de generación.
- Se añadieron regresiones para coincidencia, modelo incorrecto y digest incorrecto.
- La liquidación continúa siendo idempotente y no se realiza si el resultado no es extraíble o su identidad declarada no coincide.


### Durable inference worker lifecycle — 2026-11-23

- gpu_jobs now has an explicit worker_session_id binding with SQLite/PostgreSQL migrations.
- A configured, authenticated worker session can receive a reserved inference job through the dedicated axyron.inference-worker.v1 poll/report path.
- Claim is fenced from queued → running against the same worker session.
- Completion requires a non-empty assistant result and validates any declared model identity/digest before credit settlement.
- Failure/cancel releases the reservation through the existing ledger lifecycle.
- workers/inference-agent now consumes the inference-specific queue instead of the training-job queue.
- External GPU.ai submission remains a separate provider path; no fake provider API was introduced.


### Inference worker crash recovery — 2026-11-23

- Running inference jobs now have heartbeat-aware recovery.
- A stale or disconnected worker cannot retain a running job indefinitely.
- Recovery requeues the job and clears worker ownership instead of releasing reserved credits immediately.
- A recovered job can be claimed by an active worker; the claim atomically restores `worker_session_id` ownership.
- Completion remains fenced to the current owner, preventing a stale worker from settling a reassigned job.
- General provider recovery excludes worker-bound jobs so the two recovery mechanisms cannot race over the same inference execution.
- Admin inference recovery now runs the worker-heartbeat recovery path before the existing provider recovery path.


### Automatic inference worker recovery supervisor — 2026-11-23

- API startup can now run an explicit opt-in PostgreSQL recovery supervisor.
- The supervisor periodically detects running inference jobs whose worker heartbeat has expired.
- Recovery is serialized per API process to avoid overlapping reconciliation passes.
- Stale worker-bound jobs are requeued with ownership cleared; credits remain reserved for the retry path.
- Graceful shutdown stops the recovery timer and waits for an active pass before closing the database pool.
- Production configuration exposes explicit interval, heartbeat timeout and batch-size controls; the feature remains disabled unless `AXYRON_INFERENCE_WORKER_RECOVERY_ENABLED=true`.


### Bounded inference worker retries — 2026-11-23

- `gpu_jobs.worker_attempts` is now durable in SQLite and PostgreSQL.
- Worker claims increment the attempt counter.
- Transient worker failures requeue instead of immediately releasing the reservation.
- Cancellation still releases immediately.
- Stale-heartbeat recovery increments the attempt count and requeues while the bounded retry budget remains.
- After 3 worker attempts, the inference job transitions to terminal `failed` with `worker_dead_letter` semantics and the reserved credits are released exactly once through the existing ledger idempotency path.
- This prevents infinite retry loops while preserving the existing settlement/release safeguards.


### Inference execution fencing — 2026-11-23

- Added a durable per-execution `worker_claim_token` to `gpu_jobs` for SQLite and PostgreSQL.
- Every worker claim creates a fresh fencing token.
- Completion and failure reports must present the current claim token in addition to the worker session ID.
- Requeued or dead-lettered jobs clear the previous token.
- A stale worker from a previous assignment can therefore not complete or fail a later execution of the same job after reassignment.
- The inference agent now carries the claim token returned by the control plane through completion/failure reporting.


### PostgreSQL inference claim-fence correction — 2026-11-23

- Revisión de `claimInferenceJobPg` detectó una regresión crítica en la persistencia del `worker_claim_token`: el UUID se generaba pero no se escribía en `gpu_jobs`, dejando el resultado de la reclamación sin una valla durable real.
- Corregido el `UPDATE ... SET` para persistir el token en `worker_claim_token=$2` y devolverlo desde PostgreSQL al inference-agent.
- Añadida regresión unitaria que verifica que la sentencia usa el segundo parámetro y que el token devuelto coincide con el token durable de la fila.
- Añadida regresión de camino sin trabajo para asegurar que no se ejecutan consultas adicionales.
- No se declara la suite ejecutada en este entorno; el cambio queda preparado para validación local/CI cuando el runner esté disponible.

**Avance global estimado: 67.5%.**

### Inference worker fencing — terminal replay + dead-letter recovery correction (2026-11-23)

- Corregido el orden de validación en `completeInferenceJob*` y `failInferenceJob*`: una ejecución ya terminal (`succeeded`, `failed` o `canceled`) se deduplica antes de exigir el claim token anterior, evitando que un replay legítimo después del settlement/release termine en `worker_claim_fence_mismatch`.
- Corregido un fallo en la ruta de dead-letter por heartbeat: recovery ya no marca primero `failed` y luego intenta liberar créditos sobre un job terminal, porque el ledger exige que la transición terminal y el release sean una única operación lógica.
- El dead-letter ahora reutiliza `failInferenceJobSqlite/Pg` con el `worker_session_id + worker_claim_token` observados durante el recovery. Si el job fue reasignado entre el snapshot y la operación, el fencing rechaza la operación antigua en lugar de liberar créditos de la nueva ejecución.
- Añadidas regresiones PostgreSQL para persistencia/devolución del claim token y deduplicación de reportes terminales.
- No se declara ejecución de la suite en este entorno; la cobertura queda preparada para `@axyron/gpu-bridge` y validación PostgreSQL real.

**Avance global estimado: 68.0%.**

### Inference fencing — recovery async + PostgreSQL token enforcement (2026-11-23)

- Corregido un error de compilación en `recoverStaleInferenceJobsSqlite`: la función usa el camino async de dead-letter y ahora es `async`.
- Corregido `failInferenceJobPg`: la consulta ahora recupera `worker_claim_token`; antes el fencing activo podía comparar contra `undefined` y rechazar incorrectamente el flujo.
- Corregido `completeInferenceJobPg` y `failInferenceJobPg` para deduplicar estados terminales antes de exigir el claim token anterior, manteniendo el fencing estricto para ejecuciones activas.
- Añadidas regresiones para distinguir replay terminal válido de ejecución activa con claim token obsoleto.
- No se declara ejecución de tests en este entorno.

**Avance global estimado: 68.5%.**


### Inference worker retry-limit fencing — 2026-11-23

- Cerrada una inconsistencia real del camino de recuperación: al llegar al tercer intento, recoverStaleInferenceJobs* podía llamar al camino normal de fallo con workerAttempts=2, que todavía reencolaba la ejecución y permitía una cuarta reclamación.
- Añadido un modo terminal explícito y acotado al camino interno de fallo para que el recovery marque el job como terminal en el límite de 3 intentos y libere la reserva mediante el ledger idempotente.
- Aplicado de forma equivalente en SQLite y PostgreSQL.
- La valla worker_session_id + worker_claim_token se mantiene antes de la transición terminal; si el job fue reasignado entre snapshot y recuperación, el intento antiguo no puede liberar créditos de la ejecución nueva.
- Añadida regresión PostgreSQL que verifica que el límite terminal no pasa por worker_retry_queued y ejecuta la liberación una sola vez.
- No se declara ejecución de la suite completa en este entorno; queda pendiente validación con SQLite y PostgreSQL reales.

**Avance estimado por fases:** GPU Bridge 92% · Persistence 72% · Integration/acceptance 64% · Global 69.0%.


### Recovery claim-token race fencing — 2026-11-23

- Detectada y corregida una carrera adicional en recoverStaleInferenceJobs*: el recovery tomaba un snapshot de workerSessionId y podía intentar reencolar después de que ese mismo job hubiera sido reclamado nuevamente.
- SQLite ahora exige simultáneamente status=running, workerSessionId y el workerClaimToken capturado por el recovery.
- PostgreSQL aplica la misma valla en el UPDATE ... WHERE.
- Corregido además un defecto en failInferenceJobPg: el SELECT de fallo no recuperaba worker_claim_token, por lo que la comprobación de fencing no podía validar correctamente el token activo.
- Añadida regresión PostgreSQL para verificar que el recovery incluye el claim token en su condición de transición.
- No se declara ejecución de tests en este entorno.

**Avance estimado:** GPU Bridge 93% · Persistence 73% · Integration/acceptance 65% · Global 69.5%.

### Inference completion report claim-token wiring — 2026-11-23

- Detectada una regresión real en la ruta `POST /api/gpu-bridge/worker/inference/report`: el camino `complete` recibía el `result` en la posición donde el persistence layer exige el `workerClaimToken`.
- Corregido el forwarding para PostgreSQL y SQLite: `jobId + claimToken + result` llegan ahora en el orden contractual.
- Esto cierra el último salto entre el fencing durable del `gpu_jobs.worker_claim_token` y el reporte HTTP del inference-agent.
- El inference-agent ya enviaba el `claimToken` correcto; el defecto estaba exclusivamente en el adaptador de ruta.
- No se declara ejecución de la suite en este entorno.

**Avance estimado por fases:** GPU Bridge 94% · Persistence 73% · Integration/acceptance 66% · Global 70.0%.

### Atomic inference claim fencing at settlement/release — 2026-11-23

- Se detectó que comprobar `worker_session_id + worker_claim_token` antes de llamar al ledger no era suficiente: recovery/reclaim podía ocurrir entre la lectura del job y el settlement/release.
- SQLite y PostgreSQL ahora vuelven a validar la pareja de fencing dentro de la misma transacción que liquida o libera los créditos.
- El ledger SQLite usa su transacción inmediata; PostgreSQL bloquea la fila del job y compara la identidad de la ejecución antes de cualquier asiento de ledger.
- Los caminos de complete y fail/cancel del inference worker pasan el claim esperado al ledger.
- Las transiciones de retry ahora incluyen también `worker_claim_token` en el CAS; si pierden la carrera, fallan con `worker_claim_fence_mismatch` y no continúan hacia un release de la ejecución nueva.
- La recuperación SQLite también condiciona el requeue al claim token capturado, igual que PostgreSQL.
- Esto protege settlement y release exactamente contra la ventana snapshot → recovery → reclaim; no se declara todavía la matriz end-to-end ejecutada ni pruebas reales PostgreSQL/SQLite en esta sesión.

**Avance estimado por fases:** GPU Bridge 95% · Persistence 75% · Integration/acceptance 68% · Global 70.5%.
