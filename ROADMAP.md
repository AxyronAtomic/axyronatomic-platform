# Roadmap — AXYRON ATOMIC Platform

**Actualizado:** 2026-11-22  
**Rama:** `master`  
**Fuente:** código, CI/workflows y [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md).

Este roadmap cubre la plataforma. El modelo nativo, corpus, tokenizer y entrenamiento están en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

- PostgreSQL worker completion input validation hardened: malformed assignment/lease/event metadata is rejected before database access, with regression coverage for controlled failure paths.

## Estado verificado (local)

**Avance global estimado de implementación: 54.7%** (promedio simple de los 13 dominios de plataforma de la tabla; el redondeo es a una decimal). Es una estimación por fase, no una certificación de producción.

- `main` y `master`: **idénticos** en la revisión actual (`ahead_by=0`, `behind_by=0`).
- HEAD revisado: `3957dd6fe42820f63db90bba8f35fd84bd6f958c`.
- Estado CI remoto del HEAD: **sin estados/runs reportados por GitHub en la revisión actual**; por tanto no se marca CI remoto como verde.

| Check | Resultado | Fecha |
|---|---|---|
| `npm run typecheck` | PASS | 2026-11-21 |
| `npm run test` | PASS | 2026-11-21 |
| `npm run build` | PASS | 2026-11-21 |

No hay evidencia nueva de staging/producción, pagos reales, inferencia privada real ni GPU.ai provisionado. La paridad `main/master` sí quedó verificada.

## Dominios de plataforma

| Dominio | Estado | Siguiente paso verificable |
|---|---|---|
| Identidad/arquitectura | 85% | Consolidar ADRs y contratos con evidencia de CI verde. |
| AEE 10 motores | 46% | Cerrar atomicidad end-to-end, journal fuerte y recuperación. |
| AEE 30 trabajadores | 50% | Runtime/scheduler durable, aislamiento y aceptación por equipo. |
| Web/SaaS | 65% | Hardening UX, errores, accesibilidad y e2e en staging. |
| Backend/API | 70% | Revalidar suite completa en CI y contratos OpenAPI/edge. |
| Persistencia | 66% | Validar PostgreSQL productivo, concurrencia, backup/restore. |
| GPU Bridge/infra | 65% | Validar control plane con proveedor autorizado; sin gasto no autorizado. |
| Inferencia privada | 44% | Endpoint/modelo privado real con auth, cuotas, observabilidad. |
| Seguridad/gobernanza | 62% | Pruebas adversariales, secrets, rate limits, drills. |
| Comercial/QvaPay | 65% | Contrato merchant, firma/webhook, conciliación real autorizada. |
| IP/cumplimiento | 25% | Revisión legal, licencias, NOTICE, derechos terceros. |
| Operaciones/despliegue | 38% | Staging, DNS/TLS, observabilidad, rollback, runbooks probados. |
| Integración/aceptación | 30% | Matriz end-to-end con evidencia por gate. |

## Prioridades inmediatas

1. **Restablecer señal CI remota**: ejecutar/obtener una corrida de GitHub Actions sobre el HEAD actual y resolver cualquier bloqueo de billing/runner si reaparece.
2. **Limpiar documentación**: solo docs vigentes, sin reportes sintéticos o históricos como estado actual.
3. **Cerrar persistencia PG**: migraciones, concurrencia, integración aislada reproducible.
4. **Cerrar seguridad operativa**: auditoría, rate limits, secretos, incident response drill.
5. **Preparar staging**: despliegue controlado, observabilidad y rollback antes de producción.

## Reglas

- No declarar producción, integración real o validación externa sin evidencia.
- No entrenar/evaluar/publicar modelo sin autorizaciones separadas.
- GPU.ai único para primer entrenamiento del modelo; verificar fondos/cargos en vivo.
- No commits con secretos, artefactos basura o datos sintéticos.


## Trabajo ejecutado (2026-11-22)

- Endurecido el arranque de producción para exigir object storage durable explícito.
- Añadida validación fail-closed de S3-compatible (endpoint, bucket, credenciales y TLS) sin llamadas de red durante el boot.
- Actualizadas plantillas de entorno de producción y documentación de progreso.
- Añadida cobertura de tests para las nuevas condiciones de producción.

