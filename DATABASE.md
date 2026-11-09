# DATABASE

**Estado:** no implementada (FASE 4 pendiente). Candidato: Neon PostgreSQL (no contratado).

## Diseño previsto
- Usuarios, credenciales/sesiones (según estrategia), roles/permisos.
- Planes/suscripciones, facturas/pagos, reconciliación.
- **Ledger de créditos transaccional e inmutable** (movimientos auditables; reservas, consumo, liberación/devolución, ajustes admin). Sin saldos negativos ni duplicados.
- Conversaciones/mensajes, trabajos GPU, uso/costes, auditoría.
- Separación estricta de datos por usuario; autorización en backend.

## Implementación dev local (FASE 4, base)
- `packages/db`: Drizzle schema + migrador SQLite (`better-sqlite3`) para desarrollo/pruebas locales **sin tocar DBs de producción del VPS**. Ruta por defecto: `/tmp/opencode/axyron-dev.sqlite` (`DATABASE_PATH`).
- Tablas base: users, sessions, login_attempts, plans, subscriptions, credit_ledger (índice único idempotencia), invoices, gpu_jobs, conversations, messages, audit_log.
- Ledger: utilidades `grant/reserve/consume/release` con idempotency keys; cálculo de balance por tipo. **Reserva reduce disponible; consume liquida reserva sin doble descuento.** Pendiente: transacciones atómicas multi-tabla en Postgres/Neon, separación créditos suscripción vs compra, conciliación completa.
