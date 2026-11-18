> **HISTORICAL SNAPSHOT — NOT THE CURRENT PROJECT STATUS.** This file describes an earlier delivery state and contains legacy repository/account references. It must not override the current master specification. Use docs/PROJECT_PROGRESS.md for the global project status, ROADMAP.md for complete scope, and docs/PRODUCTION_GATES.md for acceptance. The current model is AXYRONATOMIC-v1.0-APEX-AEE; GPU.ai is the sole first-training provider; GPU spending is authorized up to funds actually available; there is no fixed cumulative USD 25 cap; Hugging Face destination AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE must remain private. Training, evaluation and publication require independent approvals.

# Estado final (entrega técnica, sin despliegue/costes)

## IMPLEMENTADO
- Monorepo SaaS AXYRON ATOMIC (`apps/api`, `apps/web`, `packages/db,shared,payments,gpu-orchestrator`), dominio `https://axyronatomic.com`, rutas previstas.
- Auth: registro/login/logout/me, verificación email y reset password con tokens persistidos/hash (entrega email por proveedor pendiente), rate limit básico login, RBAC user/admin.
- Comercial: planes admin-configurables, suscripciones asignables (admin), créditos con ledger idempotente (grant/reserve/consume/release/refund/adjust), facturas/intentos QvaPay, historial consumo/jobs.
- QvaPay: cliente `/v2` (paths oficiales verificados para info/balance/create_invoice), webhook con HMAC-SHA256 raw body (patrón TopUp verificado), idempotencia, no acreditar por redirect. Falta contrato exacto de firma/campos para webhook de factura merchant y credenciales `app-id/app-secret`.
- GPU: orquestador común Modal+RunPod+dry-run, validación de input/presupuesto, `ALLOW_PAID_GPU_EXECUTION=false` por defecto, reserva/liquidación/liberación de créditos, sin simulación de respuestas.
- Modal scaffold `infra/modal/axyron_atomic_inference.py`: carga base `Qwen/Qwen2.5-7B-Instruct` + LoRA `Korzadi/AXYRON-ATOMIC-2` (vLLM/PEFT analizados), `huggingface-secret` por nombre, scale-to-zero, límites; inferencia/streaming **no validados en runtime real**.
- Cloudflare: `wrangler.toml`/worker entry preparados (sin deploy). Neon/Postgres: pendiente migración productiva (dev usa SQLite local).

## PROBADO (local, sin costes)
- `npm run typecheck` OK.
- `npm run test` OK: 28 tests (API 8, DB 5, GPU orchestrator 6, payments 7, web 1, shared 1).
- `npm run build -w @axyron/web` OK.
- Mocks/fetch stubs usados solo en tests; no presentados como inferencia real.

## VALIDADO EN SERVICIO REAL
- Ninguna integración con coste/tráfico real: no Modal deploy/serve/run, no jobs GPU, no pagos QvaPay reales, no Cloudflare/Neon deploy.

## PENDIENTE DE AUTORIZACIÓN / EXTERNOS
- Credenciales QvaPay `app-id/app-secret` y `QVPAY_WEBHOOK_SECRET`/contrato oficial final de factura-merchant; pruebas en modo oficial autorizado.
- Rotación de credenciales QvaPay expuestas en chat (usuario indicó que rotará).
- Modal: deploy autorizado, validación runtime vLLM+LoRA+SSE, benchmark VRAM/contexto/coste, endpoint protegido.
- RunPod: credenciales/endpoint/presupuesto autorizados.
- Hugging Face/Modal `huggingface-secret` con `HF_TOKEN` válido (no en repo).
- Verificación legal comercial: card AXYRON incompleta + cumplimiento Apache-2.0 base Qwen.
- DNS/deploy `https://axyronatomic.com`, Neon, Cloudflare Pages/Workers/Queues, proveedor email.
