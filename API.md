# API

**Estado:** no implementada (FASE 3+ pendiente). Base path previsto: `/api` (bajo `https://axyronatomic.com`).

## Reglas
- Sin inferencia sin autenticación. Control de permisos en backend.
- Validación de entradas, rate limiting, errores sin filtrar secretos.
- Webhooks (QvaPay): verificación de firma/autenticidad + idempotencia.

## Áreas previstas
Auth, cuenta, planes/pricing, suscripciones, créditos, billing/facturas, chat/generación (con control de créditos y jobs GPU), admin (RBAC), salud/estado interno autorizado.

## Implementado (dev, parcial)
- `GET /api/health`, `GET /api/inference/status` (honesto, pendiente).
- Auth: `POST /api/auth/register|login|logout`, `GET /api/auth/me` (Bearer token, sesión hash, rate limit básico login).
- Billing: `GET /api/billing/plans|credits|invoices`, `POST /api/billing/credits/purchase-intent` (pendiente QvaPay real; no acredita por redirect).
- Chat: CRUD conversaciones/mensajes; al enviar mensaje crea reserva/job pero **no ejecuta inferencia real** (pendiente FASE 8/9), libera reserva por fallo de integración y responde sin simulación.
- Admin: `GET /api/admin/summary` (RBAC backend).
- Webhooks: `POST /api/webhooks/qvapay` (requiere `QVPAY_WEBHOOK_SECRET`; HMAC SHA-256 + idempotencia; forma exacta sujeta a docs oficiales).
