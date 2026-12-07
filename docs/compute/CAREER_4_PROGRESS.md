# Carrera 4 — Model Registry, artefactos e inferencia distribuida

**Estado: implementación parcial. Cortes 4A y 4B entregados; no hay inferencia distribuida.**

Este corte registra y aprueba modelos, exige un manifiesto de artefacto verificado antes de asignar jobs y entrega ese manifiesto al worker al reclamar un trabajo. Todavía no descarga artefactos, no los distribuye a nodos y no ejecuta runtimes.

## Entregado en 4A

### Persistencia dual

- Migración PostgreSQL `packages/db/migrations/sql/0060_compute_model_registry.sql`.
- Espejo SQLite en `packages/db/src/migrator.ts` con el identificador `0060_compute_model_registry`.
- Tablas:
  - `compute_models`: identidad, versión, licencia, evidencia, hash SHA-256, tamaño, contexto, VRAM mínima, runtime, capacidades, estado y aprobador.
  - `compute_model_events`: registro, actualización, aprobación y desactivación.

### Registro y aprobación

- `GET /api/admin/compute/models`: catálogo administrativo completo, incluida la evidencia de licencia.
- `POST /api/admin/compute/models`: registra un modelo en `pending_review`.
- `PATCH /api/admin/compute/models/:id`: actualiza metadatos y aplica transiciones de estado.
- Permisos: `admin:read` para lectura, `admin:write` para mutaciones, más auditoría administrativa durable.

### Puerta fail-closed

Un modelo **no puede** quedar `approved` salvo que cumpla simultáneamente:

- licencia verificada explícitamente (`licenseVerified = true`);
- evidencia de licencia no vacía (mínimo 3 caracteres);
- hash SHA-256 de 64 hex;
- tamaño de artefacto positivo;
- longitud de contexto positiva;
- VRAM mínima positiva;
- runtime en `llama.cpp` o `vllm`;
- aprobador y fecha de aprobación.

El registro fuerza `pending_review` y `licenseVerified = false`; la verificación es un acto administrativo separado y auditado.

### Protección ante cambios materiales

Si un modelo ya aprobado cambia su versión, licencia, hash, tamaño o runtime sin una re-aprobación explícita en la misma solicitud:

- vuelve automáticamente a `pending_review`;
- se limpian aprobador y fecha;
- el modelo desaparece del catálogo de usuario.

Esto evita sustituir un artefacto verificado por otro sin revisión.

### Catálogo de usuario

- `GET /api/compute/models`: solo devuelve modelos `approved` y con licencia verificada.
- Requiere autenticación.
- No expone evidencia de licencia, identificadores internos de operador, aprobador ni motivo de desactivación.
- Expone hash, tamaño, contexto, VRAM mínima, runtime y capacidades para transparencia.
- Si `AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED` está deshabilitado, responde `503 compute_model_registry_disabled`.

### Pruebas

`apps/api/src/compute-node-runtime.test.ts` cubre:

- usuario normal no puede crear modelos;
- registro inicial en `pending_review`;
- aprobación incompleta rechazada;
- aprobación con licencia, hash y requisitos completos;
- visibilidad solo de modelos aprobados;
- desaparición del catálogo tras cambio material;
- re-aprobación explícita;
- desactivación con motivo;
- evidencia de licencia visible solo en administración.

## Entregado en 4B — manifiesto de artefactos y compuerta de scheduler

### Persistencia dual

- Migración PostgreSQL `packages/db/migrations/sql/0062_compute_artifacts.sql`.
- Espejo SQLite en `packages/db/src/migrator.ts` con el identificador `0062_compute_artifacts`.
- Tabla `compute_artifacts`: modelo, SHA-256, tamaño, `storageKey`, estado, verificador, fecha, motivo de rechazo/revocación, metadatos y actor de creación.
- Restricciones: SHA-256 hexadecimal de 64 caracteres, tamaño positivo acotado a 1 TiB, estado permitido y verificación con actor/fecha obligatorios.
- Índice único `(model_id, artifact_sha256)` para idempotencia y un solo manifiesto por identidad de artefacto.

### Registro y verificación

- `GET /api/admin/compute/artifacts`: listado administrativo filtrable por modelo y estado.
- `POST /api/admin/compute/models/:id/artifacts`: registra un manifiesto en `pending_review`.
- `POST /api/admin/compute/artifacts/:id/verify`: verifica el manifiesto mediante acto administrativo auditado.
- `POST /api/admin/compute/artifacts/:id/revoke`: revoca un manifiesto verificado.
- Un manifiesto solo puede registrarse si su SHA-256 coincide con el declarado por el modelo y su tamaño coincide cuando el modelo lo declara.
- Un manifiesto revocado no puede volver a verificarse; se debe registrar uno nuevo.
- Todas las rutas exigen `admin:read`/`admin:write` y responden `503 compute_artifacts_disabled` si la flag está apagada.

### Compuerta fail-closed del scheduler

- `AXYRON_COMPUTE_ARTIFACTS_ENABLED=false` por defecto.
- El scheduler no asigna ningún job si la flag está apagada.
- El scheduler solo considera modelos `approved` con licencia verificada **y** un manifiesto `verified` cuyo SHA-256 coincide con el modelo.
- Un job encolado sin manifiesto verificado permanece `queued`; no se marca como fallido ni se asigna a un nodo.
- El worker recibe `artifact: { id, sha256, sizeBytes, storageKey }` únicamente al reclamar el job. La API administrativa no expone el manifiesto como instrucción ejecutable.
- El resumen administrativo añade conteos reales de artefactos y el estado de la flag.

