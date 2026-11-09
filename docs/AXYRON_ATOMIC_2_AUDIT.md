# AXYRON ATOMIC 2 — Auditoría técnica (FASE 0, verificada desde HF público)

**Fuente verificada:** `https://huggingface.co/api/models/Korzadi/AXYRON-ATOMIC-2`, árbol de archivos, `adapter_config.json`, `tokenizer_config.json`, `README.md` (model card). **Fecha:** 2026-11-09. **Repo HF:** público (`private:false`, `gated:false`).

## Hallazgos verificables
| Campo | Valor verificado | Notas |
|---|---|---|
| Tipo publicado | **Adaptador LoRA (PEFT)**, `task_type: CAUSAL_LM`, `pipeline_tag: text-generation` | No es un modelo base completo publicado en este repo. |
| Modelo base | `Qwen/Qwen2.5-7B-Instruct` | Base ~7B (clase). Requisitos reales dependen de base + carga/merge del adapter + cuantización + motor. |
| Formato adapter | `safetensors` (`adapter_model.safetensors`) | 161,533,192 bytes (raíz y checkpoint-2). |
| Tamaño repo usado | `usedStorage: 255447514` bytes (~244 MiB) | Incluye checkpoints/optimizer states; **no** incluye pesos completos del base 7B. |
| PEFT | `peft_version 0.21.2`, `r=16`, `lora_alpha=32`, `lora_dropout=0.05`, target modules: `q,k,v,o,gate,up,down_proj` | `inference_mode:true` en adapter_config. |
| Tokenizer | `Qwen2Tokenizer`, `eos/pad <\|im_end\|>`, `model_max_length: 131072` | `model_max_length` es capacidad declarada del tokenizer/config; **contexto efectivo real** depende de base, motor, KV cache, VRAM y configuración de inferencia (no verificado en ejecución). |
| Chat template | Jinja Qwen (`<\|im_start\|>`, tools/tool_call) | Verificado en metadata. |
| Arquitectura densa/MoE | **No determinable solo desde este adapter** | Base Qwen2.5-7B-Instruct es modelo denso en su familia; confirmar en card/config del base. |
| Cuantización publicada | **No hay artefactos GGUF/AWQ/GPTQ publicados en este repo** | Puede aplicarse en serving del base/merge según motor (no verificado). |
| VRAM/requisitos | **No verificados por benchmark aquí** | Estimación responsable: servir base 7B + LoRA es mucho menor que 250B; valores exactos dependen de cuantización, contexto, batch, motor (vLLM/TGI/llama.cpp/transformers). **No asumir.** |
| Licencia/uso comercial | **Model card: “License: More Information Needed”** | También depende de licencia del base `Qwen/Qwen2.5-7B-Instruct`. **Verificar antes de uso comercial/producción.** |
| Meta 250B / 125K | **No coincide con lo publicado actualmente** | Meta futura declarada por el proyecto; no tratar como capacidad existente. |

## Implicaciones para la plataforma
- FASE 9 requiere endpoint privado autorizado que sirva **base Qwen2.5-7B-Instruct + adapter LoRA AXYRON ATOMIC 2** (o merge), con credenciales no expuestas.
- FASE 8: requisitos GPU mucho menores que un 250B; aun así no seleccionar proveedor por precio sin verificar compatibilidad real, VRAM, contexto, arranque y coste.
- No usar ATOMIC 1.1 como profesor/base/corpus. No modificar/entrenar el modelo desde este proyecto.
