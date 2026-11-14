# Fase 22 — Análisis de los 12 fallos de `@axyron/aee`

**Base:** `6cd985fb8ae685f2789eb95172a8e091f4e4eebf` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Análisis de solo lectura. No se modificaron `packages/aee/src/` ni sus tests. Resultado actual: **133 tests, 121 pass, 12 fail**. Los fallos son preexistentes y no se deben a dependencias ausentes ni a errores de compilación.

## 1. Resumen

Los 12 fallos se agrupan en tres causas:

| Causa | Tests | Naturaleza |
|---|---:|---|
| Owner del lease del outbox no coincide con el owner del dispatch | 9 | Defecto del fixture de test |
| El dispatcher no invoca `assertWorker` antes de `assertWorkerCapability` | 1 | Brecha de contrato del test / producción |
| `Object.getOwnPropertyDescriptors` invoca getters de arrays | 1 | Defecto real de comportamiento en producción |
| `Date` compartido mutado entre tests | 2 | Defecto de aislamiento del fixture |

Un test puede tener más de una causa (74 y 80).

## 2. Fallos detallados

### 67. `worker-bound dispatcher route exposes only its bound memory session`

- **Ubicación:** `dispatcher.test.ts:105`.
- **Esperado:** `["worker-30", "worker-30", "aee:training:monitor", "worker-30", "worker-30"]`.
- **Obtenido:** `["worker-30", "aee:training:monitor", "worker-30", "worker-30"]`.
- **Causa:** el dispatcher solo llama `assertWorkerCapability`; el test espera una llamada explícita previa a `assertWorker`. La capacidad ya autoriza identidad, pero la secuencia esperada del test no se cumple.
- **Corrección propuesta:** P4, llamar `assertWorker` antes de `assertWorkerCapability`. Alternativa: ajustar la expectativa del test si el propietario acepta que la comprobación de capacidad es suficiente.

### 68. `dispatcher rejects a worker route when its required capability is missing`

- **Ubicación:** `dispatcher.test.ts:148`.
- **Esperado:** error `/worker_memory_capability_denied/`.
- **Obtenido:** `worker_outbox_lease_invalid_or_expired`.
- **Causa:** el test llama `dispatchOnce("capability-denial-test")`, pero `fakeOutbox` devuelve un lease con owner fijo `"dispatcher-test"`. El dispatcher rechaza el lease antes de comprobar la capacidad, lo cual es correcto.
- **Corrección propuesta:** T1, hacer que el lease falso use el owner recibido por `claim`.

### 69. `dispatcher fails closed when no durable dispatch authorizer is configured`

- **Ubicación:** `dispatcher.test.ts:173`.
- **Esperado:** `/worker_dispatch_authorizer_unavailable/`.
- **Obtenido:** `worker_outbox_lease_invalid_or_expired`.
- **Causa:** mismo desajuste de owner (`"missing-authorizer-test"`).
- **Corrección propuesta:** T1.

### 70. `dispatcher refuses execution when governed dispatch authorization is denied`

- **Ubicación:** `dispatcher.test.ts:204`.
- **Esperado:** `/worker_dispatch_authorization_denied/`.
- **Obtenido:** `worker_outbox_lease_invalid_or_expired`.
- **Causa:** mismo desajuste de owner (`"authorization-denial-test"`).
- **Corrección propuesta:** T1.

### 73. `worker-bound dispatcher uses durable receipt and skips completed redelivery`

- **Ubicación:** `dispatcher.test.ts:258`.
- **Esperado:** `summary.delivered === 1`.
- **Obtenido:** `0`.
- **Causa:** owner `"receipt-test"` no coincide con el lease fijo; el dispatcher reintenta antes de consultar el recibo completado.
- **Corrección propuesta:** T1.

### 74. `dispatcher refuses to acknowledge a handler result after its outbox lease expires`

- **Ubicación:** `dispatcher.test.ts:301`.
- **Esperado:** `releasedAt.toISOString() === "2035-01-01T00:02:00.000Z"`.
- **Obtenido:** `undefined`.
- **Causa 1:** owner `"lease-expiry-test"` no coincide con el lease fijo; el handler nunca se ejecuta.
- **Causa 2:** `releasedAt` se asigna dentro de un callback y TypeScript lo estrecha a `null`/`never` (TS2339), lo que además mantiene el typecheck en rojo. El test sí se ejecuta porque `tsx` transpila sin typecheck.
- **Corrección propuesta:** T1 + T2. Con el owner correcto, el flujo de expiración, liberación del recibo y reintento debería ejecutarse como espera el test.

