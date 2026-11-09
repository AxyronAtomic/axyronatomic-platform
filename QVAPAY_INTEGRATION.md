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
