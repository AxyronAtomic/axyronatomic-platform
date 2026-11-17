# Resolución técnica de bloqueos 30B (local, sin gasto) — AXYRON ATOMIC

Fecha: 2026-11-17  
Estado: **NO-GO para provisión/gasto/entrenamiento real** (ruta completa no viable técnicamente + económicamente segura con evidencia actual).  
Alcance: trabajo local en repositorio, verificación CPU/Gloo/simulación, generación de artefactos de evidencia. **Sin instancias, sin ejecución remota, sin gasto, sin compra de almacenamiento, sin reducción del modelo 30B, sin omisión de gates, sin publicación de pesos/checkpoints. Artefactos protegidos (config 30B, tokenizer, corpus/manifiestos, autorizaciones) no modificados.**

## Resumen ejecutivo

| Bloqueo | Estado técnico local | Evidencia | ¿Desbloquea entrenamiento real? |
|---|---|---|---|
| 1. Estrategia FSDP/ZeRO-3 compatible con 30B | **Implementada en código (FSDP FULL_SHARD + DCP sharded), parcialmente verificada en CPU/Gloo; NO validada en HW CUDA/NCCL multi-GPU** | `distributed_train.py` (FULL_SHARD, sin gather rank0 distribuido), `dcp_experimental.py`, `torch_train.py` (save/load colectivo DCP), tests DCP/s2-s4/minimal pasan localmente; CLI/launch mantienen fail-closed para 30B sin evidencia HW | **No** |
| 2. Memoria por GPU y configuración viable | **Calculada/corregida analíticamente con márgenes; viable solo bajo supuestos de atención eficiente y flota grande (no en ofertas ≤USD 25)** | `scripts/gpuai_prep/calc_30b_viability.py`, `30b_memory_math.json`, `30b_viability_scenarios.json` | **No** (HW/coste no compatible) |
| 3. Persistencia/recuperación checkpoint ~391 GiB | **Parcialmente resoluble: DCP sharded+hash/retención implementado; durable full-resume imposible sin almacenamiento adicional autorizado** | `dcp_experimental.py`, `persistent_storage.py`, `30b_checkpoint_persistence_plan.json`, pruebas simuladas previas en repo | **No** para resume durable post-terminación |
| 4. Compatibilidad CUDA/drivers/NCCL/BF16/PyTorch vs GPU.ai | **Analizada y materializada como matriz/perfiles alternativos de imagen; NO validada on-host** | `30b_stack_compatibility_matrix.json`, `scripts/gpuai_prep/gpuai_stack_compat.py`, pins actuales (`cu128`, CUDA 12.9.1 base, torch 2.11.0+cu128) | **No** |

Conclusión: **NO-GO mantenido**. La ruta completa no es técnicamente viable y económicamente segura hoy: VRAM/coste de flota adecuada excede USD 25, no hay persistencia durable de ~391 GiB sin storage extra, stack CUDA/driver de ofertas accesibles no coincide con imagen cu128, y FSDP/DCP 30B no está validado en hardware real.

## 1) Estrategia FSDP/ZeRO-3 compatible con arquitectura 30B existente

**Arquitectura (inmutable):** dense decoder-only 29,998,454,784 params, 64 capas, d_model 6144, 48/8 GQA, d_ff 20480, vocab 32768, ctx 8192, RoPE/RMSNorm/SwiGLU, tied embeddings, bf16, grad checkpointing, init random (`configs/training_axyron_30b_target_v1.json`).

**Diseño seleccionado (compatible y escalable en código):** PyTorch **FSDP FULL_SHARD** (ZeRO-3-like: shard parámetros, gradientes y estados de optimizador por rank DP) + **DCP sharded checkpoints** (sin `all_gather` completo a rank 0). Evita el fallo de memoria de la ruta legacy full-state gather.

- `training/native/atomic_native/distributed_train.py`: `_wrap_fsdp` aplica `ShardingStrategy.FULL_SHARD`, auto-wrap por bloques transformer, `use_orig_params`, mixed precision configurable; guards prohíben gather completo en modo distribuido (`fsdp_full_state_gather_forbidden_in_distributed_mode_use_dcp_sharded_checkpoint`).
- `training/native/atomic_native/torch_train.py`: `save/load` exigen/rutean DCP para FSDP distribuido (`fsdp_requires_dcp_checkpoint_for_sharded_distributed_save`), guardan estado sharded modelo+optimizador+scheduler/scaler/RNG/cursor dataset/topología; resolución/verificación de generaciones DCP con manifiestos y hashes.
- `training/native/atomic_native/dcp_experimental.py`: publicación por generaciones inmutables, manifiesto por archivo SHA-256, commit de latest verificado, verificación y lectura fail-closed.
- ZeRO-3 vía DeepSpeed: hooks/config presentes pero **runtime no integrado/validado** en este entorno; no se usa como evidencia de viabilidad 30B.

