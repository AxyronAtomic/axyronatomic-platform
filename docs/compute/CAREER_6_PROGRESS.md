# Carrera 6 — Compute Credits

Fecha de corte: **2026-12-08**
Estado: **implementada, verificada y desplegada; activación comercial pendiente.** La flag permanece apagada en producción.

> Este documento describe lo implementado y desplegado en `main` desde el commit `e578e5ef`. La activación comercial y el gasto de créditos siguen fuera de este corte.

## Objetivo

Introducir un libro de **Compute Credits** interno, no transferible y no convertible en dinero, para recompensar nodos por trabajos completados y verificados, sin tocar el ledger comercial (`credit_ledger`) ni el flujo NanoGPT. Recompensar es un acto administrativo explícito; no existe recompensa automática.

## Implementado

### Migración dual `0064_compute_credits`

- PostgreSQL: `packages/db/migrations/sql/0064_compute_credits.sql`.
- Espejo SQLite: `packages/db/src/migrator.ts` (migración `0064_compute_credits`).
- Tablas:
  - `compute_credit_accounts`: saldo por usuario (`balance bigint/integer >= 0`), `user_id` clave primaria referenciando `users`.
  - `compute_credit_rewards`: recompensa por job. `job_id` **único** (`UNIQUE`, FK a `compute_jobs`), `user_id`, `node_id`, `amount` con `CHECK (amount > 0 AND amount <= 1000000)`, `status` con `CHECK IN ('pending','credited','rejected','reversed')`, `reason` obligatorio (`length BETWEEN 1 AND 500`), `idempotency_key` único, columnas de actor (`created_by_user_id`, `reviewed_by_user_id`) y marcas de tiempo por estado (`credited_at_ms`, `rejected_at_ms`, `reversed_at_ms`). Un `CHECK` por estado exige que `credited`/`rejected`/`reversed` tengan su marca de tiempo y `reviewed_by_user_id`.
  - `compute_credit_ledger`: asientos append-only separados del comercial. `entry_type IN ('reward','reversal','spend','adjustment')`, `amount` distinto de cero con signo por tipo, `balance_after >= 0`, `idempotency_key` único, `reward_id`, `job_id`, `node_id`, motivo y metadatos.
- Índices: por usuario/estado/fecha, por estado/fecha, por nodo/estado/fecha en recompensas; por usuario/fecha, recompensa/fecha, job/fecha y tipo/fecha en el ledger.

### Lógica (`apps/api/src/lib/compute-credits.ts`)

- Límite máximo de recompensa: `COMPUTE_CREDIT_MAX_REWARD = 1_000_000` unidades internas.
- `createComputeCreditReward`: crea una recompensa `pending` **solo** si el job existe y está `succeeded`. El destinatario es siempre `owner_user_id` del nodo asignado (`assigned_node_id`), resuelto en servidor; el caller no elige el receptor. Si el job no está asignado o no tiene propietario, falla (`job_not_assigned`).
- `creditComputeCreditReward`: acredita saldo y escribe el asiento `reward` con clave `reward:<id>:credit`; marca la recompensa como `credited`. Si ya estaba `credited`, es idempotente.
- `rejectComputeCreditReward`: marca `rejected` con motivo obligatorio.
- `reverseComputeCreditReward`: revierte solo una recompensa `credited`; escribe el asiento `reversal` con clave `reward:<id>:reversal`. La actualización de saldo usa `WHERE balance >= amount`, por lo que **la reversión no permite saldo negativo** (devuelve `insufficient_balance`).
- `getComputeCreditAccount` / `getComputeCreditsSummary`: lectura de cuenta propia y agregados para el resumen admin.

### Idempotencia

- Una recompensa por job (`job_id` único).
- `idempotency_key` opcional único en la recompensa; en reintento con la misma clave y mismo payload (job, importe, motivo) devuelve la recompensa existente sin duplicar. Payload distinto → conflicto.
- Asientos de ledger con claves deterministas `reward:<id>:credit` y `reward:<id>:reversal`; los reintentos no duplican saldo.
- Todas las escrituras críticas corren en transacción (`FOR UPDATE` en PostgreSQL, transacción `.immediate()` en SQLite).

### Endpoints administrativos (`apps/api/src/routes/compute-credits-admin.ts`)

Montados en `/api/admin/compute/rewards` (`apps/api/src/app.ts`), con `requireAuth`, `requireAdmin` y `auditAdminAccess`:

- `POST /api/admin/compute/rewards` — crea recompensa `pending` para un job `succeeded`.
- `GET /api/admin/compute/rewards` — lista con filtros `status`, `userId`, `jobId`, `limit`.
- `GET /api/admin/compute/rewards/:id` — detalle.
- `POST /api/admin/compute/rewards/:id/credit` — acredita.
- `POST /api/admin/compute/rewards/:id/reject` — rechaza (motivo obligatorio).
- `POST /api/admin/compute/rewards/:id/reverse` — revierte (motivo obligatorio).

