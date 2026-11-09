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

## Monitoreo (producción, pendiente autorización)
- Logs sin secretos/PII, métricas de jobs/costes/errores, alertas de webhook fallido, saldo operativo GPU y tasa 4xx/5xx.