**Verificación local (sin GPU):** `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_torch_train_dcp_minimal.py tests/model-native/test_dcp_experimental_s2.py tests/model-native/test_dcp_experimental_s3.py` → **5 passed, 1 skipped, 1 warning**. Artefactos de readiness: `artifacts/gpuai-prep/30b_distributed_readiness_assessment.json` (checks de código OK).

**Límites/gates (conservados):** `train_cli` mantiene fail-closed para perfil 30B compuesto sin estrategia explícita validada por hardware (`distributed_strategy_not_runtime_validated` / `distributed_strategy_runtime_mismatch` para `fsdp` vs planificación zero3 no probada en HW). Esto es correcto: la implementación no equivale a validación CUDA/NCCL/FSDP/DCP a escala 30B.

**Pendiente HW:** init FSDP sharded 30B real, memoria pico/fragmentación, NCCL collectives, throughput, DCP save/load/resume/interrupción con ~391-447 GiB, estabilidad multi-nodo si aplica.

## 2) Cálculo de memoria por GPU corregido y configuración viable (analítica)

**Componentes estáticos (exactos, 29,998,454,784 params):**
- Pesos bf16: 55.876 GiB
- Gradientes bf16: 55.876 GiB
- Optimizador AdamW fp32 master+m+v (12 B/param): 335.259 GiB
- **Total W+G+O: 447.012 GiB** (resume state W+O: 391.135 GiB; weights-only: 55.876 GiB)

**Con FSDP/ZeRO-3 FULL_SHARD** W,G,O se reparten entre `N` ranks DP: `447.012/N` GiB/rank estático.

**Activaciones + buffers + comunicaciones (dependen de kernel):**
- Estimador conservador del repo (`sdpa` materializado, S×S): ~609 GiB activaciones/GPU (ref) → inviable incluso sharded (`resource_estimate` con `attention_backend=sdpa` no verificado como eficiente).
- Banda eficiente con gradient checkpointing y atención no materializada (flash/mem-efficient), analítica: ~12–60 GiB activaciones.
- Overhead modelado: `10%*(estático_por_gpu + activaciones) + 2.5 GiB` (buffers/comms/runtime).
- Margen de seguridad: `+10%`.

**Resultados (`scripts/gpuai_prep/calc_30b_viability.py`, `30b_viability_scenarios.json`):**

| Supuesto activaciones | Ejemplo mínimo viable (analítico, con margen) | 16×80 GB req/GPU | 32×80 GB req/GPU |
|---|---:|---:|---:|
| eficiente+ckpt bajo 12 GiB | 8×94 GB → 84.9 GiB | 45.1 | 29.6 |
| eficiente+ckpt medio 24 GiB | 4×192 GB → 167.0 GiB | 59.1 | 43.8 |
| eficiente+ckpt alto 60 GiB | 8×192 GB → 143.0 GiB | 98.7 | 63.6 |
| conservador/materializado (repo ref) | ninguno | no cabe | no cabe |

**Configuración técnicamente candidata (solo si kernel eficiente confirmado en HW):** ≥16×80 GB (preferible 32×80 GB) o ≥8×141 GB para casos bajos-medios, FSDP FULL_SHARD + DCP, bf16, grad checkpointing, backend atención eficiente verificado, batch micro 1 + grad accum, ctx 8192, interconexión rápida, disco instancia suficiente para staging DCP.

**Realidad vs oferta GPU.ai/coste:** 4×141 GB ($19.14/h) no cabe con margen (req ~152.5 GiB/GPU en low-12); 8×141 GB ($31.05/h) cabe low/mid analítico pero excede USD 25/h y high no cabe; 8×80 GB ($11.25/h) no cabe con margen; 4/8×192+GB cuestan $36-42.30/h. **Ninguna oferta verificada cumple VRAM+margen+coste≤USD 25+gate+persistencia.**

## 3) Persistencia y recuperación de checkpoints (~391 GiB)

**Tamaños:**
- Estado resumible mínimo (W+O, sin grads): **391.135 GiB**
- Estado completo estático: **447.012 GiB** por generación (DCP puede añadir overhead/metadata)
- Pesos-only bf16: **55.876 GiB**
- Restricción local: disco libre host ~143 GB; sin S3/R2/volumen/snapshot comprado/autorizado. Instances sin snapshot/stop-start/volumen durable documentado.

**Capacidades implementadas (código):** DCP sharded por generaciones con `dcp_experimental_manifest.json` y hashes por archivo, commit `latest_verified`, verificación fail-closed, retención cooperativa (`keep_last_complete`), `PersistentStorage` con espejo local verificado y backend S3 compatible (interfaz; endpoint/credenciales/coste reales no contratados ni usados). Sin gather rank0 en ruta FSDP distribuida.

**Opciones sin contratar almacenamiento adicional (`30b_checkpoint_persistence_plan.json`):**

