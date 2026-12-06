# Carrera 3 — Compute Controller y Scheduler

**Estado: implementación parcial. Corte 3A entregado; no hay scheduler ni ejecución de trabajos.**

Este corte es aditivo. No modifica `chat.ts`, `gpu_jobs`, el ledger comercial ni Cyber-Core. No habilita inferencia distribuida ni declara producción.

## Entregado en 3A

### Persistencia dual

- Migración PostgreSQL `packages/db/migrations/sql/0059_compute_node_runtime.sql`.
- Espejo SQLite en `packages/db/src/migrator.ts` con el mismo identificador `0059_compute_node_runtime`.
- Tablas:
  - `compute_node_credentials`: token hasheado SHA-256, prefijo no secreto, expiración, estado, último uso y revocación.
  - `compute_node_credential_events`: emisión, rotación y revocación auditables.
  - `compute_node_capabilities`: hardware reportado por el agente, runtimes y reporte completo acotado.
  - `compute_node_heartbeats`: histórico de disponibilidad, VRAM libre, carga y estado.
- Índice único parcial que garantiza **como máximo una credencial activa por nodo**. La rotación revoca la anterior e inserta la nueva en la misma transacción.

### Credenciales de worker

- Emisión bajo demanda por el propietario: `POST /api/compute/nodes/:id/credentials`.
- El token en claro se devuelve **una sola vez**. En reposo solo se conserva el hash.
- Listado de metadatos sin token: `GET /api/compute/nodes/:id/credentials`.
- Revocación: `POST /api/compute/nodes/:id/credentials/revoke`.
- TTL configurable con `AXYRON_COMPUTE_CREDENTIAL_TTL_DAYS` (1–365; 90 por defecto).
- Solo se emiten credenciales para nodos `approved`.
- La suspensión y la revocación administrativa, y la revocación por el propietario, revocan credenciales activas.
- Variables de entorno incorporadas en `.env.example`:
  - `AXYRON_COMPUTE_ENABLED=false`
  - `AXYRON_COMPUTE_WORKER_API_ENABLED=false`
  - `AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED=false`
  - `AXYRON_COMPUTE_CREDENTIAL_TTL_DAYS=90`

### Autenticación de worker

- Middleware `requireComputeNode` con `Authorization: Bearer axc_...`.
- Valida formato, hash, expiración, estado de la credencial y estado `approved` del nodo.
- Un nodo suspendido o revocado pierde acceso aunque conserve un token antiguo.
- Actualiza `last_used_at_ms` como máximo una vez por minuto para evitar escrituras por cada request.
- Si la API de worker está deshabilitada, responde `503 compute_worker_api_disabled` antes de tocar la base de datos.
- Errores estables: `compute_worker_unauthorized`, `compute_node_not_approved`, `compute_worker_auth_unavailable`.

### API de worker (sin ejecución)

- `GET /api/compute/worker/status`
- `POST /api/compute/worker/capabilities`
- `POST /api/compute/worker/heartbeat`

Capacidades aceptadas (reportadas, no verificadas):

- versión del agente, SO, arquitectura;
- núcleos de CPU y RAM;
- número de GPU y VRAM total;
- runtimes declarados (`llama.cpp`, `vllm`);
- reporte estructurado con límite de 64 KB.

El heartbeat:

- inserta histórico y actualiza `compute_nodes.last_heartbeat_at_ms` en la misma transacción;
- exige que el nodo siga `approved` mediante actualización condicional;
- devuelve `executionEnabled: false`.

**No existe todavía** polling de trabajos, leases, reporte de resultados, reintentos ni scheduler.

### Read model administrativo

- `GET /api/admin/compute/summary`: nodos por estado, nodos online, credenciales activas, capacidades reportadas y modelos por estado. Todos los valores proceden de la base de datos; no hay métricas de demostración.
- `GET /api/admin/compute/nodes`: nodos con propietario, huella, heartbeat, estado online y resumen de hardware.
- `GET /api/admin/compute/nodes/:id`: nodo, capacidades completas, últimos 20 heartbeats, últimas 10 credenciales y eventos de nodo/credenciales.
- Los endpoints administrativos usan `requireAuth`, `requireAdmin` y `auditAdminAccess`.

