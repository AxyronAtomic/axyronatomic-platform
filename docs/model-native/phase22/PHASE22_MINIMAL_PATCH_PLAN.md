# Fase 22 — Plan de parches mínimos

**Base:** `6cd985fb8ae685f2789eb95172a8e091f4e4eebf` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Plan de solo lectura. No se aplicó ningún parche. La ejecución requiere aprobación explícita e independiente del propietario en `PHASE22_OWNER_CHANGE_APPROVAL.json`.

## 1. Principios

1. Corregir la causa raíz, no silenciar el error.
2. Mantener `strict: true` y no usar `any`, `@ts-ignore`, `@ts-expect-error` ni exclusiones.
3. No cambiar interfaces públicas ni la semántica de seguridad.
4. No actualizar dependencias, lockfile, configuración canónica, datos ni autorizaciones.
5. Cada cambio debe quedar cubierto por las pruebas existentes o por una prueba mínima adicional.
6. Un solo commit F22, reversible con `git revert`.

## 2. Parches de producción

### P1. Guard de transición nula

**Archivo:** `packages/aee/src/cycle/service.ts`

**Cambio:** después de derivar `definition`, añadir:

```ts
if (!definition) throw new CycleError("invalid_transition");
```

**Motivo:** satisface TS18047 sin cambiar el flujo alcanzable; `preflight.kind === "recover"` ya retorna antes.

**Riesgo:** bajo. **Pruebas:** ciclo normal, recuperación, timeout, presupuesto y transición inválida.

### P2. Descriptores propios sin invocar getters

**Archivos:** `packages/aee/src/workers/dispatcher.ts`, `runtime.ts`, `scheduler.ts`

**Cambio:** helper interno común o local que:

- enumere claves con `Reflect.ownKeys`;
- rechace claves símbolo donde ya se rechazan;
- obtenga cada descriptor con `Object.getOwnPropertyDescriptor`;
- devuelva `Record<string, PropertyDescriptor>`.

Sustituir `Object.getOwnPropertyDescriptors(array)` en las rutas de validación por ese helper. Mantener todas las validaciones actuales: prototipo exacto, símbolos, `length` seguro, índices contiguos, enumerabilidad y descriptor de datos.

**Motivo:** elimina TS2551/TS2339 y evita que un getter propio como `map` se ejecute durante la validación (test 80).

**Riesgo:** medio. **Pruebas:** payloads hostiles, arrays dispersos, accesores, símbolos, prototipos alterados, arrays con métodos sobrescritos, catálogo de workers y snapshots.

### P3. Tupla canónica de prohibiciones

**Archivos:** `packages/aee/src/workers/runtime.ts`, `scheduler.ts`

**Cambio:** tras validar que la lista coincide exactamente con las cuatro prohibiciones, devolver la constante readonly canónica (misma tupla de cuatro elementos) en lugar de convertir `string[]` con un cast inseguro.

**Motivo:** elimina TS2352 y conserva el contrato público exacto.

**Riesgo:** bajo. **Pruebas:** definiciones válidas, prohibiciones debilitadas, reordenadas, duplicadas o con elementos extra.

### P4. Verificación explícita de identidad antes de capacidad

**Archivo:** `packages/aee/src/workers/dispatcher.ts`

**Cambio:** antes de `assertWorkerCapability`, llamar `assertWorker(registration.workerId, team)`.

**Motivo:** el test 67 exige la secuencia `assertWorker` → `assertWorkerCapability` → operaciones de memoria. `assertWorkerCapability` ya autoriza identidad, pero el contrato del test codifica una comprobación explícita adicional y defense-in-depth.

**Alternativa permitida solo con decisión del propietario:** ajustar la expectativa del test a cuatro actores si se considera redundante. La opción recomendada es P4 para no debilitar la cobertura.

**Riesgo:** bajo; añade una consulta de autorización. **Pruebas:** worker habilitado, worker deshabilitado, equipo incorrecto, capacidad ausente y capacidad válida.

## 3. Parches de tests

### T1. Owner real en el outbox falso

**Archivo:** `packages/aee/src/workers/dispatcher.test.ts`

**Cambio:** hacer que `fakeOutbox.claim` reciba el owner y devuelva un lease con ese mismo owner:

```ts
claim: async (owner: string) => [{ event, lease: { ...lease, owner } }],
```

**Motivo:** los tests 68, 69, 70, 73, 74, 75, 76, 77 y 80 llaman `dispatchOnce` con owners únicos, pero el fixture devolvía siempre `"dispatcher-test"`. El dispatcher rechazaba correctamente el lease antes de llegar al comportamiento probado.

**Riesgo:** bajo. **Pruebas:** los nueve tests afectados, más los tests 78/79 que validan leases inválidos.

### T2. Lectura de `releasedAt` sin estrechamiento falso

