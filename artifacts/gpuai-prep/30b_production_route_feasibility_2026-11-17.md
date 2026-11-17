# AXYRON ATOMIC 30B — Ruta completa de producción (factibilidad)

Fecha: 2026-11-17  
Base: `artifacts/gpuai-prep/30b_technical_blockers_resolution_2026-11-17.md`  
Estado: **NO-GO** (falta al menos un requisito crítico: persistencia durable autorizada para checkpoint completo, infraestructura GPU/VRAM/precio compatible ≤USD 25, validación HW FSDP+DCP, compatibilidad on-host validada y control de gasto con garantía efectiva).  
Alcance: investigación y diseño local, sin operaciones con coste, sin instancias/funciones remotas, sin compra/contratación de almacenamiento, sin reducción del modelo 30B, sin modificación de artefactos protegidos (config/tokenizer/corpus/manifiestos/autorizaciones), sin omisión de gates, sin publicación.

## 1. Arquitectura propuesta

**Modelo (inmutable, protegido):** `AxyronAtomic-v1.0-APEX-AEE` / `configs/training_axyron_30b_target_v1.json` — 29,998,454,784 parámetros, decoder-only denso, 64 capas, `d_model=6144`, 48 heads / 8 KV (GQA), `d_ff=20480`, vocab 32.768, ctx train 8192 (máx declarado 125k no validado), RoPE/RMSNorm/SwiGLU, tied embeddings, bf16, grad checkpointing, init aleatoria desde cero.

**Estrategia distribuida (código existente, no validada en HW objetivo):**
- **Entrenamiento:** PyTorch **FSDP `FULL_SHARD`** (ZeRO-3-like: sharding de parámetros, gradientes y estados de optimizador por rank DP) con auto-wrap por bloques transformer, `use_orig_params`, mixed precision bf16 configurable, sin gather completo de estado en rank 0 en modo distribuido. Implementación: `training/native/atomic_native/distributed_train.py:418`, wiring: `training/native/atomic_native/torch_train.py`.
- **Checkpoints:** **DCP sharded** colectivo (todas las ranks) con generaciones inmutables, manifiesto por archivo con SHA-256, commit `latest_verified`, verificación fail-closed, payload de entrenamiento (step/métricas/config/hashes, optimizer/scheduler/scaler/RNG, bundle rank-local, cursor dataset, topología). Implementación: `training/native/atomic_native/dcp_experimental.py`, integración `torch_train.py:826+`. Prohibido full-state gather distribuido.
- **Memoria objetivo (analítica, no medida):** W+G+O 447.012 GiB total; con FSDP `447.012/N` GiB/rank estático. Activaciones dependen críticamente de backend (estimador conservador materializado sdpa inviable; banda eficiente ckpt ~12-60 GiB). Con margen 10% + overhead 10%*(static/pg+act)+2.5 GiB: escenarios mínimos viables analíticos `8×94 GB` (low-12, req 84.9 GiB/GPU), `4×192 GB` (mid-24), `8×192 GB` (high-60) — ver `30b_viability_scenarios.json`.
- **Datos:** streaming desde manifiesto/corpus verificados existentes (`atomic-native`), sin reingesta/modificación.
- **Gates:** fail-closed conservados (`train_cli`/`launch`: 30B requiere estrategia explícita validada por HW; autorización, presupuesto, preventive stop, integridad hash/topología). No omitir.

**No propuesto:** reducción de parámetros/capas/contexto/precisión funcional del modelo 30B, rutas sin DCP sharded, omisión de verificación de integridad o gates, entrenamiento sin autorización.

## 2. Infraestructura concreta (búsqueda de combinación real)

**Fuente:** snapshot de ofertas GPU.ai Instances 2026-11-17 (consulta read-only `/v1/pricing`, sin provisión) en `30b_gpuai_instances_route_diagnosis_2026-11-17.md` y `30b_stack_compatibility_matrix.json`. No se identificaron otras ofertas compatibles dentro de evidencia disponible.

