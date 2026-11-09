# API

**Estado:** no implementada (FASE 3+ pendiente). Base path previsto: `/api` (bajo `https://axyronatomic.com`).

## Reglas
- Sin inferencia sin autenticación. Control de permisos en backend.
- Validación de entradas, rate limiting, errores sin filtrar secretos.
- Webhooks (QvaPay): verificación de firma/autenticidad + idempotencia.

## Áreas previstas
Auth, cuenta, planes/pricing, suscripciones, créditos, billing/facturas, chat/generación (con control de créditos y jobs GPU), admin (RBAC), salud/estado interno autorizado.
