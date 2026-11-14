# Fase 25 — Cierre de validaciones PostgreSQL y cobertura real de integración

**Base autorizada:** `41982f48c6e8f2cc90722b19e96dafde83060086` · **Rama:** `master` · **Modo:** preparación, sin ejecución · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Fase exclusivamente de integración y validación de software. No se autoriza
> el inicio del entrenamiento real, que sigue bloqueado hasta el 1 de diciembre
> de 2026 y requiere autorización expresa independiente. No se utilizaron bases
> de datos de producción, servicios externos, GPU, créditos, datos reales ni
> publicación de artefactos.

## 1. Estado inicial y causa de las pruebas omitidas

Antes de esta fase, el monorepo tenía **26 pruebas PostgreSQL omitidas** por no
estar configurada `TEST_DATABASE_URL`:

| Archivo | Omitidas | Requisito |
|---|---:|---|
| `packages/db/src/ledger-contract.test.ts` | 1 | PostgreSQL aislado |
| `packages/db/src/postgres-ledger.integration.test.ts` | 9 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/outbox.test.ts` | 2 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/unit-of-work.test.ts` | 1 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/worker-delivery.test.ts` | 1 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/worker-events.test.ts` | 2 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/worker-memory.test.ts` | 2 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/worker-queue.test.ts` | 5 | PostgreSQL aislado |
| `packages/db/src/aee/postgres/worker-receipts.test.ts` | 1 | PostgreSQL aislado |
| **Subtotal DB** | **24** | |
| `apps/api/src/aee-postgres.test.ts` | 1 | `TEST_DATABASE_URL` |
| `apps/api/src/rate-limit-postgres.test.ts` | 1 | `TEST_DATABASE_URL` |
| **Subtotal API** | **2** | |
| **Total** | **26** | |

Todas las suites usan `TEST_DATABASE_URL` o `AXYRON_TEST_DATABASE_URL`, ejecutan
las migraciones del repositorio y no requieren extensiones adicionales. No
dependen de datos, credenciales ni servicios de producción.

Además se detectó una omisión PostgreSQL adicional en la suite estándar de
`@axyron/gpu-bridge` (`postgres-report.test.ts`), fuera de las 26 solicitadas,
que también se cerró.

## 2. Infraestructura PostgreSQL utilizada

Se utilizó la instancia local y aislada ya existente del propio repositorio:

- Contenedor `axyronatomic-platform-postgres-1`, imagen `postgres:16-alpine`.
- PostgreSQL **16.15**, escuchando solo en `127.0.0.1:54329`.
- Origen: `docker-compose.dev.yml`, marcado explícitamente como
  **local/dev only, nunca producción**.
- No se utilizó `axyron-atomic-postgres-1` (otra pila, puerto 5433), ni Neon,
  ni ninguna base remota o de producción.
- No se instaló, contrató ni aprovisionó infraestructura nueva.

## 3. Aislamiento y protección contra producción

Se añadió `scripts/run-postgres-integration-tests.mjs`, que:

1. Exige `POSTGRES_TEST_ADMIN_URL` por variable de entorno; nunca contiene
   credenciales en el repositorio.
2. Rechaza URLs cuyo host o base no sean locales, de test o de desarrollo,
   salvo `ALLOW_UNSAFE_DB_TEST_URL=true` explícito.
3. Crea una **base de datos temporal por archivo de prueba**.
4. Crea un **rol de login dedicado por base**, sin superusuario, propietario
   únicamente de esa base temporal. La contraseña se genera en memoria.
5. Ejecuta el archivo de prueba con `TEST_DATABASE_URL` apuntando solo a esa
   base y elimina `DATABASE_URL`, `DATABASE_PATH` y `DB_DRIVER` heredados.
6. Elimina la base con `DROP DATABASE ... WITH (FORCE)` y después el rol, en
   `finally`, incluso si hay fallos.
7. Verifica que no queden bases ni roles temporales.

Resultado de la comprobación final:

```
bases temporales restantes: 0
roles temporales restantes: 0
```

Aislamiento por archivo: era necesario porque varias suites usan identificadores
fijos de worker/tarea y asumen una base limpia. Un único `TEST_DATABASE_URL`
compartido entre archivos produce conflictos de estado, no fallos del motor.

## 4. Comandos y resultados

Instancia ya disponible; si hiciera falta levantarla:

```
docker compose -f docker-compose.dev.yml up -d postgres
```

Ejecución de las 26 pruebas de DB + API:

```
POSTGRES_TEST_ADMIN_URL='postgresql://<admin>:<clave>@127.0.0.1:54329/postgres' \
  node scripts/run-postgres-integration-tests.mjs
```