### Pruebas

`apps/api/src/compute-node-runtime.test.ts` cubre además:

- un job encolado no se asigna sin manifiesto verificado;
- el manifiesto pendiente se verifica con un acto administrativo;
- el job se asigna después de la verificación y el worker recibe hash, tamaño y `storageKey`;
- el resumen refleja un artefacto verificado;
- las rutas de artefactos responden `503 compute_artifacts_disabled` con la flag apagada.

### Verificación ejecutada

| Verificación | Resultado |
|---|---|
| Typecheck `@axyron/api` | OK |
| `compute-node-runtime.test.ts` | 5/5 |
| Migración `0062` en SQLite | OK |
| Migración `0062` en PostgreSQL real | OK dentro de transacción con `ROLLBACK`; tabla e índices confirmados |
| Proxy TCP temporal de PostgreSQL | Creado para la validación y eliminado después |

## No entregado / bloqueos deliberados

- No hay almacenamiento, descarga automática, distribución ni firma criptográfica de artefactos. El manifiesto registra identidad y ubicación, pero no prueba por sí mismo la integridad del contenido.
- No hay anclaje de claves ni firma del Model Registry.
- No hay descarga ni verificación de hash en el agente; el worker recibe el manifiesto, pero no puede ejecutarlo.
- No hay adaptador de inferencia `llama.cpp` o `vLLM`.
- No hay ejecución single-node, sandbox, carga de modelo, validación de resultados ni metering.
- No hay sincronización de modelos hacia el agente.
- Hay jobs y scheduler, pero no cuotas Free conectadas a este catálogo.
- No hay revisión legal de licencias: la aprobación es una decisión administrativa registrada, no una certificación jurídica automática.
- PostgreSQL se usó para validar la migración `0062` con `ROLLBACK`; la suite completa sigue ejecutándose en SQLite.

## Criterios de aceptación 4A

| ID | Requisito | Evidencia | Estado |
|---|---|---|---|
| C4A-01 | Registro con identidad, versión, licencia y requisitos | `compute_models`, API admin | Implementado; probado en SQLite |
| C4A-02 | Estado inicial fail-closed | `pending_review`, `licenseVerified=false` | Implementado; probado en SQLite |
| C4A-03 | Aprobación exige licencia, hash y requisitos | validación + `CHECK` de base de datos | Implementado; probado en SQLite |
| C4A-04 | Catálogo de usuario solo con modelos aprobados | `/api/compute/models` | Implementado; probado en SQLite |
| C4A-05 | Cambio material revoca aprobación | `compute-admin.ts` + prueba | Implementado; probado en SQLite |
| C4A-06 | Desactivación con motivo | PATCH + validación | Implementado; probado en SQLite |
| C4A-07 | Auditoría de eventos de modelo | `compute_model_events` | Implementado |
| C4A-08 | Distribución y ejecución de modelos | — | **No implementado** |
| C4A-09 | Runtime `llama.cpp`/`vLLM` | — | **No implementado** |
| C4A-10 | Metering y liquidación | — | **No implementado** |
| C4A-11 | Paridad PostgreSQL ejecutada | SQL 0060 | **Pendiente de ejecución real** |

## Criterios de aceptación 4B

| ID | Requisito | Evidencia | Estado |
|---|---|---|---|
| C4B-01 | Manifiesto de artefacto por modelo | `compute_artifacts`, API admin | Implementado; probado en SQLite |
| C4B-02 | SHA-256 y tamaño coherentes con el modelo | validación + índice único | Implementado; probado en SQLite |
| C4B-03 | Verificación administrativa explícita | `POST /artifacts/:id/verify` | Implementado; probado en SQLite |
| C4B-04 | Revocación sin reutilización | `POST /artifacts/:id/revoke` | Implementado; probado en SQLite |
| C4B-05 | Scheduler no asigna sin manifiesto verificado | compuerta `a.id IS NOT NULL` + flag | Implementado; probado en SQLite |
| C4B-06 | Worker recibe manifiesto al reclamar | `workerComputeJob().artifact` | Implementado; probado en SQLite |
| C4B-07 | Observabilidad de artefactos | resumen admin + paneles | Implementado |
| C4B-08 | Firma criptográfica y anclaje de claves | — | **No implementado** |
| C4B-09 | Descarga, hash local y distribución | — | **No implementado** |
| C4B-10 | Runtime aislado y ejecución real | — | **No implementado** |
| C4B-11 | Migración PostgreSQL 0062 | SQL 0062 | Validada con `ROLLBACK`; pendiente suite completa |

## Resultado de verificación del corte 4A

| Verificación | Resultado |
|---|---|
| Typecheck `@axyron/db` | OK |
| Typecheck `@axyron/api` | OK |
| `compute-node-runtime.test.ts` | 4/4, incluida la puerta de licencia y el catálogo |
| Motor de base de datos | SQLite |
| PostgreSQL | No ejecutado en este entorno |

## Restricciones para el siguiente corte

Antes de ejecutar cualquier modelo:

1. firmar el manifiesto de artefacto y anclar la clave pública del Model Registry;
2. implementar almacenamiento, descarga y verificación de hash en el agente;
3. implementar el adaptador de runtime y el executor aislado;
4. definir validación de resultados y canarios;
5. conectar metering y cuotas;
6. mantener `AXYRON_COMPUTE_WORKER_API_ENABLED=false` hasta completar seguridad y evidencia operativa.
