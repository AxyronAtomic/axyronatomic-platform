# Carrera 4 — Model Registry e inferencia distribuida

**Estado: implementación parcial. Corte 4A entregado; no hay inferencia distribuida.**

Este corte registra y aprueba modelos, pero no descarga artefactos, no los distribuye a nodos y no ejecuta runtimes.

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

## No entregado / bloqueos deliberados

- No hay almacenamiento, descarga, distribución ni firma de artefactos.
- No hay manifiesto firmado por modelo ni anclaje de claves del Model Registry.
- No hay adaptador de inferencia `llama.cpp` o `vLLM`.
- No hay ejecución single-node, sandbox, carga de modelo, validación de resultados ni metering.
- No hay sincronización de modelos hacia el agente.
- No hay jobs, scheduler ni cuotas conectadas a este catálogo.
- No hay revisión legal de licencias: la aprobación es una decisión administrativa registrada, no una certificación jurídica automática.
- No hay evidencia de ejecución PostgreSQL en este entorno; el camino SQLite está cubierto por pruebas.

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

1. definir y firmar el manifiesto de artefacto;
2. implementar almacenamiento y verificación de hash en el agente;
3. implementar el adaptador de runtime y el executor aislado;
4. definir validación de resultados y canarios;
5. conectar metering y cuotas;
6. mantener `AXYRON_COMPUTE_WORKER_API_ENABLED=false` hasta completar seguridad y evidencia operativa.
