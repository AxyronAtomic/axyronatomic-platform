# Fase 22 — Informe de preparación y bloqueos

**Base:** `6cd985fb8ae685f2789eb95172a8e091f4e4eebf` · **Modo:** `PREPARATION_ONLY_NO_EXECUTION` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

## 1. Resultado ejecutivo

F22 completó el análisis de los bloqueos protegidos de `@axyron/aee` y de las tres alertas Dependabot abiertas. **No se modificó código de producción ni tests**, no se actualizaron dependencias y no se habilitó ninguna operación.

Estado actual:

- Typecheck global: **exit 2**, **46 ocurrencias / 27 causas únicas**, todas en `packages/aee/src/`.
- `@axyron/aee`: **133 tests, 121 pass, 12 fail**.
- `@axyron/api`: **66 tests, 64 pass, 2 skipped, 0 fail**.
- `@axyron/db`: **84 tests, 60 pass, 0 fail, 24 skipped**.
- F13–F21: **82 passed**.
- Dependabot: **3 alertas moderadas abiertas** (dos de `@hono/node-server`, una de `esbuild`).
- Readiness: **51.0%** global; software **36/40**; datos **15/25**; operatividad **0/25**; autorización **0/10**.
- `software_repository_typecheck`: **0/4**.
- Autorización F22: **NOT_GRANTED**.
- Entrenamiento real: **0%**.

## 2. Bloqueos TypeScript

Los 46 errores se documentan en `PHASE22_PROTECTED_AEE_BLOCKERS.md`:

- 19 causas únicas de producción, duplicadas por la compilación desde `apps/api`.
- 8 causas únicas de tests.
- 0 errores propios de `apps/api`.
- `@axyron/aee-contracts` y `@axyron/db` en exit 0.

El plan de corrección está en `PHASE22_MINIMAL_PATCH_PLAN.md`. No se aplicó porque `packages/aee/src/` requiere autorización explícita.

## 3. Fallos de pruebas AEE

Los 12 fallos se analizan en `PHASE22_TEST_FAILURE_ANALYSIS.md`:

| Grupo | Tests | Causa |
|---|---|---|
| Owner del lease no coincide con el owner del dispatch | 68, 69, 70, 73, 74, 75, 76, 77, 80 | Fixture de test |
| Falta `assertWorker` explícito | 67 | Contrato del test / producción |
| Getter de array invocado durante validación | 80 | Defecto real de producción |
| `Date` compartido mutado entre tests | 128, 129 | Aislamiento de fixture |

No son errores de compilación ni de dependencias ausentes. Dos tests exponen defectos reales de producción: la invocación de getters en arrays y la falta de una comprobación explícita de identidad.

## 4. Dependabot

Estado consultado en GitHub para la rama por defecto: **3 alertas abiertas, severidad moderada**. No se actualizó ningún paquete ni el lockfile.

### 4.1 `@hono/node-server` — alertas 30 y 31

| Campo | Valor |
|---|---|
| Paquete | `@hono/node-server` |
| Versión resuelta | `2.1.3` |
| Rango vulnerable | `>= 2.0.0, < 2.1.6` |
| Primera versión corregida | `2.1.6` |
| Severidad | Media (CVSS 5.3) |
| Manifiesto Dependabot | `package-lock.json` |
| Relación declarada | Transitiva |
| Uso en el repo | Declarado en `apps/api` como `^2.1.3`; resuelto a `2.1.3` |

**Alertas:**

- **30:** un backslash en la ruta se interpreta como separador; un proxy inverso que aplique reglas por ruta puede permitir alcanzar rutas bloqueadas.
- **31:** un `ECONNRESET` durante un upgrade WebSocket asíncrono puede terminar el proceso por falta de listener; también puede crecer el heap si se suprime la excepción.

**Compatibilidad de `2.1.6`:** misma línea 2.x, `engines.node >=20`, compatible con el rango `^2.1.3`. La actualización sería de parche dentro del major actual.

**Impacto:** las dos alertas son de disponibilidad/control de acceso y dependen de que la aplicación se despliegue detrás de un proxy con reglas por ruta o con WebSocket habilitado. No se confirmó exposición real en este entorno.

### 4.2 `esbuild` — alerta 12

| Campo | Valor |
|---|---|
| Paquete | `esbuild` |
| Versión afectada reportada | `0.18.20` |
| Rango vulnerable | `<= 0.24.2` |
| Primera versión corregida | `0.25.0` |
| Severidad | Media (CVSS 5.3, requiere interacción) |
| Manifiesto Dependabot | `package-lock.json` |
| Relación | Transitiva, desarrollo |

**Ruta:** `packages/db` → `drizzle-kit@0.24.2` → `@esbuild-kit/esm-loader@2.6.5` → `@esbuild-kit/core-utils@3.3.2` → `esbuild@0.18.20`.

**Versiones adicionales en el lockfile:**

