# Revisión de persistencia y preparación de pruebas — AEE

**Fecha:** 2026-11-11  
**Base inspeccionada:** `main`  
**Rama de trabajo:** `research/karpathy-repos-integration`  
**Alcance:** lectura estática de esquema, migraciones, runtime, API AEE y CI. No se ejecutaron migraciones ni pruebas.

## 1. Dictamen

El AEE ya dispone de tablas SQLite y PostgreSQL para core, runs, policy decisions, events, memory, evaluations, research items, optimization/training proposals, evolution versions, promotion requests y recovery records. Por tanto, los contratos nuevos deben mapearse primero a estas entidades y no crear tablas duplicadas por defecto.

Sin embargo, **el AEE operativo inspeccionado está acoplado a Drizzle/SQLite síncrono**: sus servicios reciben `AppDb`, la ruta API llama a `getDb()`, y `packages/db/src/runtime.ts` declara PostgreSQL autoritativo con `db = null`. No se encontró un adapter PostgreSQL equivalente para las operaciones AEE. El hecho de que existan migraciones PostgreSQL no significa que el AEE pueda ejecutarse sobre ese runtime.

No se debe comenzar a implementar Knowledge/Research/Sandbox/Evaluation sobre el supuesto de que PostgreSQL ya está listo.

## 2. Mapa de persistencia existente

| Necesidad contractual | Entidad actual | Dictamen |
|---|---|---|
| Memoria y revisiones | `aee_memory_items` | Base reutilizable: namespace, kind, key, version, parent, hash, payload, tags, source. |
| Fuentes y hallazgos de investigación | `aee_research_items` | Contenedor genérico; no normaliza fuente, claim, relaciones, licencia, revisión o contradicciones. |
| Evaluación | `aee_evaluations` | Contenedor genérico; no fija suite versionada, split, seed, digest de entorno ni firma de evidencia. |
| Experimentos | `training_experiments`, `training_jobs`, `aee_engine_runs` | Reutilizar con límites claros; no confundir job de entrenamiento con experimento de investigación general. |
| Gobernanza | `aee_policy_decisions`, `aee_events`, `audit_log` | Reutilizables como registro, pero los grants autenticados, scope, expiración, nonce y revocación no están demostrados como contrato completo AEE. |
| Evolución | `aee_evolution_versions`, `aee_promotion_requests` | Base para lineage/propuestas; no prueba promoción/rollback real. |
| Recuperación | `aee_recovery_records` | Registro de diagnóstico/plan; no ejecución real validada. |
| Sandbox | Ninguna entidad/servicio identificado | Brecha real; no existe aislamiento efectivo demostrado. |

## 3. Hallazgos que condicionan la implementación

### P0 — Resolver persistencia antes de nuevas features

1. `packages/db/src/runtime.ts` crea PostgreSQL pool y aplica migraciones, pero devuelve `db: null as any`; el comentario indica que PostgreSQL es autoritativo.
2. `packages/aee/src/core/atomic-core.ts` y `memory/memory.ts` usan Drizzle síncrono y transacciones SQLite.
3. `apps/api/src/routes/aee.ts` obtiene `getDb()` y llama directamente a esos servicios síncronos.
4. `packages/db/src/schema.ts` define las entidades Drizzle con `sqliteTable`; el SQL PostgreSQL existe por separado.
5. Resultado: la persistencia PostgreSQL general no demuestra compatibilidad del AEE. Debe elegirse una de estas rutas mediante ADR:
   - A. AEE SQLite explícitamente local/dev, sin declarar que soporta PostgreSQL.
   - B. Implementar puertos/repositorios asíncronos AEE y adapters SQLite/PostgreSQL, con pruebas de paridad y concurrencia.
   - C. Otra decisión documentada que mantenga una única fuente de verdad y no haga fallback silencioso.

**Recomendación:** B como arquitectura portable a largo plazo; A solo como límite temporal explícito para desarrollo. No construir nuevas tablas antes de esta decisión.

### P0 — CI no se activa en push a la rama de investigación

`.github/workflows/ci.yml` enumera `main`, `master`, `phase/*`, `fix/*`, `audit-fixes/*`, `feat/*`, `chatgpt/*` y `opencode/*`, pero no `research/*`. El trigger de pull_request sí existe, pero no se ha abierto PR. Por tanto, un push directo a `research/karpathy-repos-integration` no coincide con las ramas push enumeradas.

**Recomendación:** añadir `research/*` al trigger de push mediante un cambio pequeño separado, o usar una rama CI específica. No modificar workflow en esta entrega.

### P1 — Contratos de datos incompletos

- Memory actual guarda payload JSON y hash, pero no valida canonicalización estable, estado epistémico, licencia, expiración, source revision ni relaciones/claims.
- `putMemory` calcula la siguiente versión leyendo el máximo y luego insertando; no hay índice único que garantice una sola versión por namespace/kind/key/version. La concurrencia puede producir versiones duplicadas.
- Research y Evaluation son tablas flexibles con campos JSON, no contratos normalizados ni validados por dominio.
- `aee_evaluations.score` es integer, aunque el diseño de benchmark requiere métricas y scoring versionado; definir unidad/rango antes de usarlo.
- Los eventos/auditoría son útiles, pero `immutable` es un campo de datos; no prueba inmutabilidad en la base de datos.
- La columna `source` y `uri` no garantizan por sí solas que una fuente sea auténtica, licenciada o segura.