Todos responden `503 compute_credits_disabled` si la flag está apagada.

### Endpoint de usuario (`apps/api/src/routes/compute-credits-user.ts`)

- `GET /api/compute/credits` (autenticado): devuelve saldo, `updatedAtMs`, ledger (hasta 50) y recompensas (hasta 50) **solo de la cuenta del propio usuario autenticado**. `503 compute_credits_disabled` si la flag está apagada.

### Flag

- `AXYRON_COMPUTE_CREDITS_ENABLED=false` (por defecto). `computeCreditsEnabled()` = `computeEnabled() && truthy(AXYRON_COMPUTE_CREDITS_ENABLED)`, en `apps/api/src/lib/compute-flags.ts`. También en `.env.example`.

### Resumen administrativo

- `GET /api/admin/compute/summary` incluye `credits` con `enabled`, `maxRewardAmount` (= 1.000.000), y los agregados de cuentas (`count`, `totalBalance`), recompensas y ledger por estado/tipo (`apps/api/src/routes/compute-admin.ts`).

## Límites explícitos

- No hay recompensa automática por uptime ni por job sin revisión administrativa.
- No hay gasto de créditos ni conversión a dinero.
- No se modifica el ledger comercial (`credit_ledger`) ni el flujo NanoGPT.
- No hay frontend de usuario Compute para créditos; solo el endpoint de lectura. La UI de contribuidor corresponde a la Carrera 7.
- No hay detección de colusión/antifraude más allá de la revisión administrativa y la idempotencia.

## Evidencia ejecutada

- Typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web`: **3/3 OK**.
- Prueba `apps/api/src/compute-node-runtime.test.ts` (caso "compute credits reward only succeeded jobs, settle once and reverse safely"): **7/7 pass**.
- Suite completa de `@axyron/api`: **216 tests, 214 pass, 0 fail, 2 skipped**. Los dos omitidos son los tests PostgreSQL environment-gated ya conocidos.
- Migración `0064` validada en PostgreSQL real dentro de una transacción con `ROLLBACK`:
  - 3 tablas creadas: `compute_credit_accounts`, `compute_credit_rewards`, `compute_credit_ledger`.
  - 13 índices confirmados, incluidos PK/UNIQUE y los 7 índices explícitos.
  - CHECK, FKs y UNIQUE `job_id`/`idempotency_key` confirmados.
  - `to_regclass` volvió a `null` para las tres tablas tras el rollback.
  - Script temporal y proxy TCP eliminados; `railway tcp-proxy list --service Postgres` devuelve lista vacía.
- Revisión de seguridad aplicada:
  - H-1: la vista de usuario ya no expone IDs de administrador, job ni nodo.
  - H-2: las mutaciones exigen `admin:write`, no solo `admin:read`.
  - A1: `idempotencyKey` vacío se normaliza a `null`.
  - M1: el fallback de carrera PostgreSQL comprueba `job_id` e `idempotency_key`.
  - M2: `payload_too_large` responde 413.
  - M3: el detalle distingue `not_found` de `unavailable`.
  - B4/B5: `ROLLBACK` consistente y orden estable con `id`.

## CI y despliegue

- Commit `e578e5ef` publicado en `main`.
- GitHub Actions run `48057550734` (`ci`): **SUCCESS**.
- Railway:
  - API `4688130d-40a3-49d9-ac21-6728845a54b7`: **SUCCESS**.
  - Web `7a9bfdbd-c79d-4610-a9cf-158717f68679`: **SUCCESS**.
  - Admin `cb405270-7889-435b-b61c-b1ee80e0ff86`: **SUCCESS**.
- Variable de producción: `AXYRON_COMPUTE_CREDITS_ENABLED=false`.

## Verificación de producción

- `GET /api/system/live`: 200.
- `GET /api/system/ready`: 200.
- Web y panel admin: 200.
- `GET /api/admin/compute/summary`: 200; `credits.enabled=false`, `maxRewardAmount=1000000`, cuentas/recompensas/ledger en cero.
- `GET /api/admin/compute/rewards`: 503 `compute_credits_disabled`.
- `GET /api/compute/credits`: 503 `compute_credits_disabled`.
- `POST /api/admin/compute/rewards`: 503 `compute_credits_disabled`.

## Pendiente

- **Activación comercial** de la flag `AXYRON_COMPUTE_CREDITS_ENABLED` y política de uso/gasto de créditos.
- Recompensa automática, detección de colusión más allá de la revisión admin y gasto de créditos quedan fuera de este corte.

## Verificación

- Verificado: migración dual, lógica, endpoints, registro de rutas, flag y bloque `credits` del resumen admin.
- Verificado: typecheck 3/3, prueba dirigida 7/7, suite completa 214/216 con 0 fallos, PostgreSQL real con rollback.
- Verificado: CI remoto y despliegue en Railway con la flag apagada.