| Opción | Resume durable tras terminar instancia | Viable sin storage extra | Notas |
|---|---|---|---|
| Export/pesos-only (~56 GiB) transferidos al host | **No** (pierde optimizador/estado de entrenamiento) | **Parcial** (cabe en 143 GB, requiere tiempo/egress y verificación) | Útil para conservar pesos, no para reanudar entrenamiento |
| DCP completo (~391-447+ GiB) al host local | Sí (si completo y verificado) | **No** | Excede capacidad local |
| DCP en disco de instancia con retención agresiva | **Solo mientras la instancia vive** | Condicional (disco billable, sin fallo/terminación) | No sobrevive terminate/reclaim |
| Sync incremental completo a destino insuficiente | No fiable | **No** | Conjunto incompleto no resumible |

**Conclusión:** la recuperación **resumible y durable** del checkpoint 30B no está resuelta bajo las restricciones actuales (no storage adicional). Se requiere destino durable verificado ≥ capacidad de al menos 1-2 generaciones DCP con margen antes de un run real.

## 4) Compatibilidad CUDA, drivers, NCCL, BF16 y PyTorch (GPU.ai)

**Imagen/pins actuales (repositorio):** `training/native/Dockerfile` base `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`, `TORCH_VERSION=2.11.0+cu128`, `TORCH_CUDA_VERSION=12.8`; `requirements-gpu.txt` instala `torch==2.11.0+cu128` desde índice cu128.

**Ofertas live observadas 2026-11-17 (`30b_stack_compatibility_matrix.json`, read-only pricing):**
- H200 NVL/SXM, A100 80GB: **CUDA 12.4 / driver min 550.54.14** → mismatch con wheel/pin cu128 (CUDA 12.8). Riesgo de incompatibilidad; posible necesidad de imagen alternativa cu124 compatible con driver 550/CUDA 12.4 (requiere rebuild y revalidación completa del stack).
- B200/B300: **CUDA 12.8 / driver min 570.26** → más cercanos a pin cu128/12.8, pero coste $36-42.30/h (>USD 25) y no validados.
- NCCL/BF16: dependen de combinación real driver+CUDA+torch+NCCL+GPU; **no verificables sin ejecución on-host**. BF16 soportado en A100/H200/B-series en general, pero la validación es obligatoria en instancia concreta.

**Mitigación técnica preparada (sin aplicar a HW):** matriz de compatibilidad y perfiles de imagen separados por familia CUDA host (12.4 vs 12.8) deben usarse para build/select previo a cualquier sesión billable; cualquier cambio de wheel/CUDA altera reproducibilidad y exige smoke de `torch.cuda`, `bf16`, NCCL all-reduce, DCP y throughput.

## 5) Autenticación y control de gasto (estado)

- Auth por API Key verificada en sesión del usuario (2026-11-17): saldo **USD 25**, `burn_cents_per_hour=0`, auto-pay off. **Spending limit no configurado** (`not found`).
- Esquema/semántica verificados (SDK 0.4.4): `monthly_limit_dollars`/`daily_limit_dollars` (omit/0/>0), `enforcement` (`stop_running|block_launch|notify_only`), `auto_terminate_hours`; lectura `billing:read`, escritura `billing:write`+org-admin. CLI no expone enforcement/auto-terminate.
- **No existe garantía demostrable de tope efectivo total USD 25** (límite mensual por ciclo, no cap vitalicio; metering/granularidad/retrasos/egress/disco/redondeos). No configurado ni modificado.
- Acceso OpenCode: reutilizar shell autenticada del usuario o credenciales CLI ya presentes (`~/.config/gpu/credentials.json`) sin leer/imprimir/persistir secretos; no nuevo login por el agente.

## 6) Validación local ejecutada (sin gasto)

- `pytest -q tests/model-native/test_torch_train_dcp_minimal.py tests/model-native/test_dcp_experimental_s2.py tests/model-native/test_dcp_experimental_s3.py` (venv `/tmp/venv-torch`, `PYTHONPATH=training/native`) → **5 passed, 1 skipped, 1 warning**.
- `pytest -q tests/model-native/test_preflight_gates.py tests/model-native/test_gpu_prep_hardening_modules.py tests/model-native/test_gpuai_provider_policy.py` → **19 passed**.
- Generación de artefactos: `30b_viability_scenarios.json` (actualizado), `30b_stack_compatibility_matrix.json`, `30b_checkpoint_persistence_plan.json`, `30b_distributed_readiness_assessment.json`.

## 7) Criterio de salida de NO-GO (ruta completa)

Requiere simultáneamente: (a) oferta HW con VRAM/margen y coste total acotado y autorizado, (b) stack driver/CUDA/NCCL/BF16/torch validado on-host para imagen seleccionada, (c) FSDP FULL_SHARD+DCP 30B validado end-to-end (init, step, save, load, resume, interrupción, throughput) con evidencia, (d) persistencia durable verificada para checkpoints de resume (~391 GiB+) o decisión aceptada y autorizada de pérdida de reanudación, (e) spending limit/enforcement configurado y leído de vuelta con permisos y entendimiento de no-garantía de tope total, (f) autorizaciones explícitas de provisión/gasto/entrenamiento. **Hoy: no satisfecho → NO-GO.**
