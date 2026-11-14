# Fase 21 — Corrección del typecheck global y estabilización

**Base:** `839cef37d90e60ea70f7fe1b219e18b5d9aa4fdd` · **Modo:** preparación, sin ejecución · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Límite aplicado: no se modificó `packages/aee/src/` ni la configuración canónica, autorizaciones, gates, datos, corpus, tokenizer o artefactos. No se usaron `any`, `@ts-ignore`, exclusiones de compilación ni debilitamiento de `strict`.

## 1. Clasificación de los 47 errores iniciales

El typecheck global compila `packages/aee` dos veces: una como workspace propio y otra desde `apps/api`, que importa `@axyron/aee` apuntando a `src/index.ts`. Por eso 19 errores de producción aparecen duplicados. Hay **47 ocurrencias iniciales = 28 errores únicos**.

| Ocurrencias | Archivo:línea:columna | TS | Causa raíz | Riesgo | Estado |
|---:|---|---|---|---|---|
| 1 | `apps/api/src/lib/aee-worker-maintenance.test.ts:163:5` | TS2322 | `requiredCapabilities` inferido como `string[]`; no asignable a `readonly AeeWorkerCapability[]` de `AeeWorkerTask`. | Bajo | **Corregido** |
| 14 | `packages/aee/src/cycle/service.ts:310:89,104,122,150,185; 311:28; 313:18` (×2 compilaciones) | TS18047 | `definition` se deriva como nullable y TypeScript no conserva el estrechamiento de `preflight` dentro del callback transaccional; falta un guard `if (!definition)` antes de usarlo. | Bajo | Pendiente: requiere `packages/aee/src/` |
| 4 | `packages/aee/src/workers/dispatcher.ts:51:42; 62:40` (×2) | TS2551 / TS2339 | `Object.getOwnPropertyDescriptors(array)` se tipa como arreglo de descriptores; `descriptors.length` queda como `number` y no como descriptor, por lo que `.value`/`.enumerable` no existen en ese tipo. | Medio | Pendiente: requiere `packages/aee/src/` |
| 14 | `packages/aee/src/workers/runtime.ts:50:42,59:25,133:45,138:38,167:17,177:38,185:36` (×2) | TS2551 / TS2339 / TS2352 | Misma limitación de descriptores de arrays; además `string[]` no se convierte de forma segura a la tupla readonly exacta de `prohibited`. | Medio | Pendiente: requiere `packages/aee/src/` |
| 6 | `packages/aee/src/workers/scheduler.ts:53:46,59:26,96:19` (×2) | TS2551 / TS2339 / TS2352 | Misma limitación de descriptores de arrays y conversión de `string[]` a la tupla readonly exacta. | Medio | Pendiente: requiere `packages/aee/src/` |
| 1 | `packages/aee/src/workers/dispatcher.test.ts:301:28` | TS2339 | `releasedAt` se asigna dentro de un callback; el flujo de tipos lo estrecha a `null`/`never` en la aserción. | Bajo | Pendiente: el test está dentro de `packages/aee/src/` |
| 1 | `packages/aee/src/workers/governance.test.ts:18:21` | TS7006 | Parámetro `input` sin anotación con `noImplicitAny`. | Bajo | Pendiente: el test está dentro de `packages/aee/src/` |
| 5 | `packages/aee/src/workers/runtime.test.ts:215:42,227:45,228:45,233:45,353:29` | TS2322 / TS2540 | Los spreads amplían `capabilities`/`prohibited` a `string[]`/tuplas no exactas; además se intenta mutar un arreglo readonly. | Bajo | Pendiente: el test está dentro de `packages/aee/src/` |
| 1 | `packages/aee/src/workers/scheduler.test.ts:54:79` | TS2322 | El spread pierde la tupla exacta de `prohibited` y produce un arreglo de unión no asignable al contrato. | Bajo | Pendiente: el test está dentro de `packages/aee/src/` |

**Total: 47 ocurrencias.** La corrección segura fuera de `packages/aee/src/` es únicamente la de `apps/api`; las otras 46 ocurrencias (27 únicas) están en el directorio protegido.

## 2. Error corregido

- `apps/api/src/lib/aee-worker-maintenance.test.ts`: se importó `type { AeeWorkerTask } from "@axyron/aee-contracts"` y se anotó el fixture `const task: AeeWorkerTask = { ... }`.
- No cambia el contrato público, no cambia runtime, no debilita tipos y conserva las aserciones existentes.
- Resultado: `apps/api` pasa de **20 a 19 errores**; su error propio desaparece. Los 19 restantes provienen de `packages/aee/src/` importado por `apps/api`.

## 3. Errores pendientes y motivo