| Oferta (ID) | GPUs×VRAM | USD/h | Disco | CUDA/driver host | VRAM vs 30B (analítico, margen) | Coste ≤USD 25 (1h) | Compat. imagen cu128 (12.8) | Veredicto |
|---|---:|---:|---|---|---|---|---|---|
| 4×H200 NVL (`05d22106d92d`, us-west) | 4×141 GB | 19.14 | 100 GB conf. | 12.4 / 550.54.14 | Insuficiente (low req 152.5, mid/high peor) | Sí (precio base) | **Likely incompatible** (host 12.4 < wheel 12.8) | **No viable** |
| 8×H200 SXM (`4b9a3724d36e`) | 8×141 GB | 31.05 | 27689 GB | 12.4 / 550.54.14 | Low/mid analítico posibles; high no (143.0 req vs 141) | **No** | Likely incompatible | **No viable** |
| 8×A100 80GB (`831a199a48ce`/`210d71d81620`) | 8×80 GB | 11.25 | 9000 GB | 12.4 / 550.54.14 | Insuficiente (low req 84.9) | Sí (precio base) | Likely incompatible | **No viable** |
| 8×B200 (`faaa650d91eb`) | 8×192 GB | 36.00 | 28119 GB | 12.8 / 570.26 | Adecuada para low/mid/high analítico | **No** | Candidato no validado (CUDA cercano) | **No viable por coste** |
| 4×B200 (`8c64a8cf1f0b`) | 4×192 GB | 40.01 | 1430 GB | 12.8 / 570.26 | Mid/high ajustada (167.0/210.6 req; mid cabe, high no) | **No** | Candidato no validado | **No viable** |
| 8×B300 (`b5e66d92f914`) | 8×288 GB | 42.30 | 27704 GB | 12.8 / 570.26 | Adecuada | **No** | Candidato no validado | **No viable por coste** |

**Conclusión infraestructura:** **no existe combinación real verificada** que satisfaga simultáneamente VRAM con margen para 30B, compatibilidad CUDA/driver/NCCL/BF16/torch validada, persistencia durable de ~391 GiB, y coste total demostrablemente ≤USD 25. Las opciones baratas fallan en VRAM/compatibilidad; las adecuadas en VRAM/stack fallan ampliamente en presupuesto.

## 3. Persistencia y recuperación

### 3.1 Hallazgos de persistencia (GPU.ai / local autorizado)

- **GPU.ai Instances (evidencia disponible):** disco local de instancia (algunas ofertas configurable, `disk_gb` en pricing; coste adicional por GB-hora observado en diagnóstico). **No se identifica producto de volumen persistente, snapshot, stop/start con retención de disco, ni almacenamiento de archivos duradero independiente** en la evidencia de Instances/pricing disponible. Terminación implica pérdida de datos locales (`30b_gpuai_instances_route_diagnosis_2026-11-17.md`).
- **Almacenamiento ya disponible y autorizado:** host local con **~143 GB libres** (evidencia 2026-11-17); **no hay S3/R2/otro almacenamiento duradero contratado, autorizado ni con credenciales disponibles** para este fin en el repositorio/evidencia. `PersistentStorage` implementa espejo local verificado y backend S3-compatible (`training/native/atomic_native/persistent_storage.py`), pero su uso remoto requiere endpoint/credenciales/coste no autorizados.
- **No se contrata ni configura almacenamiento adicional.**

### 3.2 Tamaños y viabilidad

| Artefacto | Tamaño (analítico) |
|---|---:|
| Pesos bf16 | 55.876 GiB |
| Optimizador fp32 master+m+v | 335.259 GiB |
| **Resume mínimo (W+O)** | **391.135 GiB** |
| Estado estático completo (W+G+O) | 447.012 GiB / generación |
| Host local libre | 143.0 GiB |

**Resultado:** checkpoint completo resumible **no cabe** en almacenamiento local disponible; no hay destino durable autorizado. Solo pesos-only caben (no reanudable). Retención en disco de instancia es posible condicionalmente pero **no durable** tras terminación/fallo/reclaim.

### 3.3 Recuperación íntegra (capacidad del software, demostración local/simulada)

El formato/código soporta guardar y cargar: `model_state` sharded, `optimizer_state`, `scheduler_state`, `grad_scaler_state` (si aplica), RNG Python/torch/numpy/CUDA (según captura), `rank_snapshot_bundle`, `dataset_state`/cursor streaming, step/métricas/config hashes/tokenizer/corpus refs/topología distribuida, manifiestos y hashes DCP por archivo (`torch_train.py`, `dcp_experimental.py`, `rank_checkpoint_*`).

