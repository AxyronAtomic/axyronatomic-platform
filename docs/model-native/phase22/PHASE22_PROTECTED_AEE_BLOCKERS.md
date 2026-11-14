# Fase 22 — Bloqueos protegidos de `@axyron/aee`

**Base:** `6cd985fb8ae685f2789eb95172a8e091f4e4eebf` · **Modo:** `PREPARATION_ONLY_NO_EXECUTION` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Este documento clasifica los bloqueos que impiden el typecheck global verde. No modifica `packages/aee/src/`, contratos, configuración TypeScript, dependencias ni datos. La corrección queda sujeta a autorización explícita e independiente del propietario.

## 1. Alcance

El typecheck global sigue fallando con **46 ocurrencias / 27 causas únicas**, todas bajo `packages/aee/src/`:

- **19 causas únicas de producción**, compiladas dos veces (workspace `@axyron/aee` y desde `apps/api`): **38 ocurrencias**.
- **8 causas únicas de tests** dentro de `packages/aee/src/workers/`: **8 ocurrencias**.
- `apps/api` ya no aporta errores propios; sus **19 errores** son importados de `packages/aee/src/`.
- `@axyron/aee-contracts` y `@axyron/db` compilan con **exit 0**.

## 2. Resumen cuantitativo

| Grupo | Ocurrencias | Únicas | TS | Archivos |
|---|---:|---:|---|---|
| Servicio de ciclo | 14 | 7 | TS18047 | `src/cycle/service.ts` |
| Descriptores de arrays | 4 | 2 | TS2551 / TS2339 | `src/workers/dispatcher.ts` |
| Descriptores + tupla exacta | 14 | 7 | TS2551 / TS2339 / TS2352 | `src/workers/runtime.ts` |
| Descriptores + tupla exacta | 6 | 3 | TS2551 / TS2339 / TS2352 | `src/workers/scheduler.ts` |
| Fixtures y mutaciones de tests | 8 | 8 | TS2339 / TS7006 / TS2322 / TS2540 | `src/workers/*.test.ts` |
| **Total** | **46** | **27** | | |

## 3. Bloqueos de producción

### 3.1 `definition` posiblemente nulo

`packages/aee/src/cycle/service.ts:310-313` (7 posiciones, 14 ocurrencias):

- `310:89`, `310:104`, `310:122`, `310:150`, `310:185`, `311:28`, `313:18`.
- TypeScript no conserva el estrechamiento de `preflight` en la constante derivada:

```ts
const definition = preflight.kind === "advance" ? preflight.definition : null;
```

- El flujo real retorna en `preflight.kind === "recover"` antes de este punto, pero el compilador no lo demuestra sobre `definition`.
- Corrección mínima: guard `if (!definition) throw new CycleError("invalid_transition");` inmediatamente después de la derivación. No cambia el comportamiento alcanzable.
- Riesgo: bajo.

### 3.2 Descriptores de arrays mal tipados

`packages/aee/src/workers/dispatcher.ts:51:42,62:40` (2 únicas / 4 ocurrencias) y el mismo patrón en `runtime.ts` y `scheduler.ts`.

- `Object.getOwnPropertyDescriptors(array)` se tipa como si `length` fuera un número y los índices pudieran ser funciones del iterador, por lo que `.value` y `.enumerable` no existen en el tipo inferido.
- Los accesos afectados incluyen `descriptors.length?.value`, `descriptor.enumerable` y `descriptor.value`.
- Corrección mínima: helper local que obtenga descriptores con `Reflect.ownKeys` + `Object.getOwnPropertyDescriptor` y devuelva `Record<string, PropertyDescriptor>`.
- El helper también debe evitar invocar getters. `Object.getOwnPropertyDescriptors` **sí invoca** el getter propio de un método sobrescrito; el test 80 exige `methodCalls === 0`. Por eso no basta con un cast de tipos.
- Riesgo: medio, porque toca validación de payloads y catálogos hostiles. Debe conservar todas las comprobaciones de prototipo, símbolos, índices, `length`, enumerabilidad y descriptores de datos.

