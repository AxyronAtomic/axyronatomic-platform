# AXYRON ATOMIC GPU BRIDGE

## Estado (Phase 4 security hardening, 2026-11-09)
- **IMPLEMENTADO**: protocolo `axyron.gpu-bridge.v1` con fuente única de tipos/acciones incluyendo `job.cancel`; validación estricta de envelope/IDs/timestamps/acciones; authz por worker+job+acción con TTL, revocación y rechazo de acciones desconocidas/duplicadas; idempotencia durable en DB (`protocol_idempotency`: request/nonce/type/payload hash, estado, respuesta persistida; replay devuelve respuesta original; mismo `requestId` con payload distinto = conflicto); operaciones críticas envueltas en transacciones SQLite dev donde aplica; cliente HTTP portable con HTTPS obligatorio (excepción localhost dev explícita), sin seguir redirects, timeout/reintentos seguros; contratos mock cloud multipart/SHA/manifiesto; notebook Colab alineado al protocolo/cancel/idempotency/HTTPS.
- **PROBADO LOCALMENTE** (mocks/simulación, sin servicios reales): typecheck/tests/build workspace OK. Cobertura incluye `job.cancel`, idempotency replay/conflict, HTTPS/localhost/redirect, acciones desconocidas/duplicadas, rechazo cross-worker/revocado/expirado, multipart mock y checks previos.
- **VALIDADO EN SERVICIO REAL**: **NO**. Sin Colab/GPU real, sin control plane desplegado, sin object storage cloud real, sin PostgreSQL productivo validado, sin entrenamiento real.

## Límites/pending
- SQLite = dev; atomicidad multi-writer productiva/PostgreSQL gestionado **PENDIENTE**. No afirmar atomicidad productiva completa.
- Idempotencia usa DB local/dev; replay store distribuido/TTL/limpieza operativa **PENDIENTE**.
- Object storage cloud real (S3-compatible/otro), multipart/resume/recepción productiva **PENDIENTE**; adapters locales/mock no son productivos.
- Cloudflare: handlers fetch compatibles; `better-sqlite3`/FS/procesos largos no asumidos en Workers. Separar edge + servicio Node/DB gestionada/object storage.
- Modelo nativo `init:"random"` obligatorio; no Qwen/DeepSeek/ATOMIC 1.1 init. **No afirmar entrenamiento terminado.**
