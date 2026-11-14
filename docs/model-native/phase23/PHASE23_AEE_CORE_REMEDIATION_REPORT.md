# Fase 23 — Remediación integral del núcleo AEE

**Base autorizada:** `8e145a50c1fd5a5cc5889266f5612ca9594b3a43` · **Rama:** `master` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Corrección del software AEE bajo autorización expresa del propietario. No se
> inicializó ningún modelo, no se generaron pesos, no se construyó corpus ni
> tokenizer, no se descargaron datasets, no se contactó OnlineGPU, no se alquiló
> GPU, no se creó ningún checkpoint y no se publicó ningún artefacto. La
> configuración canónica, autorizaciones, gates y restricciones GSM8K/test
> permanecen intactos. La remediación Dependabot queda fuera de alcance.

## 1. Defectos corregidos

### Producción

1. **Transición nula no demostrada** (`cycle/service.ts`): guard `fail-closed`
   tras el retorno de recuperación antes de usar `definition`. No altera la ruta
   de recuperación.
2. **Descriptores de arrays mal tipados e invocación de getters**
   (`dispatcher.ts`, `runtime.ts`, `scheduler.ts`): helper
   `ownPropertyDescriptors` con `Reflect.ownKeys` +
   `Object.getOwnPropertyDescriptor`, sin ejecutar accesores y con mapa de
   prototipo nulo (evita contaminación por `__proto__`).
3. **Tupla exacta de prohibiciones** (`runtime.ts`, `scheduler.ts`): se devuelve
   la constante canónica `REQUIRED_PROHIBITIONS` en lugar de convertir `string[]`
   con un cast inseguro.
4. **Casts inseguros de capacidades, equipo y riesgo** (`runtime.ts`,
   `scheduler.ts`): guards de tipo `isWorkerCapability`, `isWorkerTeam`,
   `isWorkerRisk`; sin `as unknown as`.
5. **Verificación explícita de identidad** (`dispatcher.ts`): se llama
   `assertWorker` antes de `assertWorkerCapability` (defense-in-depth).
6. **Error de expiración del lease del outbox** (`dispatcher.ts`): tras validar
   identidad/fencing, la expiración se reporta como
   `worker_outbox_lease_expired`; identidad inválida sigue siendo
   `worker_outbox_lease_invalid_or_expired`. Ambos caminos fallan cerrados.

### Pruebas y aislamiento

7. **Owner del lease en fixtures** (`dispatcher.test.ts`): `fakeOutbox.claim` y
   los leases de recibo usan el `owner` real recibido (9 fallos).
8. **`releasedAt` con estrechamiento falso** (`dispatcher.test.ts`): lectura vía
   función tipada `Date | null`.
9. **Parámetro implícito `any`** (`governance.test.ts`): `authorize(input: unknown)`.
10. **Fixtures con pérdida de tipos** (`runtime.test.ts`, `scheduler.test.ts`):
    definiciones mutables tipadas y tupla exacta; `as never` solo en entradas
    deliberadamente inválidas.
11. **`Date` compartido mutado** (`runtime.test.ts`): `makeTask` clona `start`
    para `createdAt` y calcula un `deadlineAt` independiente.
12. **Prueba de `Date` inválido dependiente de contaminación** (`runtime.test.ts`):
    ahora usa `new Date(NaN)` real y verifica que el `getTime` sobrescrito no se
    invoca.
13. **Regresión del helper**: `own-descriptors.test.ts` verifica que no se
    ejecutan accesores, que se omiten símbolos y que `__proto__` queda como dato
    propio sin alterar el prototipo del objeto.

## 2. Archivos modificados

- `packages/aee/src/cycle/service.ts`
- `packages/aee/src/workers/dispatcher.ts`
- `packages/aee/src/workers/dispatcher.test.ts`
- `packages/aee/src/workers/governance.test.ts`
- `packages/aee/src/workers/runtime.ts`
- `packages/aee/src/workers/runtime.test.ts`
- `packages/aee/src/workers/scheduler.ts`
- `packages/aee/src/workers/scheduler.test.ts`
- `packages/aee/src/workers/own-descriptors.ts` (nuevo)
- `packages/aee/src/workers/own-descriptors.test.ts` (nuevo)
- `packages/aee/src/workers/worker-definition.ts` (nuevo)

Sin cambios en `packages/aee-contracts`, `packages/db`, `apps/api`,
`tsconfig*.json`, `package.json`, `package-lock.json`, configuración canónica,
datos, corpus, tokenizer ni artefactos.

## 3. TypeScript

| Objetivo | Antes (base `8e145a5`) | Después |
|---|---:|---:|
| `@axyron/aee-contracts` | exit 0 | **exit 0** |
| `@axyron/db` | exit 0 | **exit 0** |
| `packages/aee` | exit 2, **27 errores** | **exit 0, 0 errores** |
| `apps/api` | exit 2, **19 importados** | **exit 0, 0 errores** |
| Monorepo | exit 2, **46 ocurrencias / 27 únicas** | **exit 0, 0 errores** |

Causas únicas eliminadas: 27/27. Sin `any`, `@ts-ignore`, `@ts-expect-error`,
`@ts-nocheck`, `skipLibCheck` nuevo ni debilitamiento de `strict`.

## 4. Pruebas

- `@axyron/aee`: **135 tests, 135 pass, 0 fail** (133 originales + 2 regresiones
  nuevas).
- `@axyron/api`: **66 tests, 64 pass, 2 skipped, 0 fail**.
- `@axyron/db`: **84 tests, 60 pass, 24 skipped, 0 fail**.
- Integración F13–F20/F22 (Python): **82 passed**.
- Monorepo `npm run test`: **verde en todos los workspaces**.
- `npm run build`: **exit 0**.
- Guard de imports edge: **OK**.

Los 12 fallos de F22 quedaron resueltos sin cambiar expectativas para ocultar
defectos: se corrigieron fixtures, helper de descriptores y el reporte de
expiración.

## 5. Dependabot (sin cambios)

Tres alertas abiertas, ninguna modificada en F23:

- **#30 y #31** — `@hono/node-server` en `package-lock.json`, rango
  `>= 2.0.0, < 2.1.6`, corregido en `2.1.6`, moderada.
- **#12** — `esbuild` en `package-lock.json`, rango `<= 0.24.2`, corregido en
  `0.25.0`, moderada, cadena de desarrollo.

No se actualizaron dependencias, lockfile ni overrides. La remediación requiere
una fase de seguridad independiente.

## 6. Preparación

Con el typecheck global en verde, el control `software_repository_typecheck`
pasa de **0/4** a **4/4**:

| Dimensión | Peso | Puntos | Estado |
|---|---:|---:|---|
| Software | 40 | **40** | typecheck 4/4 |
| Datos | 25 | 15 | sin cambios |
| Operatividad | 25 | 0 | sin cambios |
| Autorización | 10 | 0 | sin cambios |
| **Total** | **100** | **55** | **55.0%** |

Software+datos: **84.62%** (55/65). El porcentaje restante sigue bloqueado por
datos, operatividad y autorización, no por el núcleo AEE.

## 7. Confirmación de no ejecución

- `execution_allowed=false` permanece activo.
- Entrenamiento real: **0%**; no puede comenzar antes del 1 de diciembre de 2026
  sin autorización independiente.
- Sin inicialización de modelo, pesos, corpus, tokenizer, datasets, GPU,
  créditos, checkpoints, publicación ni contacto con OnlineGPU.
