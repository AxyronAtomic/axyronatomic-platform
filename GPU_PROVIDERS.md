# GPU_PROVIDERS

**Estado:** investigación/implementación pendiente (FASE 0/8). No se contrata ni ejecuta GPU.

## Candidatos a evaluar
RunPod Serverless, Modal, otros compatibles. **No seleccionar por precio anunciado sin cumplir requisitos técnicos.**

## Criterios de selección (orquestador)
Precio real por ejecución, VRAM, arquitectura compatible, tamaño del modelo, cuantización, contexto solicitado, memoria KV, arranque, latencia, disponibilidad, región, concurrencia, almacenamiento, rendimiento, coste total estimado.

## AXYRON ATOMIC 2 — requisitos reales
**No verificados** desde este entorno (HF 401). No asumir VRAM/contexto/cuantización. Meta 250B/125K = objetivo futuro.

## Implementación parcial (FASE 8 base)
- `packages/gpu-orchestrator`: selección por compatibilidad/coste estimado; bloquea si no hay proveedor compatible, si faltan créditos reservados, si excede presupuesto operativo, o si `allowPaidExecution=false` (por defecto seguro). Adaptadores reales RunPod/Modal **no configurados** (sin costes/autorización/credenciales). Requisitos reales AXYRON ATOMIC 2 **no verificados**.

## Requisitos verificados (actuales, AXYRON ATOMIC 2)
- Artefacto publicado: **LoRA adapter** sobre `Qwen/Qwen2.5-7B-Instruct` (~161MB adapter). **No 250B.**
- VRAM/contexto/coste reales: **no verificados por benchmark**. Orden de magnitud mucho menor que 250B, pero depende de carga del base 7B + adapter, cuantización, `max_tokens`/KV, motor y concurrencia. Selección solo tras verificación técnica y autorización de coste.

## Modal (alternative, scaffold added)
- Adapter: `packages/gpu-orchestrator/src/adapters/modal.ts` (incompatible until `MODAL_AXYRON_ENDPOINT_BASE_URL` configured; no calls made).
- Service scaffold: `infra/modal/axyron_atomic_inference.py` — **Qwen/Qwen2.5-7B-Instruct + AXYRON ATOMIC 2 LoRA**, vLLM-based, `modal.Secret.from_name("huggingface-secret")`, scale-to-zero, prompt/token limits, inference gate. **Not deployed.**
- RunPod remains supported as alternative (`adapters/runpod.ts`).

## Capa nativa de proveedores (implementada, sin llamadas)

El motor nativo incorpora `training/native/atomic_native/providers.py` y `launch.py`: requisitos de hardware, selección de oferta con precio aportado por el operador, generación de especificaciones RunPod/SSH y comandos reproducibles. **No realiza llamadas API, no lee credenciales y no genera gasto.** La imagen Docker está definida pero **no construida ni verificada**. Ver `docs/gpu-training-prep/GPU_PROVIDER_DEPLOYMENT.md` y `docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md`.
