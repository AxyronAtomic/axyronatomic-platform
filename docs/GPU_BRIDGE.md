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

## Phase 6 corrective hardening (local, 2026-11-09, commit over ab07e17 preserving AEE)
- **SHA-256 portable** para integridad de payload idempotente (`communication/hash.ts`, WebCrypto+fallback Node). Eliminado FNV-1a como hash de integridad.
- **Canonicalización determinista estricta**: rechaza `undefined`, funciones, símbolos, bigint, números no finitos, objetos no plain, ciclos.
- **Idempotencia reforzada (SQLite dev, probada local):** `Idempotency-Key` requerida en report mutante worker y debe igualar `requestId`; `lease_expires_at` (owner lease) separado de `record_expires_at` (retención); `owner_token` fencing; claim condicional por owner/lease expirado; complete/fail solo owner actual; replay de respuesta original; conflicto payload/nonce/key; abandono controlado para no envenenar clave tras authz fallida pre-mutación; retención/cleanup independiente del lease. **No validada concurrencia distribuida PostgreSQL multi-instancia/servicio real.**
- **PostgreSQL draft actualizado** (`persistence/postgres-schema.sql`) con semántica lease/retention/owner/fencing; adapter real/transacciones/migraciones versionadas/`SKIP LOCKED` **no ejecutados/validados**.
- **S3-compatible:** esqueleto explícito **NO integración implementada** (sin credenciales, sin llamadas reales). Contrato mock in-memory probado; integración real pendiente (multipart real, reanudación provider, signed URLs least privilege, limpieza cargas incompletas, auth worker+job, verificación descarga).
- **Runtime separation:** API sigue con dependencias Node (`better-sqlite3`, FS, Node server). **No declarar Cloudflare Workers compatible** hasta aislar/eliminar incompatibilidades y validar bundle/imports; `nodejs_compat` no cubre SQLite nativo/FS persistente/procesos largos.
- **Worker lifecycle/notebook:** coherencia API/protocolo validada en tests simulados; notebook sigue manual/seguro sin ejecución real. **Sin Colab/GPU real validada.**
- **Native AXYRON ATOMIC preservado:** `init:"random"`, tokenizer/arquitectura/corpus/pesos propios; no Qwen/DeepSeek/ATOMIC 1.1; modelo nativo **no entrenado**.
