# DATABASE

**Estado:** no implementada (FASE 4 pendiente). Candidato: Neon PostgreSQL (no contratado).

## Diseño previsto
- Usuarios, credenciales/sesiones (según estrategia), roles/permisos.
- Planes/suscripciones, facturas/pagos, reconciliación.
- **Ledger de créditos transaccional e inmutable** (movimientos auditables; reservas, consumo, liberación/devolución, ajustes admin). Sin saldos negativos ni duplicados.
- Conversaciones/mensajes, trabajos GPU, uso/costes, auditoría.
- Separación estricta de datos por usuario; autorización en backend.
