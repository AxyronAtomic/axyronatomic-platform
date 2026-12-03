# QVAPAY_INTEGRATION

**Estado:** integración de facturas merchant parcialmente implementada; sin pagos reales ni validación transaccional productiva. La aprobación del propietario para usar QvaPay se respeta, pero no equivale a evidencia de transacciones validadas.

## Contrato merchant oficial revisado — 2026-11-10

- Base: `https://api.qvapay.com`.
- Autenticación servidor-servidor: headers `app-id` + `app-secret`.
- Crear factura: `POST /v2/create_invoice`, body requerido `amount`, `description`, `remote_id`; opcionales `webhook`, `products[]`, `expire_at`.
- Respuesta documentada: `transaction_uuid`, `remote_id`, `amount`, `url`, entre otros.
- Webhook de factura merchant: `transaction_uuid`, `remote_id`, `status`, `amount`; headers `x-qvapay-signature: sha256=<hex>` y `x-qvapay-timestamp`.
- Firma: HMAC-SHA256 del cuerpo HTTP **crudo** usando `app-secret`; comparación en tiempo constante. Timestamp Unix con ventana anti-replay.
- Verificación alternativa server-side: `POST /v2/transactions/:uuid`. La lista paginada de transacciones se documenta como `POST /v2/transactions`.
- Nunca acreditar por redirección ni por eventos del navegador. El webhook firmado o una consulta server-side validada son la fuente de confirmación.

Referencias oficiales consultadas:
- https://www.qvapay.com/docs
- https://www.qvapay.com/docs/merchants/create-invoice
- https://www.qvapay.com/docs/miniapps/payments
- https://www.qvapay.com/docs/merchants/transactions

## Contrato separado: TopUp

El TopUp de `POST /api/topup` no es el mismo producto que una factura merchant. Su webhook usa `uuid`, `is_partial`, `requested_usd`, `received_crypto`, `coin`, `tx_id` y `paid_at`. No mezclar estos campos con el webhook merchant, cuyo identificador es `transaction_uuid`.

Referencia: https://www.qvapay.com/docs/merchants/topup-webhook

## Estado del código en este repositorio

- `packages/payments/src/qvapay.ts`: cliente con app headers, `POST /v2/create_invoice` y consulta por UUID.
- `apps/api/src/routes/webhooks.ts`: HMAC del raw body, timestamp anti-replay, validación de `transaction_uuid` y `remote_id`, y transición de factura + ledger + audit en una transacción. Los reintentos de un pago ya liquidado ahora vuelven a validar el importe y, cuando ambos eventos incluyen `tx_id`, rechazan discrepancias; el conflicto queda auditado.
- Recibos duraderos: `provider_webhook_events` en PostgreSQL/SQLite con huella SHA-256 y clave determinista por factura/estado; no se almacena el cuerpo completo.\n- Política de eventos fuera de orden: cancelación tras pago no revierte créditos; pago tras cancelación se rechaza y exige reconciliación.\n- Worker automático PostgreSQL: `apps/api/src/lib/qvapay-reconciliation.ts`, cola durable por factura, leases para múltiples réplicas, backoff y consulta autenticada `POST /v2/transactions/:uuid`. Solo se activa con `AXYRON_QVAPAY_RECONCILIATION_ENABLED=true`.\n- Panel de estado: `GET /api/admin/qvapay/reconciliation-state` y vista de Pagos del panel admin.\n- Pendiente: activar explícitamente la bandera en Railway, validar la migración en runtime, observar la primera reconciliación autenticada, y ejecutar pruebas de concurrencia PostgreSQL/SQLite.
- No asumir que un webhook de TopUp es merchant invoice.
- No se ha verificado una implementación completa de reconciliación ni reembolsos.

## Pagos confirmados después de cancelar una factura

- Política aprobada por el propietario: permitir liquidación únicamente mediante autorización administrativa explícita.
- `POST /api/admin/invoices/:id/reconcile` acepta facturas `canceled` solo si el administrador envía `authorizeLatePayment: true` y un motivo obligatorio.
- La API consulta el detalle autenticado de QvaPay y verifica UUID, `remote_id`, estado `paid` e importe exacto antes de registrar la autorización.
- La autorización queda en metadata de la factura y en `audit_log` (`qvapay.late_payment_authorized`). La liquidación posterior utiliza el procesador común de webhook, con la misma transacción de factura/suscripción/ledger e idempotencia.
- El recibo del evento registra `settled_after_admin_authorization` si anteriormente el mismo pago se había rechazado por llegar después de la cancelación.
- El panel administrativo solicita un motivo y una confirmación adicional para esta operación.
- No se ejecuta un reembolso automático: el contrato merchant de reembolsos no está verificado. Tampoco se realiza liquidación automática de facturas canceladas desde el worker; requieren acción administrativa.
- Implementación en código no equivale a validación productiva. No se hicieron consultas autenticadas ni pagos reales; no se ejecutaron pruebas/builds/typechecks/CI y el despliegue debe confirmarse en Railway.

## Renovaciones y reembolsos

- Las renovaciones deben comenzar como facturas nuevas/manuales con idempotencia local.
- QvaPay documenta funciones de cobro/autorizar pagos, pero no se implementará cobro recurrente hasta verificar el contrato completo de autorización/consentimiento, cobro, revocación, fallos y límites.
- No se ha verificado en esta revisión un contrato oficial de reembolso merchant. No inventar endpoints ni estados; mantener la función bloqueada/manual hasta confirmación documental.
- El ledger es inmutable: reembolsos y correcciones se registran como asientos compensatorios, nunca editando o borrando asientos previos.

## Seguridad y credenciales

- Usar solo variables de entorno fuera de Git. Nunca imprimir, copiar a logs o incluir credenciales en commits.
- No realizar llamadas reales ni usar credenciales sin autorización explícita para esa acción.
- En esta implementación no se ejecutaron pagos, reembolsos ni consultas autenticadas manuales a QvaPay. La activación del worker hará consultas autenticadas de solo lectura y podrá aplicar pagos/cancelaciones verificados a facturas locales.


## Suscripciones SaaS (código de plataforma)

- La plataforma ofrece ahora checkout de planes mediante facturas merchant, renovaciones manuales y cancelación/listado de suscripciones.
- La factura local se persiste antes de solicitar la factura externa; `remote_id` identifica la factura local.
- La suscripción y sus créditos incluidos se activan únicamente dentro de la transacción del webhook merchant validado.
- Las renovaciones son manuales; el webhook extiende el período una sola vez por factura y concede los créditos con idempotencia.
- No se habilita cobro automático recurrente hasta validar el contrato oficial completo de mandato/consentimiento, cobro, revocación y fallos.
- Pruebas de regresión SQLite están escritas, pero no se ejecutaron en este branch. La validación PostgreSQL concurrente y test-mode QvaPay siguen pendientes.