### 75. `dispatcher gives handlers an isolated copy of the event payload`

- **Ubicación:** `dispatcher.test.ts:340`.
- **Esperado:** `summary.delivered === 1`.
- **Obtenido:** `0`.
- **Causa:** owner `"payload-isolation-test"` no coincide con el lease fijo.
- **Corrección propuesta:** T1.

### 76. `dispatcher rejects non-JSON event payloads before invoking handlers`

- **Ubicación:** `dispatcher.test.ts:375`.
- **Esperado:** `/invalid_worker_event_payload/`.
- **Obtenido:** `worker_outbox_lease_invalid_or_expired`.
- **Causa:** owner `"invalid-payload-test"` no coincide con el lease fijo; se rechaza antes de clonar el payload.
- **Corrección propuesta:** T1. El rechazo de `Date` ya funciona una vez alcanzado.

### 77. `authorization cannot mutate the payload delivered to the worker handler`

- **Ubicación:** `dispatcher.test.ts:417`.
- **Esperado:** `summary.delivered === 1`.
- **Obtenido:** `0`.
- **Causa:** owner `"authorization-payload-isolation-test"` no coincide con el lease fijo.
- **Corrección propuesta:** T1.

### 80. `dispatcher rejects arrays with overridden methods without invoking them`

- **Ubicación:** `dispatcher.test.ts:587`.
- **Esperado:** `/invalid_worker_event_payload/` y `methodCalls === 0`.
- **Obtenido:** `worker_outbox_lease_invalid_or_expired`.
- **Causa 1:** owner `"array-method-override-test"` no coincide con el lease fijo.
- **Causa 2:** incluso con el owner correcto, `Object.getOwnPropertyDescriptors` invoca el getter propio `map` al construir los descriptores, por lo que `methodCalls` sería 1. El test exige que no se invoque.
- **Corrección propuesta:** T1 + P2. El helper de descriptores debe usar `Reflect.ownKeys` y `Object.getOwnPropertyDescriptor` por clave, rechazando la clave extra sin ejecutar el getter.

### 128. `fencing sequence exhaustion fails closed without leasing a task`

- **Ubicación:** `runtime.test.ts:377`.
- **Error:** `invalid_task_window`.
- **Traza:** `cloneTask` (`runtime.ts:234`) ← `enqueue` (`runtime.ts:327`).
- **Causa:** el test 348 muta el `Date` compartido `start` con `task.createdAt.setUTCFullYear(2040)`. Los `makeTask` posteriores usan `createdAt` de 2040 y `deadlineAt` de 2030, por lo que `deadlineAt <= createdAt` y `cloneTask` rechaza la tarea antes de llegar al fencing.
- **Corrección propuesta:** T4, clonar `start` dentro de `makeTask` para que cada tarea tenga fechas independientes.

### 129. `failure reporting rejects invalid reasons without changing the lease`

- **Ubicación:** `runtime.test.ts:391`.
- **Error:** `invalid_task_window`.
- **Traza:** misma que 128.
- **Causa:** comparte el `Date` mutado por el test 348. Es un fallo de orden/aislamiento, no de `fail`.
- **Corrección propuesta:** T4.

## 3. Evidencia de ejecución

```text
npm run test -w @axyron/aee
# tests 133
# pass 121
# fail 12
```

Fallos: 67, 68, 69, 70, 73, 74, 75, 76, 77, 80, 128, 129.

## 4. Interpretación de seguridad

- El dispatcher **rechaza correctamente** leases con owner distinto; los nueve fallos de owner no indican una vulnerabilidad de producción.
- La ausencia de `assertWorker` es una brecha de contrato de prueba, no una autorización ausente: `assertWorkerCapability` ya valida identidad, estado habilitado, equipo y capacidad.
- La invocación de getters en arrays sí es un defecto real: un payload hostil puede ejecutar código durante la validación. Debe corregirse en producción (P2).
- Los fallos 128/129 demuestran una dependencia de orden entre tests, no un fallo del runtime.

## 5. Criterios de cierre

- Los 12 tests en verde.
- `@axyron/aee`: 133 pass, 0 fail.
- Typecheck de `@axyron/aee`: exit 0.
- Sin cambios de comportamiento no cubiertos por pruebas.
- Sin `any`, `@ts-ignore` ni debilitamiento de `strict`.
- `execution_allowed=false` y entrenamiento real 0%.
