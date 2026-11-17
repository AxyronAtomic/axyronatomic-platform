> **ARCHIVO HISTÓRICO — NO ES EL MODELO OBJETIVO NI UNA DEPENDENCIA ACTUAL.** Este análisis documenta un artefacto anterior llamado AXYRON ATOMIC 2 y no describe AXYRONATOMIC-v1.0-APEX-AEE. No utilizar ese adaptador LoRA, Qwen, sus pesos, tokenizer ni endpoint como base, profesor, corpus, dependencia o sustituto del modelo fundacional propietario. La referencia actual es el modelo propio entrenado desde cero según el Documento Maestro. Este archivo se conserva únicamente como registro histórico y no debe alimentar el progreso actual ni crear bloqueantes para el proyecto.

# AXYRON ATOMIC 2 — Auditoría técnica (FASE 0, verificada desde HF público)

**Fuente verificada:** API/modelo HF, árbol de archivos, `adapter_config.json` (resolve), `tokenizer_config.json`, model card/README. **Fecha verificación:** 2026-11-09. **Repo HF:** `Korzadi/AXYRON-ATOMIC-2`, público (`private:false`, `gated:false`), `sha=03bc98db8a2af26f8a133b5b5d535ab266bef579`, `lastModified=2026-11-08T18:34:36Z`.

## Hallazgos verificables
| Campo | Valor verificado | Notas |
|---|---|---|
| Tipo publicado | **Adaptador LoRA (PEFT)**, `library_name: peft`, `task_type: CAUSAL_LM`, `pipeline_tag: text-generation` | No es modelo base completo ni pesos completos independientes en este repo. |
| Arquitectura/modelo base | **`Qwen/Qwen2.5-7B-Instruct`** (`base_model_name_or_path`, tags/card) | Clase ~7B. No es 250B ni entrenado desde cero según evidencia publicada. |
| Adapter config | `peft_type=LORA`, `peft_version=0.21.2`, `r=16`, `lora_alpha=32`, `lora_dropout=0.05`, `bias=none`, `target_modules=[down_proj,up_proj,v_proj,gate_proj,o_proj,q_proj,k_proj]`, `inference_mode=true` | Verificado desde `adapter_config.json`. |
| Formato/tamaño | `adapter_model.safetensors` **161,533,192 B** (raíz y checkpoint-2); `usedStorage` repo ~244 MiB | Incluye checkpoints/optimizer/trainer states; **no** incluye pesos completos base 7B. |
| Tokenizer | `Qwen2Tokenizer`, `eos/pad=<\|im_end\|>`, `model_max_length=131072`, chat template Qwen con tools | `model_max_length` es **capacidad declarada**; contexto efectivo/validado depende de base, motor, KV cache, VRAM, batch y config runtime — **no validado en ejecución aquí**. |
| Compatibilidad Transformers/PEFT | **Compatible por diseño** (PEFT LoRA + Transformers Qwen2/CAUSAL_LM) | Compatibilidad real depende de versiones pinned y artefactos; no validada en ejecución sin despliegue autorizado. |
| Compatibilidad vLLM+LoRA | **Técnicamente plausible** para Qwen2 base + LoRA (familia soportada por vLLM en general) | **No validada** en esta plataforma/versión/GPU. Flags/paths/streaming LoRA deben probarse con autorización. |
| Cuantización publicada | **Ninguna** (sin GGUF/AWQ/GPTQ en repo) | Cuantización posible en serving del base, no verificada. |
| VRAM/requisitos reales | **No verificados por benchmark** | Base 7B+LoRA es mucho menor que 250B; valor exacto depende de cuantización, `max_model_len`, KV cache, batch, motor y GPU. **No asumir.** |
| Licencias | Card AXYRON: **“License: More Information Needed”**. Base `Qwen/Qwen2.5-7B-Instruct`: **Apache-2.0** (HF card base) | **Bloqueo legal/comercial a verificar** antes de producción: términos del adaptador AXYRON + cumplimiento licencia base Apache-2.0. |
| Meta 250B / 125K | **No demostrada por artefactos publicados** | Meta futura; no presentar como capacidad existente. |

## Implicaciones
- Carga correcta: **modelo base `Qwen/Qwen2.5-7B-Instruct` + adaptador LoRA `Korzadi/AXYRON-ATOMIC-2`** (o merge equivalente), token HF vía secreto Modal `huggingface-secret` (`HF_TOKEN` esperado por hub/transformers), **nunca impreso**.
- No usar Stable Diffusion, no usar ATOMIC 1.1 como base/profesor/corpus. Pesos/modelo no expuestos al navegador.
