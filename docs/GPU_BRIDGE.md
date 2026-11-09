# AXYRON ATOMIC GPU BRIDGE

## Estado (Phase 3 hardening, 2026-11-09)
- **IMPLEMENTADO**: módulo portable `packages/gpu-bridge` (protocolo v1, frescura/replay, authz por acción+TTL+revocación, IDs validados, cliente HTTP worker fetch con timeout/retry/idempotency key, interfaces ObjectStore + adapter memoria + adapter FS dev portable, manifiestos/checkpoints SHA-256/partes reanudables), DB (`worker_sessions`+campos auth/readiness, `job_authorizations`, `protocol_nonces`, experimentos/jobs/checkpoints), API admin y worker (`/api/admin/gpu-bridge/*`, `/api/gpu-bridge/worker/poll|heartbeat|report`), UI admin con estados, notebook Colab Phase 3 scaffold.
- **PROBADO LOCALMENTE** (mocks/simulados): typecheck/tests/build OK. Cobertura incluye cross-worker denied en report/complete/fail/checkpoint, revocación inmediata, auth expirada, TTL/IDs inválidos, replay, transporte fetch mock con retries, storage/manifest/hash/resume helper.
- **VALIDADO EN SERVICIO REAL**: **NO**. Sin Colab/GPU autorizado conectado, sin control plane desplegado validado, sin transfer cloud real, sin entrenamiento real.

## Separación
1. Plataforma comercial/inferencia AXYRON ATOMIC 2.
2. Inferencia comercial Modal/RunPod (sin cambios funcionales por GPU Bridge).
3. GPU Bridge entrenamiento/experimentos (colas/estados/presupuestos separados).

## Protocolo/seguridad
- Worker HTTPS saliente (diseño) y cliente portable fetch. Sin puertos admin abiertos.
- `axyron.gpu-bridge.v1`: schema, frescura, nonce/request replay, acciones permitidas (`report/checkpoint/complete/fail/cancel` según auth), binding worker+job.
- Auth worker: token emitido una vez, hash persistido, expiración/revocación; admin RBAC.
- Job auth: `job_authorizations` con acciones+TTL+revocación; verificada en report/complete/fail/checkpoint/cancel. Trabajador ajeno no puede modificar jobs.
- No ejecución arbitraria de payload.

## Almacenamiento/transfer
- Interfaz portable `ObjectStore` (swap cloud). Dev adapters: memoria y FS local (solo dev/tests, no autoridad VPS). `uploadWithResume` verifica hash esperado; manifests/parts SHA-256. **Pendiente** adapter cloud real, multipart/resume confirmados, recepción en control plane productivo.

## Colab
- Notebook detecta GPU/VRAM/CUDA/PyTorch, usa env vars autorizadas, hace polling/report autorizado, valida `init=random`, placeholders de checkpoint/integridad/reanudación/reconexión. **No entrena**; **no validado real**.

## Modelo nativo
- `init:"random"` obligatorio; rechaza Qwen/DeepSeek/ATOMIC 1.1 como init. Config reproducible explícita (arquitectura, tokenizer, corpus, batch/grad accum/checkpointing, optimizer, LR, scheduler, steps, checkpoints, eval). **No declarar entrenamiento nativo terminado.**

## Portabilidad / Cloudflare
- VPS actual temporal. Sin rutas/IP/Docker-only en protocolo/capas. Cliente/handlers usan fetch/Web-standard compatibles; sin embargo, componentes Node (SQLite/better-sqlite3, procesos) no deben asumirse ejecutables directamente en Cloudflare Workers completos sin adaptación (D1/Hyperdrive/servicio Node separado). Ver `docs/INFRASTRUCTURE_MIGRATION.md`.