- `drizzle-kit` también resuelve `esbuild@0.19.12`, igualmente por debajo de `0.25.0`.
- `tsx` resuelve `esbuild@0.28.2` (no vulnerable).
- `vite` resuelve `esbuild@0.25.12` (no vulnerable).

**Alcance:** el servidor de desarrollo de `esbuild` permite que un sitio web malicioso lea respuestas si el desarrollador lo visita. Es una exposición de desarrollo, no de producción.

**Compatibilidad:** `0.25.0` es la primera versión corregida. Actualizar solo `drizzle-kit` no elimina la ruta vulnerable: la última versión `0.31.11` sigue dependiendo de `@esbuild-kit/esm-loader`, que fija `@esbuild-kit/core-utils` y `esbuild ~0.18.20`. Se requeriría una actualización coordinada, un override validado o reemplazar la cadena de herramientas. No se aplicó nada.

**Impacto:** desarrollo local; no afecta al artefacto de producción si no se usa el servidor de desarrollo de `esbuild`.

### 4.3 Decisión F22

- No se actualizan dependencias ni lockfile.
- No se aplican overrides.
- La remediación requiere una fase de dependencias separada con validación de compatibilidad y su propia autorización.
- Las alertas no bloquean por sí solas el entrenamiento, pero sí forman parte del estado de seguridad del repositorio.

## 5. Preparación

**51.0%** de preparación para lanzamiento autorizado, sin doble conteo.

| Dimensión | Peso | Puntos | Estado |
|---|---:|---:|---|
| Software | 40 | 36 | 7 controles distintos; typecheck 0/4 |
| Datos | 25 | 15 | fuentes 8 + GSM8K 7; corpus/tokenizer 0/10 |
| Operatividad | 25 | 0 | presupuesto, precio, hardware, preflight y storage pendientes |
| Autorización | 10 | 0 | autorizaciones independientes y aprobación final pendientes |
| **Total** | **100** | **51** | **51.0%** |

Software+datos: **78.46%** (51/65). El análisis y la documentación no otorgan puntos. El porcentaje solo cambiará cuando el typecheck, las pruebas y las evidencias operativas estén verdes.

## 6. Bloqueos vigentes

### Código y pruebas

- 46 errores TypeScript en `packages/aee/src/`.
- 12 fallos de pruebas en `packages/aee/src/workers/`.
- Corrección bloqueada hasta autorización F22.

### Dependencias

- 3 alertas moderadas abiertas.
- Sin actualización ni lockfile modificado.
- La ruta de `esbuild` requiere algo más que un bump simple de `drizzle-kit`.

### Operación

- Sin autorizaciones independientes del propietario para GPU, corpus, tokenizer, entrenamiento, evaluación final y publicación.
- Sin presupuesto máximo aprobado ni precio real de OnlineGPU.
- Sin hardware real, preflight medido ni almacenamiento persistente verificado.
- `/mnt/vol` no está montado en este entorno.
- Sin aprobación final de lanzamiento; mínimo **2026-12-01**.
- Sin contacto con OnlineGPU ni consumo de créditos.

## 7. Estado de autorización

`PHASE22_OWNER_CHANGE_APPROVAL.json` solicita permiso limitado para:

- corregir el guard de transición;
- introducir el helper de descriptores sin invocar getters;
- devolver la tupla canónica de prohibiciones;
- añadir la comprobación explícita de identidad en el dispatcher;
- ajustar los fixtures y anotaciones de test.

**La autorización no está concedida.** Crear el JSON no aprueba los cambios. La aprobación debe ser explícita, independiente, no heredable y revocable, y debe registrar el alcance exacto y el commit base.

## 8. Siguiente paso recomendado

1. Propietario decide sobre `PHASE22_OWNER_CHANGE_APPROVAL.json`.
2. Si se aprueba, aplicar el plan mínimo y validar typecheck/tests.
3. Si no se aprueba, mantener el estado actual y documentar el bloqueo.
4. Abrir una fase separada para Dependabot con análisis de compatibilidad y actualización controlada.
5. Continuar con las evidencias operativas solo después de cerrar código, pruebas y dependencias.

## 9. Verificación

```text
npm run typecheck -w @axyron/aee   -> exit 2, 27 errores
npm run typecheck -w @axyron/api   -> exit 2, 19 errores importados, 0 propios
npm run typecheck                  -> exit 2, 46 ocurrencias
npm run test -w @axyron/aee        -> 133 tests, 121 pass, 12 fail
npm run test -w @axyron/api        -> 66 tests, 64 pass, 2 skipped, 0 fail
npm run test -w @axyron/db         -> 84 tests, 60 pass, 0 fail, 24 skipped
F13-F21                            -> 82 passed
```

`execution_allowed=false` y entrenamiento real **0%**. No se entrenó, no se inicializó el modelo, no se construyó corpus/tokenizer, no se descargaron datos, no se contactó OnlineGPU y no se publicaron artefactos.
