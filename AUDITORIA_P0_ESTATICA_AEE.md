# Auditoría P0 estática — AEE (cola de workers) — Axyron Atomic

Estado de verificación: **PARTIALLY VERIFIED — 2026-11-26**. El análisis original se hizo por lectura de código. En esta sesión se reprodujeron y corrigieron F1, F8 y F9, y se ejecutaron typecheck, tests de workspace, build e integración PostgreSQL aislada. F2, F3, F5, F6 y F7 siguen abiertos (ver «Actualización 2026-11-26»).

## Actualización 2026-11-26

### Corregido y verificado

- **F1 — escalado de riesgo:** el guard anterior solo comparaba pertenencia a `read_only`; un contrato `proposal` aceptaba una tarea `controlled_write`. Ahora se compara el rango completo (`read_only < proposal < controlled_write`) y se falla cerrado ante riesgos desconocidos. Test: `rejects proposal-to-controlled-write escalation without relying on read_only equality`.
- **F8 — worker/task nulos:** `evaluateAeeWorkerAssignment` accedía a `worker.risk`/`task.risk` antes de validar el objeto. Ahora valida identidad primero y devuelve `missing_capability` en vez de lanzar `TypeError`. Test: `fails closed instead of throwing on missing runtime worker or task`.
- **F9 — secretos en `last_error`:** SQLite y PostgreSQL redactan patrones de credenciales (`sk-…`, JWT, claves privadas, etc.) antes de persistir el motivo de fallo. Helper: `sanitizeAeeWorkerErrorText` en `@axyron/aee-contracts`.
- **Contrato de lease vencido:** se alinearon los tests con el comportamiento endurecido: `fail` después de expirar el lease lanza `stale_or_invalid_worker_lease`; la tarea permanece `leased` hasta que `reapExpired` la dead-letteriza. Aplicado en SQLite y PostgreSQL.

### Evidencia ejecutada

- `npm run typecheck` — PASS.
- `npm test` — PASS en todos los workspaces (sin fallos).
- `npm run build` — PASS.
- `node scripts/check-edge-imports.mjs apps/api/src/worker.ts` — PASS.
- `POSTGRES_TEST_ADMIN_URL=postgresql://… node scripts/run-postgres-integration-tests.mjs --only=all` — PASS `277/277`.
- `npm audit --audit-level=high` — 0 vulnerabilidades.

### Abierto (no implementado en esta sesión)

- **F2 — inanición del claim:** corregido en `main` con paginación keyset por `(created_at_ms,id)` en SQLite y PostgreSQL. El claim recorre páginas de 100 hasta encontrar una tarea elegible o agotar la cola, sin quedarse bloqueado en el primer grupo incompatible. Se añadieron regresiones con 105 tareas incompatibles antes de una elegible. **Pruebas añadidas, todavía no ejecutadas; no declarar PASS.**
- **F3 — retry/defer:** la cola no distingue error permanente/transitorio ni aplica `available_at_ms`/backoff; requiere migración y propagación de `retryable`/`category`.
- **F5 — reloj de aplicación:** `nowMs` sigue viniendo del llamador; no se usa `clock_timestamp()` en PostgreSQL.
- **F6 — secuencia fencing global:** el `UPDATE … id='global'` serializa claims; correcto pero limita rendimiento.
- **F7 — `requeue()`:** reinicia `attempts` y no limpia `last_error`; no tiene llamador de producción, pero falta auditoría de permiso/audit log si se expone.

---

## Análisis original (por lectura de código)

## Alcance
Revisado: `worker-protocol.ts`, `workers.ts`, `worker-queue.ts` (versión PostgreSQL, 590 líneas), migración `0014_aee_workers_queue.sql`.
NO revisado todavía: GPU Bridge (transfers, multipart, object storage), cola SQLite, rutas `gpu-bridge-worker`, `inference-jobs`, webhooks QvaPay, ledger/settlement, `migrator.ts`.

## Lo que está bien (por lectura del código)
- Las transiciones son condicionales (`WHERE status='leased' AND worker_id=… AND fencing_token=…`) y `requireLease` bloquea la fila con `FOR UPDATE` y comprueba token, dueño, expiración exacta.
- Un worker con lease vencido no puede `complete`, `fail` ni `renewLease` (`allowExpired=false`).
- El CHECK de la tabla impide estados imposibles: solo `leased` puede tener dueño, lease y token.
- Fencing token monotónico global; `reapExpired` es atómico (dos pasadas en una transacción) y el deadline gana sobre el reintento.
- `dead_letter` es terminal para `claim`/`claimTask` y limpia dueño, lease y token; conserva `attempts`.
- No hay doble liquidación posible a nivel de cola: solo una transición `leased → completed` puede ganar.