**Evidencia local/simulada (sin HW GPU real):**
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_torch_train_dcp_minimal.py tests/model-native/test_dcp_experimental_s3.py tests/model-native/test_checkpoint_payload_integrity.py tests/model-native/test_rank_checkpoint_restore_validation.py` → **9 passed, 1 skipped** (esta sesión).
- Pruebas previas registradas en repo incluyen DCP s2-s4, publicación/retención, recuperación, streaming distribuido Gloo/CPU y restauración de snapshots (ver `artifacts/gpuai-prep/30b_prep_progress_update.json`).

**Límite crítico:** **no demostrado** en hardware objetivo multi-GPU CUDA/NCCL con FSDP FULL_SHARD a escala 30B, ni con tamaño real ~391-447 GiB, ni con reanudación tras interrupción/fallo en instancia efímera. Por tanto, la recuperación íntegra end-to-end en producción **no está demostrada**.

## 4. Compatibilidad (imagen/stack objetivo)

- **Imagen actual:** `training/native/Dockerfile` (`nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`, `TORCH_VERSION=2.11.0+cu128`, `TORCH_CUDA_VERSION=12.8`), `training/native/requirements-gpu.txt` (`torch==2.11.0+cu128`).
- **Matriz estática (`30b_stack_compatibility_matrix.json`):**
  - Ofertas H200/A100 (CUDA 12.4, driver 550.54.14): **probable incompatibilidad** con wheel cu128/12.8; requeriría perfil de imagen alternativo cu124/host 12.4 y revalidación completa (reproducibilidad distinta).
  - Ofertas B200/B300 (CUDA 12.8, driver 570.26): **candidatas no validadas** para CUDA base, pero fuera de presupuesto y sin prueba on-host de NCCL/BF16/throughput.
- **Validación obligatoria on-host (no ejecutada):** `nvidia-smi`/driver, `torch.version.cuda`, `torch.cuda.is_available/is_bf16_supported`, `torch.cuda.nccl.version()`, all-reduce NCCL multi-GPU, smoke FSDP+DCP save/load/resume, memoria pico y estabilidad. Sin esto, compatibilidad **no verificada**.

## 5. Procedimiento reproducible para validar FSDP FULL_SHARD + DCP (HW compatible, autorizado, sin ejecutar ahora)

> Solo ejecutar en host GPU.ai compatible, con persistencia durable verificada, presupuesto/control de gasto confirmado, autorizaciones vigentes y gates activos. **No ejecutar en esta sesión.**

1. **Pre-stage (fuera de facturación):** copiar repo + datos protegidos al almacenamiento persistente autorizado; verificar SHA-256; preconstruir wheelhouse/imagen para CUDA/driver del host; confirmar `--checkpoint-backend dcp` y artefactos.
2. **Compatibilidad (minutos):** `nvidia-smi -L/-q`, `python -c` probes (`cuda`, `bf16`, `nccl`, `torch.version.cuda`), NCCL all-reduce 2+ GPUs (`torchrun` smoke), verificación escritura/espacio en destino de checkpoints (debe caber ≥1 generación DCP completa).
3. **Init sharded 30B (o config técnica equivalente validada para la prueba, sin alterar artefactos protegidos):** `torchrun --nproc_per_node=<N>` con `--strategy fsdp`, `--checkpoint-backend dcp`, `--grad-checkpointing`, backend atención eficiente verificado, batch 1, accum ajustado; confirmar que no hay full-state gather y observar memoria por rank.
4. **Save/load/resume íntegro:** ejecutar pasos cortos, forzar checkpoint DCP en frontera segura, terminar proceso, reanudar (`--resume`/auto-resume) con misma topología; verificar continuidad de step, hashes de manifiesto, cursor dataset, scheduler/scaler, RNG (según cobertura), ausencia de divergencia y carga colectiva exitosa.
5. **Interrupción segura/preventive stop:** simular stop en frontera (presupuesto/tiempo) y confirmar checkpoint completo publicado y verificado antes de terminar.
6. **Recuperación ante pérdida de proceso:** restaurar desde última generación `latest_verified` en directorio limpio (misma topología) y reanudar.
7. **Evidencia:** conservar logs rank 0/N, `nvidia-smi` serie, manifiestos DCP, hashes, `stream-plan`/`run_metadata`, tiempos/throughput/memoria pico, código/config hash y resultado pass/fail. Cualquier fallo = NO-GO.

## 6. Presupuesto (USD 25, saldo verificado)

- **Saldo:** USD 25, auto-pay off, `burn_cents_per_hour=0`, spending limit no configurado (evidencia usuario 2026-11-17).
- **Coste mínimo de infraestructura viable 30B (analítica):** configuraciones candidatas requieren flotas tipo 8×141 GB+ o 4/8×192 GB+; precios observados $31.05/h a $42.30/h (o $11.25-$19.14/h en ofertas que no cumplen VRAM/compatibilidad). **No hay configuración viable ≤USD 25** incluso para 1h base, sin contar disco adicional (~391-447 GiB+), egress, boot/setup, ni retries.
- **¿Detención segura garantizada antes de >USD 25?:** **No demostrable.** Controles existentes: preventive stop/budget en código (estimado, rank-0 ledger, fronteras seguras), `auto_terminate_hours`/`max_price_per_hour` en instancia (si se usara), y spending limit API (`monthly/daily`, `enforcement` `stop_running|block_launch|notify_only`, `auto_terminate_hours`) — **no configurado**, CLI sin enforcement/auto-terminate, escritura requiere org-admin+`billing:write`. Riesgos: límite mensual ≠ tope total permanente, metering diferido/granularidad/redondeos, disco/egress, tiempo de provisioning/boot, trabajos en curso durante ventana de parada, fallos de coordinación. **No se puede garantizar coste total ≤USD 25.**

## 7. Bloqueos sin resolver (críticos)

1. **Persistencia durable no autorizada/disponible:** checkpoint completo ~391-447 GiB no cabe localmente ni tiene destino durable identificado/incluido/autorizado en GPU.ai; sin esto no hay reanudación íntegra tras terminación.
2. **Infraestructura no viable en presupuesto:** ninguna oferta verificada combina VRAM+margen, compatibilidad validada y coste total ≤USD 25.
3. **Compatibilidad no validada:** mismatch probable cu128 vs hosts CUDA 12.4 (A/H200) y ausencia de pruebas NCCL/BF16/DCP on-host en candidatos.
4. **FSDP FULL_SHARD+DCP 30B no validado en HW:** sin evidencia real de init/sharding/memoria/throughput/save-load-resume a escala.
5. **Control de gasto sin garantía total:** no existe tope permanente demostrado; spending limit no configurado y límites disponibles no aseguran ≤USD 25 efectivos.

## 8. Pruebas y evidencia

- **Software/checkpoint (local, esta sesión):** `test_torch_train_dcp_minimal.py`, `test_dcp_experimental_s3.py`, `test_checkpoint_payload_integrity.py`, `test_rank_checkpoint_restore_validation.py` → 9 passed, 1 skipped (`PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q ...`).
- **Evidencia previa local/CPU-Gloo:** `30b_prep_progress_update.json` (DCP/distributed/streaming/budget suites reportadas), `30b_distributed_readiness_assessment.json` (checks de código), `test_distributed_streaming.py`, `test_dcp_experimental_s2.py/s4.py`.
- **Análisis/cálculo:** `30b_memory_math.json`, `30b_viability_scenarios.json`, `calc_30b_viability.py`.
- **Persistencia:** `30b_checkpoint_persistence_plan.json`, `persistent_storage.py`.
- **Infra/compatibilidad:** `30b_gpuai_instances_route_diagnosis_2026-11-17.md`, `30b_stack_compatibility_matrix.json`, `gpuai_stack_compat.py`.
- **No evidencia:** ejecución on-host CUDA/NCCL/FSDP+DCP 30B, checkpoint real 391 GiB guardado/transferido/reanudado, almacenamiento durable autorizado en uso, ni control de gasto efectivo verificado.

**Veredicto final:** **NO-GO**. No se encontró una ruta completa de producción demostrada para entrenar y reanudar íntegramente el 30B original sin superar USD 25 con los recursos y garantías actualmente disponibles/autorizados.