Resultado real:

```
TOTAL tests=155 pass=155 fail=0 skipped=0
```

Cobertura adicional PostgreSQL de `gpu-bridge`:

```
node scripts/run-postgres-integration-tests.mjs --only=gpu
TOTAL tests=54 pass=54 fail=0 skipped=0
```

Pruebas de integración de raíz ejecutadas manualmente contra bases temporales
(no forman parte de `npm test` de los workspaces):

| Archivo | Resultado |
|---|---|
| `tests/integration/postgres.integration.test.ts` | 5 pass, 0 fail, 0 skipped |
| `tests/integration/inference-pg.integration.test.ts` | 6 pass, 0 fail, 0 skipped |
| `packages/gpu-bridge/src/persistence/postgres-idempotency.integration.test.ts` | 2 pass, 0 fail, 0 skipped |

Otras validaciones:

| Verificación | Resultado |
|---|---|
| Typecheck global | **PASS**, exit 0, 0 errores |
| Build global | **PASS**, exit 0 |
| AEE | 135 pass, 0 fail |
| `aee-contracts` | 12 pass, 0 fail |
| `atomic-layers` | 10 pass, 0 fail |
| `gpu-orchestrator` | 10 pass, 0 fail |
| `payments` | 9 pass, 0 fail |
| `shared` | 1 pass, 0 fail |
| `web` | 1 pass, 0 fail |
| Migraciones PostgreSQL | 16 archivos, 16 aplicadas, segunda ejecución idempotente |
| Esquema PostgreSQL | 51 tablas en `public`; tablas clave AEE/ledger/GPU presentes |
| Extensiones | solo `plpgsql`; no se requieren extensiones externas |
| Edge import guard | **OK** |
| `npm audit` | **0 vulnerabilidades** |

## 5. Conteo exacto de pruebas

| Suite | Antes | Después |
|---|---:|---:|
| DB (13 archivos) | 84 tests, 60 pass, 24 skipped | **89 tests, 89 pass, 0 skipped** |
| API (14 archivos) | 66 tests, 64 pass, 2 skipped | **66 tests, 66 pass, 0 skipped** |
| **DB + API** | **150 tests, 124 pass, 26 skipped** | **155 tests, 155 pass, 0 skipped** |
| GPU Bridge estándar | 54 tests, 53 pass, 1 skipped | **54 tests, 54 pass, 0 skipped** |

Las **26 pruebas omitidas de la fase quedaron superadas y ya no se omiten**.
No se convirtió ningún skip en un resultado satisfactorio: se ejecutaron con
PostgreSQL real aislado. El total de DB subió de 84 a 89 porque las suites
condicionales de integración definen pruebas adicionales solo al habilitarse
PostgreSQL.

## 6. Riesgos detectados y correcciones aplicadas

La ejecución real de las pruebas destapó defectos que el skip ocultaba:

1. **Falso conflicto de idempotencia por orden de claves JSONB.** `enqueue` y
   `enqueuePostgresAeeWorkerTaskInTransaction` comparaban
   `JSON.stringify` del objeto original contra el reconstruido desde `jsonb`;
   PostgreSQL reordena las claves y la comparación fallaba con
   `worker_task_idempotency_conflict`. Se añadió una codificación canónica
   (claves ordenadas recursivamente, fechas ISO) solo para la comparación.
2. **Reaper de recibos contra la restricción CHECK.** `reapExpired` limpiaba
   `lease_owner` y `lease_expires_at_ms` dejando `status='processing'`, lo que
   viola `aee_worker_event_receipts_check`. Ahora solo expira el lease
   (`lease_expires_at_ms = ahora`), conserva la fila y permite la reclamación.
3. **Registro de workers en estado inválido.** Varias suites registraban
   directamente `"enabled"`, pero el contrato exige empezar en `"registered"`.
   Se corrigieron para registrar y luego transicionar.
4. **Prueba API obsoleta frente a contratos gobernados.** `aee-postgres.test.ts`
   llamaba la antigua ruta no gobernada y esperaba mutaciones sin autorización
   central. Se reescribió para el flujo real: persistencia PG, summary,
   autorización de lectura y consumo, y rechazo de mutaciones sin autorización.
   La acción sensible de `set_mode` sigue devolviendo `approval_required`; no se
   debilitó ningún control.
5. **Suposiciones incorrectas de pruebas de cola.** El test de deadline asumía
   un lease válido después del deadline, imposible porque el lease se capa al
   deadline; ahora verifica rechazo por lease obsoleto y dead-letter mediante
   reaper. El conteo del reaper se ajustó a estado compartido del archivo.