## Hallazgos

### F1 — Medio (defensa en profundidad) — `worker-protocol.ts`, `assertAeeWorkerTaskEnvelope`
La comprobación de escalado de riesgo solo se ejecuta si `contract.risk === "read_only"` difiere de `risk === "read_only"`. Con contrato `proposal` y tarea `controlled_write` ambos son `false`, y el escalado NO se rechaza.
Mitigación existente: `evaluateAeeWorkerAssignment` (`workers.ts`) sí compara rangos al hacer claim, así que no es explotable por ese camino. Corregir igualmente:
```ts
const rank = { read_only: 0, proposal: 1, controlled_write: 2 } as const;
if (rank[risk] > rank[contract.risk]) throw new Error("worker_contract_risk_escalation");
```
Test: contrato `proposal` + tarea `controlled_write` debe lanzar.

### F2 — Medio — `worker-queue.ts`, `claim()`
`SELECT … WHERE status='queued' … ORDER BY created_at_ms,id LIMIT 100 FOR UPDATE SKIP LOCKED` y luego filtra en memoria con `evaluateAeeWorkerAssignment`. Si las 100 tareas más antiguas no son aptas para ese worker (capacidades, riesgo), nunca llega a las siguientes (inanición), y mantiene 100 filas bloqueadas durante el bucle.
Corrección: filtrar en SQL por equipo/capacidades (columnas indexadas) o paginar por cursor `(created_at_ms,id)`.

### F3 — Medio — `fail()`
Reencola de inmediato sin espera y sin distinguir errores permanentes de transitorios. El contrato `AeeWorkerErrorEnvelope` ya tiene `retryable` y `category`, pero la cola los ignora: un error permanente consume todos los intentos en bucle.
Corrección: `fail(taskId, assignment, error, { retryable, notBeforeMs })`; migración con `available_at_ms`; `claim` filtra `available_at_ms <= now`; si `retryable=false` ir directo a `dead_letter`.

### F4 — Bajo/Medio — reportes duplicados
`complete`/`fail` repetidos con la misma asignación lanzan `stale_or_invalid_worker_lease`. Es seguro (no hay doble liquidación), pero un reintento legítimo tras un timeout de red recibe error. Asegurar que la ruta lo mapee a 409 (no 500) y que el worker, ante ese 409, consulte la tarea y trate `completed` con su mismo `resultId` como éxito.

### F5 — Medio — reloj de aplicación
`nowMs` viene del llamador (`new Date()`). Con varias instancias de API, el desfase de reloj acorta o alarga leases y la caducidad. Usar el tiempo de la base (`(extract(epoch from clock_timestamp())*1000)::bigint`) o exigir NTP y medir el desfase.

### F6 — Bajo — cuello de botella
`UPDATE aee_worker_runtime_sequence … WHERE id='global'` serializa todos los claims de todos los workers hasta el COMMIT. Es correcto, pero limita el rendimiento. El fencing solo necesita ser monotónico por tarea; puede derivarse de un contador por tarea o de una SEQUENCE.

### F7 — Bajo — `requeue()`
Pone `attempts=0` (se pierde el historial de intentos) y no limpia `last_error`. Confirmar que la ruta que lo llama exige permiso de admin y escribe en `audit_log` con actor. Conservar un contador `total_attempts`.

### F8 — Bajo — `workers.ts`, `evaluateAeeWorkerAssignment`
Accede a `worker.risk` antes de la guarda `!worker`: con `worker` nulo lanza TypeError en vez de denegar (fail closed). Mover la comprobación de `worker`/`task` al principio.

### F9 — Bajo — `fail(error)`
`last_error` se guarda (2000 caracteres) sin pasar por `assertAeeWorkerPayloadSecurity`. Un worker podría persistir credenciales en el texto del error. Validar o enmascarar.

## Próximos pasos (orden recomendado)
1. Escribir tests de concurrencia en PostgreSQL aislado: claim doble, complete concurrente, complete tras reap, reclaim con token viejo, dead-letter por `max_attempts`.
2. Aplicar F1, F8 (triviales) y F3 (migración).
3. Auditar GPU Bridge, ledger/settlement y webhooks QvaPay.

BLOCKED_EXTERNAL para validar: PostgreSQL de pruebas aislado. Comando cuando exista: `npm test` en el workspace de AEE con `DATABASE_URL` apuntando a esa base de test.
