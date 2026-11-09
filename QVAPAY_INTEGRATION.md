# QVAPAY_INTEGRATION

**Estado:** pendiente (FASE 7, modo pruebas). **Sin pagos reales.**

## Requisitos de implementación (al integrar)
- Consultar documentación oficial **actual** de QvaPay antes de codificar.
- Crear facturas con identificación de pedido; verificar pagos; webhooks con autenticidad/firma según docs.
- **Idempotencia** y reconciliación; registro de errores.
- **Nunca** acreditar créditos solo por redirección del navegador.
- No asumir renovaciones recurrentes automáticas si no están confirmadas; usar facturas de renovación manual si aplica.
- No modificar cuentas QvaPay ni realizar cobros reales durante desarrollo.

## Implementación parcial (dev)
- `packages/payments`: verificación HMAC SHA-256 y builder de intención **marcado test/pendiente docs oficiales**.
- API webhook: rechaza si no hay secreto, valida firma, idempotencia por estado/idempotency key al acreditar créditos de factura pagada. **No pagos reales.** Verificar formato exacto de firma/payload con docs QvaPay actuales antes de producción.

## Nota operativa (credenciales)
- Usuario indicó disponer de credenciales reales; **no se almacenan en este repositorio**. Configurar vía variables de entorno (`QVPAY_*`) fuera de Git.
- Docs revisadas (alto nivel): `https://www.qvapay.com/docs` indica base `https://api.qvapay.com`, auth por Bearer token o `app-id`/`app-secret` para endpoints `/v2` (facturas/cobros/balance), webhooks en factura pagada, rate limits y requisitos KYC/compliance. **Confirmar contrato exacto de firma/headers/payload webhook y endpoints necesarios** antes de producción.
