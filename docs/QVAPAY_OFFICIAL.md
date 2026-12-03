# QvaPay — referencia oficial verificada

**Última revisión documental:** 2026-11-10  
**Base API:** `https://api.qvapay.com`

Esta nota distingue el contrato de facturas merchant del contrato TopUp. Los contratos son referencias de documentación pública; no implican que se hayan ejecutado transacciones ni que las credenciales del propietario hayan sido probadas.

## Autenticación

- Backend merchant `/v2/*`: headers `app-id` y `app-secret`.
- Bearer token: endpoints de usuario que actúan en nombre de una cuenta.
- El secreto de aplicación es servidor-only; no debe exponerse en frontend, logs, respuestas API o Git.

Referencia: https://www.qvapay.com/docs

## Facturas merchant

### Crear factura

`POST /v2/create_invoice` con app credentials.

Campos requeridos:
- `amount`: mayor que 0; máximo documentado 100,000.
- `description`: 1–255 caracteres.
- `remote_id`: identificador externo de la plataforma, 1–255 caracteres.

Campos opcionales: `webhook`, `products[]`, `expire_at` (ISO 8601 futuro).

La respuesta documentada incluye `transaction_uuid`, `remote_id`, `amount`, `expire_at` y `url`.

Referencia: https://www.qvapay.com/docs/merchants/create-invoice

### Webhook merchant

La guía oficial de cobros documenta un POST con payload:
- `transaction_uuid`
- `remote_id`
- `status`
- `amount`
- `signed`, `created_at`, `updated_at` (según ejemplo)

Headers:
- `x-qvapay-signature: sha256=<hex>`
- `x-qvapay-timestamp: <unix_seconds>`

Firma: HMAC-SHA256 del cuerpo HTTP exacto, sin parsear, con `app-secret`. Rechazar firma ausente/inválida, timestamp fuera de ventana y comparar en tiempo constante. Para reconciliación/confirmación server-side, la guía de integración cita `POST /v2/transactions/:uuid`.

Referencia: https://www.qvapay.com/docs/miniapps/payments

### Listado de transacciones merchant

`POST /v2/transactions`, app credentials; body opcional `page` (default 1) y `take` (default 30, máximo 100). Respuesta incluye transacciones con `uuid`, `amount`, `remote_id`, `status`, `created_at`, `updated_at`. Estados listados en la documentación: `pending`, `paid`, `cancelled`.

Referencia: https://www.qvapay.com/docs/merchants/transactions

## TopUp — contrato distinto

`POST /api/topup` crea un depósito cripto y permite `webhook_url`. Si se autentica con app credentials, el webhook lleva HMAC en `x-qvapay-signature` y timestamp. Payload documentado: `uuid`, `status`, `is_partial`, `amount`, `requested_usd`, `received_crypto`, `coin`, `tx_id`, `paid_at`.

No reutilizar el parser de TopUp para facturas merchant ni al revés.

Referencia: https://www.qvapay.com/docs/merchants/topup-webhook

## Cobros recurrentes y reembolsos

La introducción de QvaPay menciona cobros automáticos autorizados; esta revisión no ha establecido el contrato completo necesario para suscripciones (consentimiento/mandato, endpoint exacto, límites, revocación, fallos y reintentos). No asumir un mecanismo de renovación automática.

No se verificó un endpoint oficial merchant de reembolso en las páginas consultadas. No inventar endpoint, firma ni estado. Mantener reembolsos externos como bloqueados hasta verificar documentación oficial específica.

## Estado de validación

- Contrato documental de crear factura merchant: **verificado en documentación pública**.
- Contrato documental de firma webhook merchant: **verificado en documentación pública**.
- Contrato documental de TopUp webhook: **verificado por separado**.
- Credenciales del propietario / llamadas autenticadas: **no probadas en esta fase**.
- Transacciones test-mode: **no ejecutadas**.
- Pagos/reembolsos productivos: **no ejecutados**.
- Integración de producción: **no validada**.


## Reconciliación merchant

- Detalle de transacción: `POST /v2/transactions/:uuid` con credenciales App; la respuesta documentada contiene `transaction.uuid`, `transaction.remote_id`, `transaction.status` y `transaction.amount`.
- Listado paginado: `POST /v2/transactions`, body `page` y `take` (máximo 100), con `transactions[]`.
- La plataforma incorpora reconciliación administrativa por factura usando el detalle de transacción. Valida UUID, remote_id, estado y monto, y luego reutiliza el mismo procesador de webhook firmado e idempotente.
- Aún falta reconciliación paginada de toda la cuenta, checkpoints, cola de discrepancias y resolución operativa.


## Reconciliación paginada

La ruta oficial `POST /v2/transactions` admite `page` y `take` (máximo 100). La plataforma ya permite al administrador recorrer páginas manualmente, correlacionar por `remote_id`, validar UUID/estado/importe y aplicar eventos mediante el procesador de webhook idempotente. La cola/estado por factura es persistente; no se ha añadido un cursor de páginas global porque el worker consulta directamente cada factura pendiente por UUID. La reconciliación paginada global sigue siendo manual.


## Recibos durables de eventos QvaPay — implementación en código

- Migración PostgreSQL `0046_qvapay_webhook_event_receipts.sql` y migración SQLite `0047_qvapay_webhook_event_receipts`.
- `provider_webhook_events` conserva una huella SHA-256 de los campos merchant relevantes, la clave determinista `transaction_uuid:status`, factura asociada, estado, resultado y fecha. No almacena el cuerpo íntegro ni secretos.
- La clave única por proveedor/evento impide registrar dos veces el mismo evento. Si llega la misma clave con una huella distinta, se rechaza como `webhook_event_replay_mismatch`.
- La recepción de `paid` se registra dentro de la misma transacción que cambia la factura, activa la suscripción y concede créditos; la ruta SQLite hace lo mismo dentro de su transacción inmediata. Los reintentos de pagos ya liquidados vuelven a validar importe, tx_id disponible y la invariancia del ledger antes de aceptar el recibo.
- Las cancelaciones registran también su resultado terminal. Una cancelación recibida después de un pago ya confirmado queda registrada como `ignored_after_paid` y nunca revierte el pago. Un pago recibido después de una cancelación confirmada queda registrado como `rejected_after_cancellation`, devuelve conflicto y exige reconciliación autenticada; no reactiva la factura ni concede créditos automáticamente. Los cuerpos completos no se persisten.
- La identidad de evento es derivada porque el contrato merchant consultado no documenta un ID único de entrega. Por ello la deduplicación se limita a una transición por factura y estado; no se afirma que equivalga a un identificador de entrega emitido por QvaPay.
- **Pendiente:** pruebas de concurrencia PostgreSQL/SQLite; verificación runtime de la migración y del webhook en producción; habilitar explícitamente `AXYRON_QVAPAY_RECONCILIATION_ENABLED=true` en Railway y observar su primer ciclo. No se han ejecutado pagos reales.