### 3.3 Tupla exacta de prohibiciones

`packages/aee/src/workers/runtime.ts:167:17` y `packages/aee/src/workers/scheduler.ts:96:19`.

- `safeProhibited`/`prohibitedList` se infieren como `string[]`; el contrato exige la tupla readonly exacta:

```ts
readonly ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"]
```

- Corrección mínima: tras validar que la lista coincide exactamente con las cuatro prohibiciones, devolver la constante canónica readonly `REQUIRED_PROHIBITIONS` o construir la tupla validada sin `as unknown as`.
- No se debe relajar el contrato ni usar `string[]` en la interfaz pública.
- Riesgo: bajo.

## 4. Bloqueos de tests

| Archivo:línea | TS | Causa |
|---|---|---|
| `src/workers/dispatcher.test.ts:301:28` | TS2339 | `releasedAt` se asigna dentro de un callback; TypeScript lo estrecha a `null`/`never` en la aserción. |
| `src/workers/governance.test.ts:18:21` | TS7006 | Parámetro `input` sin anotación bajo `noImplicitAny`. |
| `src/workers/runtime.test.ts:215:42` | TS2322 | Spread de `prohibited` pierde la tupla exacta. |
| `src/workers/runtime.test.ts:227:45` | TS2322 | `capabilities: string[]` no asignable a la unión de capacidades. |
| `src/workers/runtime.test.ts:228:45` | TS2322 | Igual que la anterior. |
| `src/workers/runtime.test.ts:233:45` | TS2322 | `prohibited: string[]` no asignable a la tupla exacta. |
| `src/workers/runtime.test.ts:353:29` | TS2540 | Intento de mutar `requiredCapabilities`, declarado readonly. |
| `src/workers/scheduler.test.ts:54:79` | TS2322 | Spread de `prohibited` pierde la tupla exacta. |

Ninguno es un fallo de producción. Son fixtures de test que deben conservar la intención de la prueba (entradas inválidas, mutación de copias, snapshots) sin debilitar tipos globales.

## 5. Duplicación desde `apps/api`

`apps/api` importa `@axyron/aee` desde `src/index.ts`; por eso vuelve a compilar el código de producción:

- 19 errores importados.
- 0 errores propios desde F21.
- Al corregir los 19 únicos de producción, `apps/api` debería quedar en exit 0, siempre que no aparezcan errores nuevos.

## 6. Motivo de no corrección en F22

La instrucción protege `packages/aee/src/`:

- No se parchea producción ni tests dentro de ese directorio.
- No se usan `any`, `@ts-ignore`, `@ts-expect-error`, exclusiones ni debilitamiento de `strict`.
- No se cambian interfaces públicas, `tsconfig`, dependencias ni lockfile.
- No se eliminan ni desactivan pruebas.

La corrección requiere una autorización F22 explícita, independiente y limitada, registrada en `PHASE22_OWNER_CHANGE_APPROVAL.json`. Crear ese archivo **no concede** la autorización.

## 7. Efecto en readiness

El bloqueo mantiene:

- `software_repository_typecheck`: **0/4**.
- Software: **36/40**.
- Preparación global: **51.0%**.
- Software+datos: **78.46%**.

El porcentaje no cambia por documentación ni por análisis: solo cambiará cuando el typecheck global y el resto de evidencias estén verdes.

## 8. Verificación de estado

- `git diff --stat -- packages/aee/src` → vacío.
- `npm run typecheck -w @axyron/aee` → exit 2, 27 errores.
- `npm run typecheck -w @axyron/api` → exit 2, 19 errores importados, 0 propios.
- `npm run typecheck` → exit 2, 46 ocurrencias.
- `execution_allowed=false`; sin GPU, entrenamiento, corpus, tokenizer, publicación ni contacto con OnlineGPU.