Los **46 errores restantes** están todos bajo `packages/aee/src/`:

- **19 únicos de producción**, duplicados en `apps/api` y `packages/aee`: `cycle/service.ts`, `workers/dispatcher.ts`, `workers/runtime.ts`, `workers/scheduler.ts`.
- **8 únicos de tests** dentro de `packages/aee/src/workers/`: `dispatcher.test.ts`, `governance.test.ts`, `runtime.test.ts`, `scheduler.test.ts`.

No se corrigieron porque la instrucción prohíbe expresamente modificar `packages/aee/src/`. Las correcciones seguras serían:

1. Guard `if (!definition) throw new CycleError("invalid_transition")` antes del uso transaccional.
2. Tipar los descriptores de arrays con un helper local que convierta `Object.getOwnPropertyDescriptors(array)` a `Record<string, PropertyDescriptor>`, manteniendo las validaciones.
3. Preservar la tupla readonly mediante validación/construcción explícita, sin `as unknown as` gratuito.
4. Anotar los fixtures de test y evitar mutaciones de campos readonly.

## 4. Confirmación sobre `packages/aee/src/`

**Intacto.** `git diff --stat -- packages/aee/src` está vacío. No se modificaron archivos de producción ni tests dentro de ese directorio.

## 5. Typecheck por paquete y global

| Objetivo | Resultado | Errores |
|---|---:|---:|
| `@axyron/aee-contracts` | **exit 0** | 0 |
| `@axyron/db` | **exit 0** | 0 |
| `apps/api` | **exit 2** | 19, todos importados de `packages/aee/src/`; 0 propios |
| `packages/aee` | **exit 2** | 27 (19 producción + 8 tests), todos en `src/` |
| Monorepo (`npm run typecheck`) | **exit 2** | 46 ocurrencias (27 únicas) |

**Comparación:** inicial **47** → actual **46** ocurrencias. Se corrigió 1 error real; no se introdujeron errores nuevos. El resultado no es verde porque el 100% de lo pendiente está en el directorio protegido.

## 6. Pruebas ejecutadas

- `apps/api/src/lib/aee-worker-maintenance.test.ts`: **12 passed, 0 failed**.
- `npm run test -w @axyron/api`: **66 tests, 64 pass, 2 skipped, 0 fail**.
- `@axyron/db` tests: **84 tests, 60 pass, 0 fail, 24 skipped**; typecheck **exit 0**.
- Integración F13–F20: **82 passed**.
- `npm run test -w @axyron/aee`: **133 tests, 121 pass, 12 fail**. Los 12 fallos son preexistentes y de comportamiento en `dispatcher.test.ts`/`runtime.test.ts`; no se modificó `packages/aee` en F21. No son errores de compilación ni de dependencias ausentes.

## 7. Reglas de TypeScript y contratos públicos

- `tsconfig.base.json` sin cambios: `strict: true` intacto.
- Sin `any`, `@ts-ignore`, `@ts-expect-error`, `skipLibCheck` nuevo, `exclude` nuevo ni `// @ts-nocheck`.
- Sin cambios en `packages/aee-contracts/src/workers.ts` ni en interfaces públicas.
- Sin cambios en `configs/training_axyron_first_real_training_v1.json`, autorizaciones, gates, datos, corpus, tokenizer o artefactos.

## 8. Integración F13–F20

Sin regresiones: **82 passed**. Los contratos de F13–F20, el aislamiento GSM8K, los gates, la portabilidad, el readiness y el paquete de activación permanecen sin cambios funcionales.

## 9. Preparación recalculada

**51.0%** de preparación para lanzamiento autorizado, sin doble conteo:

- Software **36/40** (7 controles distintos = 36; `software_repository_typecheck` = 0/4 porque el typecheck global sigue fallando).
- Datos **15/25** (fuentes 8 + GSM8K 7; corpus/tokenizer 0/10).
- Operatividad **0/25**.
- Autorización **0/10**.

Software+datos: **78.46%**. La corrección de 1 error de test no cambia el componente binario de typecheck; el porcentaje se mantiene en **51.0%**.

## 10. Estado de ejecución

**`execution_allowed=false`** y **entrenamiento real 0%**. No se entrenó, no se inicializó el modelo, no se construyó corpus/tokenizer, no se descargaron datos, no se contactó OnlineGPU, no se adquirió GPU y no se publicaron artefactos. Se mantiene el mínimo de **2026-12-01** y la autorización independiente expresa.

## 11. Commit y sincronización

El SHA del commit F21 y el estado de `master`, `main`, `origin/master` y `origin/main` se registran en la confirmación final. Push normal, fast-forward seguro de `main`, sin force push.
