# Architecture (Phase 5, portable/runtime-aware)

## Separación de subsistemas
1. SaaS comercial + inferencia AXYRON ATOMIC 2.
2. Cómputo GPU de inferencia/entrenamiento: OnlineGPU (único proveedor autorizado; integración comercial pendiente de autorización).
3. GPU Bridge (entrenamiento/experimentos con workers externos).

## Runtimes
- **Edge/Fetch/Hono (compatible por diseño):** rutas HTTP, validación, authz, respuestas JSON; sin asumir filesystem persistente ni `better-sqlite3`.
- **Node (actual en dev):** API local, SQLite dev (`better-sqlite3`), FS adapters dev, scripts/tests. `apps/api/src/state.ts` y `packages/db/src/client.ts` son Node-only/dev.
- **Cloudflare Workers:** `apps/api/src/worker.ts` exporta fetch Hono, pero el stack actual importa Node/SQLite en runtime; **no validado como deployable en Workers** sin refactor de bindings/persistencia.

## Persistencia (estado actual)
- **IMPLEMENTADO/PROBADO LOCALMENTE (dev):** SQLite/better-sqlite3, migrador SQL aditivo, tabla `protocol_idempotency` con claim/lease/replay/conflicto.
- **IMPLEMENTADO (contratos/draft, NO validado):** contratos de repositorio/transacción y draft SQL PostgreSQL (`packages/gpu-bridge/src/persistence/*`). Falta adapter PostgreSQL real + migraciones versionadas + pruebas contra PostgreSQL real.

## Object storage
- Interfaz portable + mocks/contracts. `LocalFsObjectStore` solo dev/test. `S3CompatibleObjectStorage` skeleton sin credenciales. **Sin validación cloud real.**

## Nota Phase 6 (hardening local)
Idempotencia worker protocol usa SHA-256 portable + canonicalización estricta + lease/retention separados + fencing owner (probado local SQLite/dev). PostgreSQL distribuido, object storage cloud, Cloudflare Workers compatibility (requiere aislar Node/SQLite/FS) y sesiones GPU reales siguen **no validados**. AEE y funcionalidades plataforma preservadas.
