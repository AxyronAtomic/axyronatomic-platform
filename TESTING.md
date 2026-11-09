# TESTING

**Estado:** sin suite implementada (FASE 3+). No marcar funciones terminadas sin pruebas suficientes.

## Cobertura prevista
- Auth/registro/login, autorización, separación de datos por usuario.
- Suscripciones, compras, webhooks (firma/idempotencia), ledger/consumo de créditos, reservas/liquidación/devolución segura.
- Solicitudes GPU, cancelación, protección admin, recuperación ante errores.
- Pruebas de integración + documentación de ejecución.

## Ejecutado en FASE 0
- Verificaciones manuales de entorno/repos (`git`, `gh`, checks de rutas/remotos). Sin suite automatizada aún.

## Ejecutado en FASE 1 (local)
- `npm install` (workspaces)
- `npm run typecheck` — **OK** (api, web, shared)
- `npm run test` — **OK** (4 tests: api health + inference-pending, web smoke, shared constants)