6. **Recibos: precedencia de error.** Un payload alterado para un recibo
   existente se rechaza correctamente como `event_mismatch` o
   `payload_conflict`; la prueba acepta ambas rutas de rechazo sin relajar la
   comprobación de seguridad.

## 7. Archivos modificados

- `scripts/run-postgres-integration-tests.mjs` — ejecutor aislado y reproducible.
- `packages/db/src/aee/postgres/worker-queue.ts` — comparación canónica.
- `packages/db/src/aee/postgres/worker-receipts.ts` — reaper compatible con CHECK.
- `packages/db/src/aee/postgres/worker-delivery.test.ts` — ciclo de vida.
- `packages/db/src/aee/postgres/worker-events.test.ts` — ciclo de vida.
- `packages/db/src/aee/postgres/worker-memory.test.ts` — ciclo de vida.
- `packages/db/src/aee/postgres/worker-queue.test.ts` — lifecycle y expectativas.
- `packages/db/src/aee/postgres/worker-receipts.test.ts` — lifecycle y error.
- `apps/api/src/aee-postgres.test.ts` — flujo gobernado real.
- `docs/model-native/phase25/PHASE25_POSTGRESQL_INTEGRATION_REPORT.md` — este informe.

Sin cambios en `packages/aee/src/`, configuración canónica, contratos, corpus,
tokenizer, gates, autorizaciones ni pesos. Sin `any` nuevos, sin
`@ts-ignore` y sin desactivar pruebas.

## 8. Limitaciones pendientes

- `npm test -w @axyron/db` con un único `TEST_DATABASE_URL` compartido no es
  válido: las suites asumen base limpia por archivo. El mecanismo soportado es
  `scripts/run-postgres-integration-tests.mjs`.
- Las pruebas E2E HTTP de raíz (`tests/integration/*.e2e.test.ts`) no se
  ejecutaron; requieren servidor HTTP y quedan fuera del alcance de esta fase.
- El ejecutor requiere un usuario administrador con `CREATEROLE`/`CREATEDB`
  sobre la instancia aislada. No debe apuntarse a producción.
- No se validó carga, estrés, latencia ni concurrencia a escala; solo las
  carreras cubiertas por las suites.
- No se integró aún el ejecutor en CI. Para CI se necesitaría un servicio
  PostgreSQL desechable y la variable `POSTGRES_TEST_ADMIN_URL`.
- La suite PostgreSQL no sustituye la validación contra Neon ni producción; esa
  validación sigue pendiente y prohibida en esta fase.

## 9. Seguridad y no ejecución

- **Producción:** no utilizada. Solo contenedor local/dev en `127.0.0.1:54329`.
- **Credenciales:** solo por entorno; no se añadieron al repositorio.
- **Datos reales:** no utilizados. Todas las filas son fixtures sintéticos.
- **Migraciones:** solo sobre bases temporales locales; eliminadas al terminar.
- **`execution_allowed=false`:** activo.
- **Entrenamiento real:** **0%**. No se inicializó el modelo, no se generaron
  corpus, tokenizer, pesos ni checkpoints, no se alquiló GPU, no se gastaron
  créditos y no se contactó OnlineGPU.
- **Publicación:** no se publicó nada en Hugging Face ni en otro destino.
- **Configuración canónica:** sin cambios; gates de no entrenamiento, no GPU de
  pago, no despliegue y no publicación intactos.

## 10. Preparación actualizada

El cierre de las pruebas PostgreSQL mejora la evidencia y reduce riesgo, pero no
añade puntos nuevos en el scorecard de F23, donde Software ya estaba en 4/4. No
se otorgan puntos por documentación ni por repetir validaciones.

| Dimensión | Peso | Puntos | Estado |
|---|---:|---:|---|
| Software | 40 | **40** | typecheck, build, tests y PG verdes |
| Datos | 25 | 15 | sin cambios |
| Operatividad | 25 | 0 | sin despliegue ni proveedores reales |
| Autorización | 10 | 0 | sin autorización de entrenamiento |
| **Total** | **100** | **55** | **55.0%** |

Software+datos: **84.62%** (55/65). El porcentaje restante sigue bloqueado por
datos, operatividad y autorización, no por el software validado en esta fase.

## 11. Git

- Commit de partida: `41982f48c6e8f2cc90722b19e96dafde83060086`.
- Trabajo directo sobre `master`; sin ramas nuevas.
- Un commit descriptivo de Fase 25 con código, pruebas, ejecutor e informe.
- `main` sincronizada por fast-forward seguro; push normal a `origin/master` y
  `origin/main`; sin force push.
- `master`, `main`, `origin/master` y `origin/main` deben coincidir en el mismo
  SHA final; árbol de trabajo limpio.