**Siguiente bloque crítico:** desplegar/validar un proveedor S3-compatible real en staging, completar CI remoto sobre el HEAD, ejecutar pruebas E2E contra staging y cerrar los gates de operaciones, pagos, inferencia, seguridad y rollback con evidencia externa.


## Trabajo ejecutado adicional (2026-11-22, object storage readiness)

- Añadido servicio de object storage compartido en la API.
- Producción falla cerrada si el bucket configurado no responde a una comprobación `HEAD` de solo lectura.
- `/api/ready` incluye el estado del object storage para que el balanceador/orquestador no enrute tráfico a una instancia degradada.
- Tests añadidos para evitar regresiones y asegurar que secretos no aparezcan en errores de readiness.

**Bloque siguiente:** cerrar persistencia/backup-restore y seguridad operativa con pruebas reproducibles, mientras se mantiene Actions fuera del camino hasta que vuelva a estar disponible.


## Trabajo ejecutado adicional (2026-11-22, PostgreSQL backup verification)

- Reforzado el script de backup/restore PostgreSQL con checksum SHA-256 persistido.
- Añadida validación `pg_restore --list` antes del restore aislado.
- El procedimiento mantiene aislamiento y limpieza; no se presenta como certificación de RPO/RTO productivo.


## Trabajo ejecutado adicional (2026-11-22, readiness hardening)

- Corregido el probe de object storage para respetar S3_PREFIX sin duplicarlo.
- Cache del provider invalidada automáticamente cuando cambia la configuración de storage.
- Añadida regresión para evitar reutilización de un provider con configuración anterior.
- Sigue pendiente la validación externa de un proveedor S3-compatible real en staging.


## Trabajo ejecutado adicional (2026-11-22, integración del modelo HF privado)

- Confirmado acceso de la integración a `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` en Hugging Face privado.
- Verificado el artefacto de modelo 1.5B en safetensors y su configuración AXYRON Atomic MoE.
- Añadido contrato central de identidad del modelo en `apps/api/src/lib/model.ts`.
- GPU orchestration ahora consume la identidad/revisión/formato/runtime/contexto autorizados antes de preparar una ejecución.
- `/api/inference/status` expone el estado real del checkpoint y permanece fail-closed hasta contar con un adapter GPU/runtime real validado.
- Añadida configuración de producción para fijar la revisión y runtime del artefacto.
- No se han descargado pesos al repositorio de plataforma ni se han ejecutado GPUs/pagos reales.

**Bloque siguiente:** implementar el adapter real del proveedor autorizado y el lifecycle de runtime (provision -> load checkpoint -> ready -> inference -> drain -> shutdown), seguido de E2E de inferencia y aceptación.


## Trabajo ejecutado adicional (2026-11-22, cierre de gates de inferencia)

- Producción rechaza el uso de `main` como revisión del modelo: exige una revisión HF inmutable.
- Producción exige SHA-256 del artefacto exacto autorizado.
- Añadida regresión para impedir que estos requisitos se relajen accidentalmente.
- El preflight operativo verifica estos gates antes de cutover.
- El mismo preflight exige `TRUST_PROXY_HEADERS=true` para que el rate limiting distribuido no opere con identidad de cliente ambigua.


### GPU/orchestrator — hardening ejecutado (2026-11-22)

- Fallos de cotización del proveedor se tratan como incompatibilidad segura.
- Fallos de envío no producen falsos estados `submitted`.
- Respuestas sin referencia de job del proveedor quedan bloqueadas.
- Añadidas pruebas de regresión.
- El adapter real de OnlineGPU queda como gate de integración pendiente hasta disponer de un contrato/API verificable; no se implementa una API inventada.


### AEE — hardening de permisos (2026-11-22)

- Catálogo de los 30 workers congelado en runtime.
- Capacidades y lista de operaciones prohibidas son inmutables.
- Regresión añadida contra mutaciones que podrían elevar permisos accidentalmente.


### AEE — ejecución segura (2026-11-22)

- Validación de `attemptToken` añadida al puente de ejecución de workers.
- Regresión añadida para tokens inválidos antes de invocar motores.


### AEE — leases con fencing (2026-11-22)

- Renovación de leases disponible únicamente con el `attemptToken` vigente.
- Intentos obsoletos y leases expirados quedan rechazados para evitar ejecución concurrente no autorizada.


### AEE — cola durable (2026-11-22)