**Archivo:** `packages/aee/src/workers/dispatcher.test.ts`

**Cambio:** leer `releasedAt` mediante una función que devuelva `Date | null`, o una aserción explícita de tipo segura, para evitar que TS lo trate como `never` después del callback.

**Motivo:** TS2339 en la línea 301.

**Riesgo:** bajo. **Pruebas:** test 74 y resto de la suite de dispatcher.

### T3. Anotación del authorizer de governance

**Archivo:** `packages/aee/src/workers/governance.test.ts`

**Cambio:** anotar `input` con el tipo del authorizer o `unknown` cuando el fixture se pasa como `never`.

**Motivo:** TS7006 bajo `noImplicitAny`.

**Riesgo:** bajo. **Pruebas:** suite de governance.

### T4. Fixtures de runtime y aislamiento de fechas

**Archivo:** `packages/aee/src/workers/runtime.test.ts`

**Cambios:**

1. Tipar `capabilities` como `AeeWorkerCapability[]` y `prohibited` como tupla mutable exacta en los fixtures que necesitan mutación; usar `as never` solo en entradas deliberadamente inválidas.
2. En `makeTask`, clonar `start` para `createdAt` y construir un `deadlineAt` independiente: `createdAt: new Date(start)`, `deadlineAt: new Date(start.getTime() + 3_600_000)`.
3. Para la mutación de `requiredCapabilities` en el test de aislamiento, mutar una copia tipada o usar una aserción local segura.

**Motivo:** los tests 128 y 129 fallan porque el test 348 muta el `Date` compartido `start` a 2040; los `makeTask` posteriores quedan con `deadlineAt` de 2030 y `cloneTask` los rechaza con `invalid_task_window`. También resuelve TS2322/TS2540.

**Riesgo:** bajo. **Pruebas:** toda la suite de runtime, en especial snapshot, fechas hostiles y secuencia de fencing.

### T5. Tupla exacta en scheduler

**Archivo:** `packages/aee/src/workers/scheduler.test.ts`

**Cambio:** construir `supplied.prohibited` como tupla exacta readonly o mutable según la mutación necesaria, sin spread que degrade a `string[]`.

**Motivo:** TS2322 en la línea 54.

**Riesgo:** bajo. **Pruebas:** instalación de catálogo, snapshots y rechazo de catálogos inválidos.

## 4. Orden de aplicación

1. P1, P2 y P3: eliminan los 19 errores únicos de producción.
2. P4: alinea el dispatcher con el test 67.
3. T1–T5: eliminan los 8 errores de tests y los 12 fallos de comportamiento.
4. Ejecutar typecheck por paquete y global.
5. Ejecutar suites API, DB, AEE y F13–F21.
6. Revisar `git diff` para confirmar que no se tocó nada fuera del alcance.
7. Commit F22 y sincronización normal.

## 5. Criterios de aceptación

- `npm run typecheck -w @axyron/aee` → exit 0.
- `npm run typecheck -w @axyron/api` → exit 0.
- `npm run typecheck` → exit 0, **0 ocurrencias**.
- `npm run test -w @axyron/aee` → **133 pass, 0 fail**.
- `npm run test -w @axyron/api` → 66 tests, 64 pass, 2 skipped, 0 fail.
- `npm run test -w @axyron/db` → 84 tests, 60 pass, 0 fail, 24 skipped.
- F13–F21 → **82 passed**.
- Sin `any`, `@ts-ignore`, `@ts-expect-error`, `skipLibCheck` nuevo, `exclude` nuevo ni `@ts-nocheck`.
- Sin cambios en `packages/aee-contracts/src/workers.ts`, `tsconfig*.json`, `package.json`, `package-lock.json`, `configs/training_axyron_first_real_training_v1.json`, autorizaciones, datos, corpus, tokenizer ni artefactos.
- `execution_allowed=false` y entrenamiento real 0%.
- `git diff --stat -- packages/aee/src` contiene únicamente los archivos autorizados.

## 6. Riesgos y reversión

| Riesgo | Mitigación |
|---|---|
| Cambio semántico en validación de payloads | Mantener pruebas hostiles y revisar cada comprobación; no relajar errores. |
| Consulta adicional en dispatcher | Medir impacto; el flujo ya consulta capacidad y recibo. |
| Fixtures que ocultaban fallos reales | Ejecutar la suite completa, no solo los tests afectados. |
| Regresión en F13–F21 | Ejecutar la suite de integración antes del commit. |
| Cambio accidental fuera de alcance | `git diff --name-only` y revisión previa al commit. |

Reversión: un único commit F22; `git revert <sha>` restaura el estado previo sin tocar datos ni infraestructura.

## 7. Estado

**No aplicado.** El plan no modifica archivos. La autorización debe registrar el alcance exacto. Crear el paquete de autorización no equivale a aprobar los parches.
