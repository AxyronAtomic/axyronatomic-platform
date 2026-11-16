# Operación y recuperación (preparación)

## Instalación local (sin costes)
1. Node >=20, npm. `cp .env.example .env` (solo local, gitignored) y completar placeholders según entorno autorizado.
2. `npm install` (workspaces). `npm run typecheck && npm test && npm run build -w @axyron/web`.
3. API dev: `npm run dev:api` (default `PORT=8787`, SQLite `DATABASE_PATH=/tmp/opencode/axyron-dev.sqlite`). Web dev: `npm run dev:web`.
4. Admin seed local: `npm run seed:admin` (usa env local; no commitear credenciales).

## Configuración segura
- Secretos solo en gestor del proveedor/entorno local gitignored. Nunca imprimir valores.
- `ALLOW_PAID_GPU_EXECUTION=false` por defecto. `APP_ENV=production` desactiva `devToken` salvo override explícito.
- QvaPay `/v2` merchant: `QVPAY_APP_ID/SECRET`; webhook: `QVPAY_WEBHOOK_SECRET`/firma oficial confirmada.
- Modal: secreto `huggingface-secret` (HF_TOKEN) gestionado en Modal; endpoint/auth por env.

## Recuperación
- DB: backups/punto-en-tiempo en Neon (producción, autorizado). Dev SQLite es descartable.
- Ledger: inmutable por diseño (no borrar/reescribir balances; usar ajustes admin auditados). Ante fallo de inferencia, reservas se liberan.
- Webhooks QvaPay: idempotentes; reconciliar por estado de factura/transacción verificable.
- Jobs GPU: cancelación/resultado real dependen de integración autorizada; no dejar trabajos pagados sin presupuesto/confirmación.

## Observabilidad (base implementada localmente)
- Correlación: `x-request-id` generado/aceptado y devuelto en respuestas/errores; incluirlo en tickets y soporte.
- Logs estructurados JSON por petición (`api.request`: requestId, method, path, status, durationMs, actorId/role si autenticado) y errores API acotados sin secretos/stack sensible.
- Auditoría admin con marcadores de inicio/fin y requestId.
- Runbooks/checks: `docs/ops/STAGING_READINESS_CHECKLIST.md`, `docs/ops/BACKUP_AND_RECOVERY_DRILL_RUNBOOK.md`, `docs/ops/STAGING_HEADER_AND_PROXY_VERIFICATION.md`, `scripts/ops/check-staging-headers.mjs` (solo lectura, entornos autorizados).

## Monitoreo (producción, pendiente autorización/implementación)
- Agregación central de logs sin secretos/PII, métricas de latencia/errores/jobs/costes/webhooks, alertas (5xx, auth/rate-limit anómalo, webhook/DB/backup fallidos), dashboards y SLO.
