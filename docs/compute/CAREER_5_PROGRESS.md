# Carrera 5 — Cuotas Free diarias y mensuales

Estado: **implementada, verificada y desplegada; activación comercial pendiente.** Las flags permanecen apagadas en producción.

## Objetivo

Conectar el enqueue de trabajos Compute con las cuotas del plan Free existente, sin duplicar usuarios, autenticación, suscripciones, facturación ni créditos comerciales. La cuota se aplica por trabajo y por ventana UTC: se consume la ventana que se agote primero.

## Implementado

- Migración dual `0063_compute_free_quota`:
  - `compute_free_quota_buckets`: límite, consumo y reservas por usuario y ventana.
  - `compute_free_quota_reservations`: reserva por job, idempotencia, estado y expiración.
  - `compute_free_quota_reservation_buckets`: relación reserva–ventana.
- La reserva se crea en la misma transacción que inserta el job. Si la cuota falla, el job no queda creado.
- La cuota reservada se libera si el job falla de forma terminal, se cancela o expira.
- La cuota se liquida (`used_jobs`) solo cuando el job termina `succeeded`.
- Un reintento idempotente no consume una segunda reserva.
- Límites exclusivamente por entorno:
  - `AXYRON_COMPUTE_FREE_DAILY_JOBS`
  - `AXYRON_COMPUTE_FREE_MONTHLY_JOBS`
- Si faltan o son inválidos, el enqueue falla cerrado con `compute_free_quota_policy_unavailable`.
- El plan se resuelve desde `subscriptions`, usando el plan Free canónico existente. No se creó un segundo modelo de suscripción.
- Los planes no Free quedan rechazados con `compute_plan_not_supported` hasta definir la política comercial y Compute Credits.
- No hay fallback automático a pagos ni proveedores externos.

## Endpoints de usuario

- `POST /api/compute/jobs`
  - Requiere autenticación.
  - Requiere `AXYRON_COMPUTE_USER_JOBS_ENABLED=true` y `AXYRON_COMPUTE_FREE_QUOTA_ENABLED=true`.
  - Acepta `modelId`, `request` e `idempotencyKey` opcional.
  - Fuerza `maxAttempts=1` y prioridad 0.
- `GET /api/compute/jobs/quota`
  - Devuelve plan, estado de la flag, política configurada y ventanas diaria/mensual con `limit`, `used`, `reserved` y `remaining`.
- `GET /api/compute/jobs/:id`
  - Devuelve el job solo a su propietario.
  - No expone `request` ni `result`.

## Flags

- `AXYRON_COMPUTE_USER_JOBS_ENABLED=false`
- `AXYRON_COMPUTE_FREE_QUOTA_ENABLED=false`
- Sin límites por defecto. No se inventaron cifras.

## Evidencia ejecutada

- `npm run typecheck -w @axyron/db`: OK.
- `npm run typecheck -w @axyron/api`: OK.
- `npm run typecheck -w @axyron/web`: OK.
- `npm run build -w @axyron/web`: OK.
- Suite completa de `@axyron/api`: 213 pasan, 0 fallan, 2 omitidas.
- Prueba nueva de cuotas Free: pasa.
  - Límite diario.
  - Límite mensual cuando se agota antes que el diario.
  - Idempotencia sin doble consumo.
  - Liberación al cancelar.
  - Faltante de política y flag apagada.
  - Aislamiento del job por propietario.
- Migración `0063` validada en PostgreSQL real dentro de una transacción con `ROLLBACK`:
  - 3 tablas creadas.
  - 5 índices creados.
  - Restricciones y claves foráneas confirmadas.
  - `to_regclass` vuelve a `null` tras el rollback.
- El proxy TCP temporal usado para la validación fue eliminado; `railway tcp-proxy list --service Postgres` devuelve lista vacía.
- Commit `ad6cc7db` publicado en `main`.
- Despliegues automáticos de Railway en `SUCCESS`:
  - `@axyron/api`: `3fde0b0d-bdc9-4962-a909-6ab5d63ba6f6`.
  - `@axyron/web`: `bfa34a8b-7b2f-41c5-aba8-1e0d2d847071`.
  - `@axyron/admin`: `003a0919-826d-4055-b38f-bb8346e39c5d`.
- Variables configuradas en el servicio de API:
  - `AXYRON_COMPUTE_USER_JOBS_ENABLED=false`
  - `AXYRON_COMPUTE_FREE_QUOTA_ENABLED=false`
- Verificación de producción:
  - `GET /api/system/live`: 200.
  - `GET /api/system/ready`: 200.
  - Web y panel admin: 200.
  - Login admin: 200.
  - `GET /api/admin/compute/summary`: 200.
  - `jobsEnabled=false`, `artifactsEnabled=false`, `quota.enabled=false`.
  - `quota.policyConfigured=false` y reservas en cero.
  - `GET /api/compute/jobs/quota`: 200, plan `free`, cuota apagada.
  - `POST /api/compute/jobs`: 503 `compute_jobs_disabled`.
- Logs de despliegue revisados en la ventana de arranque:
  - La API arrancó y respondió el healthcheck.
  - No aparece `postgres_migration_failed`.
  - El único evento con severidad `error` fue un aviso de npm (`npm warn config production`), no un fallo de la API.
  - Los 5xx posteriores al despliegue corresponden al 503 esperado de la compuerta apagada.
  - El resumen admin consulta las tablas de cuota y responde 200, lo que confirma que `0063` se aplicó en producción.

## Límites y pendientes

- No hay frontend de usuario Compute; corresponde a la Carrera 7.
- No hay Compute Credits; corresponde a la Carrera 6.
- No hay política para planes pagados; se rechazan explícitamente.
- No hay cancelación de job por el usuario; solo administrativa.
- No hay reaper específico para reservas huérfanas de jobs bloqueados.
- La suite completa no se ejecutó contra PostgreSQL; solo la migración se validó allí.
- La cuota se aplica al enqueue de usuario, no al enqueue administrativo.
- La ejecución real sigue deshabilitada: no hay descarga, verificación en agente, runtime aislado ni inferencia.
- Windows/ACL/DPAPI nativos siguen sin verificar.
- Licencias de modelos siguen pendientes de revisión legal.
