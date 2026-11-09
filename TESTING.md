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

## Ejecutado (actual)
- `npm install` workspaces.
- `npm run typecheck` — OK (api, web, shared, db, payments, gpu-orchestrator).
- `npm run test` — OK.
  - `@axyron/db`: 4 tests (migración, ledger grant/reserve/consume/release, idempotencia, reserva insuficiente).
  - `@axyron/payments`: 2 tests (HMAC, intent placeholder).
  - `@axyron/gpu-orchestrator`: 2 tests (sin proveedor compatible, ejecución pagada no autorizada).
  - `@axyron/api`: 4 tests (health, inference pending, register/login/me, chat bloqueado sin créditos/sin simulación).
  - `@axyron/web` + `@axyron/shared`: smoke/constants.

## No ejecutado / pendiente
- Integración E2E contra Neon/Postgres real, QvaPay real (test oficial), proveedores GPU reales, endpoint privado AXYRON ATOMIC 2.
- Pruebas de carga, pentest, auditoría de dependencias en CI con política de bloqueo.