- Renovación de leases con fencing implementada en SQLite y PostgreSQL.
- Scheduler AEE expone renovación segura y limitada por deadline.


### AEE — recovery e idempotencia de leases (2026-11-22)

- Corregido `reapExpired()` en SQLite y PostgreSQL para que un lease expirado cuyo `deadlineAt` ya pasó vaya a `dead_letter` en vez de volver a `queued`.
- El error persistido distingue `task_deadline_expired` de `lease_expired`.
- Añadidas regresiones para evitar reintentos fuera de deadline y comprobar que la segunda recuperación no vuelve a modificar la tarea.
- Se conserva el fencing de intentos: un resultado tardío del intento anterior no puede completar la nueva ejecución.

**Avance global estimado actual: 58.5%.**


### AEE — validación de resultados persistentes (2026-11-22)

- SQLite/PostgreSQL rechazan resultados de worker que no sean objetos JSON planos antes de modificar el estado durable.
- Regresiones añadidas para impedir que un resultado malformado produzca una transición parcial.
- Se mantiene el fencing de lease para impedir doble finalización o resultados de intentos obsoletos.

**Avance global estimado actual: 59%.**


### AEE — leases para handlers de larga duración (2026-11-22)

- Añadida renovación transaccional y con fencing para leases del outbox y receipts.
- El dispatcher mantiene ambos leases durante handlers que exceden el lease inicial y falla cerrado si la renovación deja de ser válida.
- Se evita declarar `delivered` cuando el proceso perdió la autoridad sobre el evento durante la ejecución.

**Avance global estimado actual: 60%.**


### AEE — pruebas de lease renewal (2026-11-22)

- Cobertura de renovación transaccional/fenced para outbox y worker receipts.
- La regresión confirma rechazo de fencing stale y conservación de la autoridad del intento vigente.

**Avance global estimado actual: 60.5%.**


### AEE — corrección de idempotency key en retries (2026-11-22)

- El idempotency key de los handlers de tareas ahora es estable entre reintentos.
- Se elimina el número de intento de la clave para impedir que un retry pueda parecer una operación externa nueva.
- El fencing token sigue siendo el mecanismo de autoridad para impedir finalizaciones de intentos obsoletos.

**Avance global estimado actual: 61%.**


### AEE — deadline fencing en recuperación (2026-11-22)

- Recovery/reconciliation ahora impide redispatch de tareas `queued/leased` cuyo deadline durable ya expiró.
- Se registra `task_deadline_expired` y evento de auditoría antes de continuar con el resto del ciclo.

**Avance global estimado actual: 61.5%.**


### AEE — ACK durable y recuperación post-crash (2026-11-22)

- Cubierto el caso de proceso muerto después de `queue.complete()` y antes del ACK de la capa de orquestación.
- El supervisor puede reconciliar el resultado durable, verificar su hash y cerrar la tarea sin ejecutar nuevamente el handler.

**Avance global estimado actual: 62%.**


### AEE — presupuesto de retries y dead-letter (2026-11-22)

- La supervisión automática no reencola dead-letters ni reinicia el contador durable de intentos.
- Los reintentos administrativos quedan separados de la recuperación automática, evitando loops de ejecución.

**Avance global estimado actual: 62.5%.**


### AEE — paridad de dead-letter y attempts (2026-11-22)

- La transición de dead-letter sincroniza el intento consumido por la cola con el registro de orquestación mediante una única actualización CAS.
- Se añadió cobertura de regresión para impedir divergencia de attempts.

**Avance global estimado actual: 63%.**

### AEE — fencing tras cancelación concurrente (2026-11-22)

- Un resultado de worker que llega después de una transición terminal de la tarea ya no puede sobrescribir el estado de orquestación mediante un CAS obsoleto.
- `cancel()` queda protegido frente a resultados tardíos: la ejecución se registra como descartada y no genera un falso `task.completed`.
- Añadida regresión que reproduce la carrera con el handler bloqueado y cancelación concurrente.

**Avance global estimado actual: 63.5%.**

### AEE — coordinación concurrente de ticks (2026-11-22)

- Reforzada la barrera CAS de versión del objetivo para que dos coordinadores no puedan consumir simultáneamente el mismo ciclo.
- Añadida regresión multi-instancia: dos `tick()` concurrentes producen un único ciclo y una única ejecución del handler.

**Avance global estimado actual: 64%.**

