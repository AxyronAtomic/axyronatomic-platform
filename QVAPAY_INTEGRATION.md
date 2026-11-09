# QVAPAY_INTEGRATION

**Estado:** pendiente (FASE 7, modo pruebas). **Sin pagos reales.**

## Requisitos de implementación (al integrar)
- Consultar documentación oficial **actual** de QvaPay antes de codificar.
- Crear facturas con identificación de pedido; verificar pagos; webhooks con autenticidad/firma según docs.
- **Idempotencia** y reconciliación; registro de errores.
- **Nunca** acreditar créditos solo por redirección del navegador.
- No asumir renovaciones recurrentes automáticas si no están confirmadas; usar facturas de renovación manual si aplica.
- No modificar cuentas QvaPay ni realizar cobros reales durante desarrollo.
