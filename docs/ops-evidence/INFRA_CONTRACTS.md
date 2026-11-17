# Contratos de infraestructura estables (para integración AEE / modelo / inferencia)

> No modifica AEE, modelo, tokenizer, corpus ni entrenamiento. Define interfaces/expectativas de plataforma.

## Base de datos y persistencia
- **Producción:** PostgreSQL gestionado (driver `postgres`/`DATABASE_URL=postgresql://...`), migraciones versionadas en `packages/db/migrations/sql` aplicadas por runtime `initDbRuntime` (`migratePostgresPool`, lock advisory, tabla `schema_migrations`). API falla en arranque si `APP_ENV=production` sin Postgres válido (`assertProductionPersistenceConfiguration/Runtime`).
- **Desarrollo:** SQLite permitido (`DATABASE_PATH`/`file:`) con WAL; no usar como sustituto de garantías productivas.
- **Integridad:** ledger contable append-only con idempotencia, reservas/settlement/release transaccionales; claves únicas/índices según migraciones (invoices provider unique, rate_limit_buckets, AEE worker/outbox/receipts/memory, governance, etc.). Backups: `pg_dump -Fc` + **restauración verificada** en DB aislada (script ops) antes de confiar en backup.
- **Pool:** configurable por `PG_POOL_MAX`, `PG_CONNECT_TIMEOUT_MS`, `PG_IDLE_TIMEOUT_MS`.

## API y servicios
- **Proceso:** `apps/api/src/node-server.ts` (Hono + `@hono/node-server`), puerto `PORT` (default 8787), shutdown graceful (stop maintenance, close server/pool).
- **Salud:** `GET /api/health` (liveness básica), `GET /api/system/ready` (dependencia DB), `GET /api/system/live`, `GET /api/system/status` (no sensible), `GET /api/inference/status`.
- **Seguridad:** auth Bearer sesiones hashadas/expirables, RBAC permisos admin, rate limiting por bucket/ventana (PostgreSQL distribuido en prod, fail-closed en prod si identidad/store no disponible; fallback local solo no-prod), CORS configurable (`CORS_ORIGIN`), validación Zod en rutas, sin simulación de inferencia/pagos.
- **Errores:** respuestas JSON `{ok:false,error,...}`; no filtrar secretos/stack traces sensibles.

## Redis
- Contenedor disponible para plataforma; **integración de app pendiente**. Uso previsto: cache con TTL, colas, locks distribuidos, idempotencia efímera, sesiones/estado volátil — siempre con auth, TLS/red confiable, política de expiración/memoria y fallback seguro.

## Almacenamiento y artefactos
- **Contratos:** `packages/gpu-bridge` define hashing SHA-256, manifests/parts, multipart, verificación de integridad (`checkpoints/integrity`, `storage/contracts`, providers S3-compatible mock/esqueleto). Requiere backend autorizado, credenciales seguras, control de acceso, versionado/retención y pruebas reales antes de producción.
- **Política:** no almacenar secretos en objetos; registrar checksums/metadata; permitir verificación pre/post transferencia.

## GPU Bridge (OnlineGPU exclusivo, sin gasto no autorizado)
- Orquestador restringido a proveedor `onlinegpu`; valida `authorizedModelRef` + SHA-256, presupuesto/quotas, `ALLOW_PAID_GPU_EXECUTION` (default bloqueado). Estados de proveedor normalizados; trabajos GPU/inferencia con reserva/settlement controlado por ledger y políticas.
- **Sin provisión/ejecución/gasto** sin autorización explícita y endpoint/adaptador verificado. Presupuesto máximo autorizado informado: 25 USD (no consumir sin aprobación específica por operación).

## SaaS, billing y webhooks
- Facturas/créditos/suscripciones/ledger auditables; QvaPay merchant/webhook con verificación HMAC+timestamp, correlación `transaction_uuid`/`remote_id`, idempotencia y transiciones seguras en código. Activación/consumo solo tras confirmación verificada.
- Admin/auditoría: rutas protegidas, acciones registrables en `audit_log`.

## Observabilidad y continuidad
- Health/readiness/liveness + scripts de checks y recolección de evidencia; timers instalados para healthcheck y backup+restore verificado (Postgres plataforma). Logs estructurados/métricas/trazas/alertas centralizadas: **pendiente** de integración completa.
- Recuperación: restart controlado, backups con verificación de restauración aislada, retención configurable; nunca sin prueba de restore.