**Recomendación:** ampliar servicios y validación primero; migraciones aditivas solo tras ADR y pruebas de compatibilidad SQLite/PostgreSQL.

### P1 — API AEE es administrativa, no un agente operativo

La ruta AEE aplica `requireAuth` y `requireAdmin`, y fuerza `dryRun: true` en coordinación. Es un límite positivo para administración local, pero no proporciona grants por tarea, perfiles de sandbox, scopes de activos, presupuestos, red allowlist ni ejecución aislada. Los endpoints actuales crean registros; no demuestran investigación externa o evaluación de benchmarks reales.

### P1 — La migración PostgreSQL tiene controles que requieren revisión

- `migratePostgresPool` usa advisory lock y transacciones por migración, buena base para concurrencia.
- `assertIsolatedTestUrl` existe, pero no se invoca dentro de `migratePostgresPool`; el parámetro `opts.allowUnsafeUrl` no se utiliza en el cuerpo inspeccionado.
- `createIsolatedPgPool` sí llama a la validación, pero no es la ruta de migración runtime.
- No afirmar que el guard de URL protege todas las migraciones hasta verificar los callers y añadir tests negativos.

Esto debe revisarse antes de permitir migraciones automáticas sobre servicios compartidos o producción.

### P2 — Pruebas y reproducibilidad

El workflow CI ejecuta typecheck, tests, build, tests de integración PostgreSQL y pipeline nativo. No obstante:
- La rama `research/*` no recibe push CI actualmente.
- La prueba AEE inspeccionada usa SQLite temporal.
- No se encontró en esta revisión una suite de paridad AEE SQLite/PostgreSQL.
- No se encontró una suite de sandbox porque no se identificó un sandbox implementado.
- Los documentos contractuales aún no tienen pruebas de aceptación ejecutables.

## 4. ADR que debe preceder a la implementación

Crear ADR-00X: **AEE Persistence and Execution Boundary** con estas decisiones explícitas:

1. Fuente de verdad por entorno y comportamiento ante DB no disponible.
2. API de repositorio AEE asíncrona y contratos independientes del driver, si se adopta PostgreSQL.
3. Estrategia de migraciones aditivas, versionado y rollback compatible.
4. Concurrencia de revisiones de memoria (unique constraint/transacción/retry).
5. Propiedad y retención de evidencias; separar hash de firma/autenticidad.
6. Grants separados para lectura, sandbox, entrenamiento, promoción, publicación y despliegue.
7. Estado real del sandbox y perfiles admitidos.
8. CI obligatorio para `research/*` y PR.

## 5. Secuencia segura propuesta

1. Confirmar si el runtime de plataforma que se desea soportar es SQLite local, PostgreSQL remoto o ambos.
2. Escribir ADR de persistencia y ejecución AEE.
3. Añadir tests de contrato para Memory/Research/Evaluation y concurrencia sobre SQLite.
4. Implementar adapter PostgreSQL AEE solo si es objetivo aprobado; probar paridad y rollback en DB efímera.
5. Incorporar CI para ramas research.
6. Diseñar Sandbox como servicio separado y probar límites/aislamiento antes de conectar agentes.
7. Solo entonces extender esquemas para claims, fuentes, grants y evidence envelopes.

## 6. Estado y límites

- Solo inspección estática de archivos en GitHub.
- No se ejecutó `npm test`, typecheck, build, CI ni migraciones.
- No se conectó a ninguna base de datos.
- No se modificaron datos, código funcional, dependencias, workflows, servicios, VPS, GPU ni pesos.
- Este informe no certifica PostgreSQL ni aislamiento de ejecución.

**Veredicto:** reutilizar las tablas AEE existentes, pero resolver primero el límite de persistencia SQLite/PostgreSQL, la concurrencia de memoria y el CI de ramas research. El sandbox es una capacidad nueva real y debe diseñarse/validarse como frontera de seguridad independiente.


## 7. Actual implementation update (2026-11-11)

The earlier sections record the static audit findings at the time of review. Since then, the research branch has added:

- A dependency-neutral `@axyron/aee-contracts` workspace package.
- A SQLite AEE unit-of-work adapter in `@axyron/db`, using a dedicated file-backed connection and `BEGIN IMMEDIATE`.
- An append-only audit port participating in the same transaction as AEE repository writes.
- Stable keyset pagination by `(createdAt,id)`.
- Adapter-specific tests for transaction rollback, audit atomicity, pagination, memory version concurrency, research records, and integer evaluation scores.

The adapter does not yet change existing AEE services or API routes. PostgreSQL parity is not implemented or verified.

**Memory safety gate:** the current SQLite schema has no unique index on `(namespace, kind, key, version)`. To avoid claiming a guarantee the database does not enforce, the adapter's `createNextVersion` operation refuses writes until that full unique index exists. A duplicate-data preflight and separate maintainer approval are required before authoring or applying the migration.

**Verification boundary:** adapter and package tests are present in GitHub, but no npm install, typecheck, test command, database query, or migration was run during this implementation. Treat the adapter as code-authored, not yet runtime-verified. The original audit conclusions about PostgreSQL AEE parity, sandbox isolation, CI research branch triggers, and production readiness remain valid.
