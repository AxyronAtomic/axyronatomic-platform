# AXYRON ATOMIC GPU BRIDGE

## Estado (Phase 5 reliability/runtime separation, 2026-11-09)
- **IMPLEMENTADO**: protocolo `axyron.gpu-bridge.v1` (incl. `job.cancel`), validación estricta IDs/timestamps/acciones, authz worker+job+acción+TTL/revocación, idempotencia durable con hash canónico, `Idempotency-Key`↔`requestId`, lease de processing recuperable, persistencia de respuesta original, conflicto por payload distinto, transacciones SQLite dev en operaciones críticas, contratos de persistencia/PostgreSQL draft, contratos storage/S3-compatible skeleton sin credenciales, cliente HTTP HTTPS/redirect-safe/retries seguros, notebook Colab alineado (manual, sin ejecución real).
- **PROBADO LOCALMENTE**: typecheck/tests/build workspace OK con mocks/dev SQLite/adapters locales; no pruebas reales externas.
- **VALIDADO CONTRA POSTGRESQL REAL**: **NO**.
- **VALIDADO EN SERVICIO REAL**: **NO** (sin Colab/control plane desplegado/object storage cloud/entrenamiento real).

## Runtime/persistencia
- Actual dev: Node + Hono + SQLite/better-sqlite3 + FS adapters dev. **No compatible tal cual con Cloudflare Workers** por dependencias Node/SQLite/FS.
- Edge-compatible por diseño: handlers fetch/Hono y lógica de protocolo; requiere refactor de bindings/DB/storage para Workers.
- Producción requiere PostgreSQL gestionado + object storage cloud + servicio(s) Node o runtimes compatibles separados.

## Modelo nativo
- `init:"random"` obligatorio. Prohibido init desde Qwen/DeepSeek/ATOMIC 1.1. Sin entrenamiento real declarado.