### AEE — supervisión concurrente y recuperación idempotente (2026-11-22)

- La reconciliación concurrente queda protegida por versionado CAS de tareas y objetivos.
- Dos supervisores pueden ejecutarse simultáneamente sin duplicar el ACK de una tarea completada en cola ni su evento `task.completed`.
- Añadida regresión multi-supervisor para cubrir esta garantía.

**Avance global estimado actual: 64.5%.**

### AEE — interrupciones concurrentes (2026-11-22)

- La pausa queda protegida frente a resultados tardíos de un ciclo ya iniciado.
- Un tick no puede promover un objetivo que ya quedó `paused` a estado terminal por efecto de su resultado obsoleto.
- Regresión añadida para cubrir la carrera pausa-versus-ejecución.

**Avance global estimado actual: 65%.**

### AEE — reanudación concurrente (2026-11-22)

- `resume()` devuelve el objetivo a `planned` mediante actualización versionada.
- Los ticks concurrentes posteriores quedan sujetos al mismo fencing CAS y solo uno puede incrementar el ciclo.
- Añadida cobertura específica de `resume()` seguida de dos ticks concurrentes.

**Avance global estimado actual: 65.5%.**

### AEE — cancelación durable y fencing multinivel (2026-11-22)

- La cancelación ahora está protegida en dos niveles: versión del objetivo y versión de la tarea.
- Un worker tardío no puede convertir una ejecución perteneciente a un objetivo cancelado en `completed` aunque exista una carrera en la actualización de la tarea.
- Añadida regresión para la carrera de CAS entre objetivo y tarea.

**Avance global estimado actual: 65.5%.**

### AEE — deadline de objetivo y recuperación (2026-11-22)

- La supervisión ahora respeta el deadline del objetivo antes de aplicar recuperación de tareas.
- La transición a `failed` usa el versionado CAS del objetivo para evitar sobrescrituras concurrentes.
- La recuperación tardía de una cola ya completada no puede revivir un objetivo cuyo deadline ya expiró.

**Avance global estimado actual: 66%.**

### AEE — deadline después de dispatch (2026-11-22)

- El fencing de deadline cubre ahora también la ventana entre inicio del worker y ACK del resultado.
- Un resultado tardío no puede sobrescribir el estado terminal producido por la expiración del objetivo.
- Se añadió cobertura de regresión para esta carrera temporal.

**Avance global estimado actual: 66.5%.**

### AEE — reanudación y deadline (2026-11-22)

- `resume()` está protegido contra reactivar objetivos pausados que ya expiraron.
- La comprobación de deadline también se realiza dentro de la transición CAS de interrupción para evitar una ventana TOCTOU entre lectura y escritura.
- La expiración prevalece sobre una reactivación solicitada a `planned`/`blocked`.

**Avance global estimado actual: 67%.**

### AEE — carreras de interrupción terminal (2026-11-22)

- `resume()` y `cancel()` quedan cubiertos por fencing de versión sobre el objetivo.
- Un objetivo cancelado no puede ser reactivado por una operación de reanudación obsoleta.
- Añadida regresión concurrente para validar la transición terminal.

**Avance global estimado actual: 67.5%.**


### AEE — revalidación de snapshots del scheduler autónomo (2026-11-22)

- `runAutonomousCycles()` vuelve a leer el estado durable justo antes de ejecutar cada objetivo seleccionado.
- Objetivos pausados, cancelados o terminales desde la fotografía inicial se omiten sin consumir ciclos.
- Añadida regresión que pausa un objetivo después de obtener el listado y antes de procesar el candidato.

**Avance global por promedio de fases: 54.5%.**

### AEE — snapshot seguro del supervisor (2026-11-22)

- `supervise()` revalida cada objetivo contra el estado durable antes de recovery/reconciliation.
- Pausas y estados terminales concurrentes prevalecen sobre el snapshot inicial; no se ejecuta recovery sobre objetivos ya pausados/cancelados.
- Regresión de integración añadida para la carrera entre el listado del supervisor y `pause()`.

**Avance global estimado por fases: 54.5%.**


## Hardening AEE (2026-11-22, atomicidad del store en memoria)

