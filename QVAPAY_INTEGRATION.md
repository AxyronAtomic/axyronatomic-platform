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
- Antes de aceptar tráfico real aún faltan: receipt durable por evento/proveedor, política completa para eventos duplicados o fuera de orden, pruebas de concurrencia PostgreSQL/SQLite y evidencia de conciliación autenticada contra QvaPay.
- No asumir que un webhook de TopUp es merchant invoice.
- No se ha verificado una implementación completa de reconciliación ni reembolsos.

## Renovaciones y reembolsos

- Las renovaciones deben comenzar como facturas nuevas/manuales con idempotencia local.
- QvaPay documenta funciones de cobro/autorizar pagos, pero no se implementará cobro recurrente hasta verificar el contrato completo de autorización/consentimiento, cobro, revocación, fallos y límites.
- No se ha verificado en esta revisión un contrato oficial de reembolso merchant. No inventar endpoints ni estados; mantener la función bloqueada/manual hasta confirmación documental.
- El ledger es inmutable: reembolsos y correcciones se registran como asientos compensatorios, nunca editando o borrando asientos previos.

## Seguridad y credenciales

- Usar solo variables de entorno fuera de Git. Nunca imprimir, copiar a logs o incluir credenciales en commits.
- No realizar llamadas reales ni usar credenciales sin autorización explícita para esa acción.
- No se ejecutaron pagos, reembolsos, consultas autenticadas, cambios de cuenta ni despliegues durante esta fase de auditoría.


## Suscripciones SaaS (código de plataforma)

- La plataforma ofrece ahora checkout de planes mediante facturas merchant, renovaciones manuales y cancelación/listado de suscripciones.
- La factura local se persiste antes de solicitar la factura externa; `remote_id` identifica la factura local.
- La suscripción y sus créditos incluidos se activan únicamente dentro de la transacción del webhook merchant validado.
- Las renovaciones son manuales; el webhook extiende el período una sola vez por factura y concede los créditos con idempotencia.
- No se habilita cobro automático recurrente hasta validar el contrato oficial completo de mandato/consentimiento, cobro, revocación y fallos.
- Pruebas de regresión SQLite están escritas, pero no se ejecutaron en este branch. La validación PostgreSQL concurrente y test-mode QvaPay siguen pendientes.
