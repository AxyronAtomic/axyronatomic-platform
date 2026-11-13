# FASE 12 — Análisis de capacidad GPU y memoria (preparación, no medido)

**Modelo/config canónica (intacta):** `configs/training_axyron_first_real_training_v1.json` — `AxyronAtomic-v1.0-APEX-AEE`, preset `first_training_moe`, decoder-only MoE sparse. SHA-256 config registrado en `PHASE12_READINESS_REPORT.json`. **Sin modificaciones de arquitectura/parámetros.**

## Arquitectura canónica
| Parámetro | Valor |
|---|---|
| Capas / d_model | 12 / 512 |
| Heads / KV heads | 8 / 4 |
| d_ff / MLP | 1024 / SwiGLU |
| Vocab / contexto | 8192 / 512 (máx 8192) |
| RoPE/Norm/Emb | RoPE dynamic/16, RMSNorm, embeddings compartidos |
| Expertos | 4 routed + 1 shared, top-2 (activos/token) |
| Parámetros | **108,040,704 total / 70,291,968 activos por token** (conteo exacto de implementación) |
| Precisión / init / seed | BF16, init aleatoria, seed 7 |
| Memoria entrenamiento (plan) | grad checkpointing, batch 1, grad accum 4, streaming |

## Análisis de memoria (TEÓRICO / ESTIMADO vs NO MEDIDO)
> **Distinción obligatoria:** valores **TEÓRICOS** derivados de conteos/dtypes exactos; **ESTIMADOS** son proxies conservadores (no picos medidos); **MEDIDO** = no disponible hasta runtime en hardware aprobado.

| Componente | Clase | Descripción |
|---|---|---|
| Parámetros (BF16) | TEÓRICO | `total_params * 2 bytes` |
| Gradientes (BF16) | TEÓRICO | `total_params * 2 bytes` |
| Estados optimizador (AdamW, fp32 m/v+master proxy) | TEÓRICO/ESTIMADO | `total_params * 8 bytes` (según estimador/trainer) |
| Activaciones | ESTIMADO | proxy dependiente de batch/seq/capas/checkpointing |
| Memoria atención (scores materializados teóricos/estimado) | TEÓRICO/ESTIMADO | cuadrática en materializado; SDPA dispatch no verificado en runtime → estimación conservadora |
| Overhead CUDA/runtime/reserva temporal | ESTIMADO | buffers, allocator, workspace, fragmentación |
| Pico real | **NO MEDIDO** | requiere `allocated/reserved/peak` en GPU real |

**VRAM:** mínima y recomendada **estimadas** calculadas en `phase12_infrastructure_readiness.canonical_memory_analysis()` (márgenes +10%/+30% sobre total estimado) con supuestos declarados (batch 1, accum 4, ckpt on, BF16, seq 512). **No usar como garantía de ajuste**; validar con preflight/medición real. Ejemplo de ajuste vs 16 GiB marcado **simulado/estimado** en reporte.

## Compatibilidad de hardware (preparación)
- **Proveedor exclusivo:** OnlineGPU. Detección/validación preparada: GPUs disponibles, VRAM, CUDA capability, soporte BF16, compatibilidad PyTorch/CUDA, RAM sistema, almacenamiento temporal/persistente, límites/recuperación/métricas (sondas **SIMULATED_NOT_MEASURED** en pruebas/artefactos; medición real pendiente).
- **BF16:** requerido por config canónica; debe verificarse en runtime real (`torch.cuda.is_bf16_supported` y ejecución). **No** fallback silencioso a FP32.
- **Requisitos software/operativos (estimados):** Linux + driver NVIDIA/CUDA compatible con PyTorch, entorno `training/native`, `nvidia-smi`/git/hash, volumen persistente `/mnt/vol`. Candidato provisional (no medido): 1x RTX A4000 16 GB on-demand — sujeto a preflight.

## Integración OnlineGPU preparada
- Planificación de selección/validación en `phase12_infrastructure_readiness.py` (sin API calls, sin provisión/gasto). Flujo operativo futuro: instancia aprobada → preflight medido (VRAM libre real, BF16, disco, `/mnt/vol`) → ejecución solo con autorización expresa y gates.