- `InMemoryAeeOrchestrationStore.createObjectiveBundle()` ahora valida todos los IDs, relaciones objetivo-tarea y prepara copias antes de mutar cualquier colección.
- Una tarea con `objectiveId` incorrecto o un ID duplicado ya no deja un objetivo/parte del bundle insertado; el comportamiento coincide con el contrato all-or-nothing de los stores SQLite/PostgreSQL.
- Añadida regresión para mismatch de objetivo y duplicados, verificando que objetivo, tareas e idempotencia permanecen intactos tras el rechazo.
- El cambio es una corrección de consistencia del adaptador de memoria; no modifica porcentajes de fase sin una nueva evidencia de aceptación integral.
- Tests añadidos; ejecución de esta revisión pendiente.


### AEE — escritura atómica de journal y decisiones (2026-11-22)

- Añadido el método `appendJournal(event, decision)` al contrato común de persistencia.
- SQLite inserta evento y decisión en una sola transacción; cualquier fallo revierte ambos registros.
- PostgreSQL los inserta mediante una sola sentencia CTE, evitando transacciones partidas cuando se utiliza un `Pool`.
- `AeeOrchestrator.journal()` usa ahora esta operación para que los eventos de auditoría y sus decisiones no queden desincronizados.
- El adapter en memoria implementa el mismo contrato.
- La validación automatizada de este cambio queda pendiente; no se presenta como test ejecutado ni como certificación productiva.

**Avance global estimado por promedio de fases: 54.7%.**


### AEE journal transaccional — 2026-11-22

- Añadida regresión multiproceso/SQLite para appendJournal(): una colisión en la decisión provoca rollback completo y no deja el evento previamente insertado.
- La implementación SQLite ya usa transacción inmediata; la implementación PostgreSQL mantiene el par evento+decisión en una única sentencia atómica.
- Esto cierra una evidencia concreta de atomicidad del journal sin declarar todavía aceptación end-to-end de producción.


### AEE — retry acotado de cancelación de tareas (2026-11-22)

- `cancel()` mantiene el CAS como autoridad sobre el objetivo y ahora reintenta de forma acotada la transición de cada tarea no terminal cuando su propio CAS pierde una carrera.
- La tarea se recarga antes de cada reintento, evitando reutilizar una versión obsoleta.
- Regresión añadida para una pérdida CAS inyectada en la primera actualización de cancelación; se exige convergencia a `objective=canceled` y `task=canceled`.
- No se presenta esta mejora como certificación productiva ni como ejecución completa de las suites.

**Avance global estimado por promedio de fases: 54.5%.**


### AEE — fencing de resultado de objetivo y task CAS (2026-11-22)

- `updateObjectiveOutcome()` revalida el conjunto durable de tareas antes de calcular estados terminales, reduciendo el riesgo de decidir con una fotografía obsoleta.
- `dispatchTask()` solo registra `task.completed` cuando la actualización CAS de la tarea realmente ganó; una carrera perdida ya no produce un journal terminal falso.
- Regresión añadida para una mutación concurrente durante el snapshot de tareas.
- Validación completa de suites y aceptación productiva siguen pendientes.

**Avance global estimado por promedio de fases: 54.5%.**


### AEE — consistencia CAS SQLite/PostgreSQL y snapshot durable (2026-11-22)

- Verificados los dos adapters de persistencia: la actualización de objetivo y tarea usa el mismo patrón de fencing por `version`, sin aceptar una escritura sobre una versión obsoleta.
- El orquestador dejó de pasar `tasks/progress` calculados antes de la última relectura; `updateObjectiveOutcome()` obtiene el estado durable antes de resolver transiciones terminales.
- Esto reduce divergencias producidas por decisiones derivadas de snapshots antiguos; la atomicidad multi-fila sigue siendo una propiedad separada y no se presenta como garantizada por este CAS.
- Validación completa de suites y aceptación productiva siguen pendientes.

**Avance global estimado por promedio de fases: 54.5%.**


### AEE — idempotencia durable frente a carreras (2026-11-22)

- `submitObjective()` ahora tolera la carrera entre lectura de idempotencia y la restricción única de persistencia: reconsulta el objetivo ganador y conserva el contrato idempotente si la entrada es equivalente.
- Se añadió una prueba de integración PostgreSQL para dos creadores concurrentes con la misma clave, verificando convergencia a un único objetivo.
- No se declara ejecución de PostgreSQL ni aceptación end-to-end sin un entorno de base de datos de integración disponible.

**Avance global estimado por promedio de fases: 54.5%.**
