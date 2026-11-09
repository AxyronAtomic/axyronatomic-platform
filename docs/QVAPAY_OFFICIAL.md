# QvaPay — referencia oficial verificada (lectura docs públicas, 2026-11-09)

Base: `https://api.qvapay.com` (docs). Auth app: headers `app-id` + `app-secret`. Auth usuario: `Authorization: Bearer <token>`.

## Endpoints v2 verificados en docs
- `POST /v2/info` — info app.
- `POST /v2/balance` — `{ "balance": <number USD> }`.
- `POST /v2/create_invoice` — body: `amount` (>0, max 100000), `description` (1-255), `remote_id` (1-255), opcionales `webhook` (URL), `products[]`, `expire_at` ISO8601 futuro. Respuesta: `app_id`, `amount`, `description`, `remote_id`, `transaction_uuid`, `expire_at`, `url` (`https://www.qvapay.com/pay/<transaction_uuid>`).

## TopUp webhook (doc “TopUp Webhook”)
- POST JSON a `webhook_url` configurada al crear TOPUP. Headers: `Content-Type: application/json`; si TOPUP creado con app credentials, `x-qvapay-signature: sha256=<hex>` (HMAC-SHA256 del **raw body** con `app-secret`) y `x-qvapay-timestamp`.
- Payload: `uuid`, `status` ("paid"), `is_partial`, `amount` USD acreditado string, `requested_usd`, `received_crypto`, `coin`, `tx_id`, `paid_at`.
- Reintentos: hasta 3 con backoff `[0s,5s,30s]`; 2xx éxito; 4xx (salvo 429) no reintenta; 429/5xx/timeout reintenta. Responder rápido; ser idempotente por `uuid`.

## No asumido
- Firma exacta de webhooks de **factura merchant** (`/v2/create_invoice`) no fue confirmada en la página leída; TopUp webhook sí documenta firma HMAC con `app-secret`. La plataforma debe soportar verificación configurable y **no acreditar sin verificación cuando aplique**.
- Suscripciones recurrentes automáticas: no confirmadas; tratar como facturas/renovación manual hasta verificación oficial.