### Pruebas

- `apps/api/src/compute-node-runtime.test.ts` cubre:
  - credencial denegada para nodo pendiente;
  - emisión y rotación con invalidación del token anterior;
  - ausencia de token/hash en el listado de metadatos;
  - heartbeat y capacidades con token válido;
  - resumen y detalle administrativo con datos reales;
  - suspensión/revocación y pérdida de acceso;
  - rechazo de tokens ausentes, malformados o desconocidos;
  - separación de permisos usuario/admin.

## No entregado / bloqueos deliberados

- No hay `compute_jobs`, cola, scheduler, leases, fencing, timeouts, reintentos, cancelación ni recuperación.
- No hay polling de trabajos ni recepción de resultados firmados.
- No hay ejecución de runtime, sandbox, aislamiento de GPU ni control térmico.
- No hay rotación automática programada de credenciales; la rotación es explícita.
- No hay detección de anomalías ni trust engine.
- No hay paginación administrativa ni retención/compactación de heartbeats; ambos son necesarios antes de operar a escala.
- No hay evidencia de ejecución PostgreSQL en este entorno; el SQL está escrito y el camino SQLite está cubierto por pruebas. La paridad PostgreSQL requiere ejecutar la suite contra una instancia real.
- No hay despliegue, CI ni migración aplicada a producción.
- No se declara soporte Windows; el agente sigue fallando cerrado hasta verificar ACL/DPAPI nativas.

## Criterios de aceptación 3A

| ID | Requisito | Evidencia | Estado |
|---|---|---|---|
| C3A-01 | Credenciales de worker revocables y con hash en reposo | `compute_node_credentials`, `compute-credentials.ts` | Implementado; probado en SQLite |
| C3A-02 | Una sola credencial activa por nodo | índice único parcial + transacción de rotación | Implementado; probado en SQLite |
| C3A-03 | Token mostrado una sola vez | `POST /nodes/:id/credentials` + test de metadatos | Implementado; probado en SQLite |
| C3A-04 | Nodo pendiente no obtiene credencial | validación de estado + test | Implementado; probado en SQLite |
| C3A-05 | Suspensión/revocación invalidan acceso | revocación de credenciales + middleware de estado | Implementado; probado en SQLite |
| C3A-06 | Heartbeat transaccional y condicionado a `approved` | `compute-worker.ts` | Implementado; probado en SQLite |
| C3A-07 | Capacidades acotadas y marcadas como no verificadas | validación + `verification: reported_unverified` | Implementado; probado en SQLite |
| C3A-08 | Panel administrativo con datos reales | `/api/admin/compute/summary`, `/nodes`, `/nodes/:id` | Implementado; probado en SQLite |
| C3A-09 | API de worker fail-closed por flag | `compute-flags.ts`, middleware | Implementado; flag por defecto `false` |
| C3A-10 | Auditoría administrativa durable | `auditAdminAccess` + `audit_log` verificado en prueba | Implementado; probado en SQLite |
| C3A-11 | Scheduler y ejecución | — | **No implementado** |
| C3A-12 | Paridad PostgreSQL ejecutada | SQL 0059 | **Pendiente de ejecución real** |

## Resultado de verificación del corte 3A

Ejecutado en este entorno:

```bash
npm run typecheck -w @axyron/db
npm run typecheck -w @axyron/api
cd apps/api && node --test --import tsx --import ./src/test-env.mjs src/compute-node-runtime.test.ts
cd apps/api && node --test --import tsx --import ./src/test-env.mjs src/compute-enrollment.test.ts
```

| Verificación | Resultado |
|---|---|
| Typecheck `@axyron/db` | OK |
| Typecheck `@axyron/api` | OK |
| `compute-node-runtime.test.ts` | 4/4 |
| `compute-enrollment.test.ts` | 4/4 |
| Motor de base de datos | SQLite |
| PostgreSQL | No ejecutado en este entorno |

El typecheck del API depende de los symlinks de workspace. Si falta `node_modules/@axyron/ai-model-engine`, ejecutar la instalación de workspaces o crear el enlace correspondiente antes de validar.
