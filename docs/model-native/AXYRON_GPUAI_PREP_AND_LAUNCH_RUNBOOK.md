# AXYRON — Runbook definitivo de preparación y lanzamiento (GPU.ai)

**Estado:** PREPARACIÓN LOCAL COMPLETADA PARCIALMENTE. **NO-GO** para provisión/gasto/entrenamiento real. **No autoriza** entrenamiento, evaluación, publicación, alquiler GPU.ai ni gasto.  
**Proveedor exclusivo:** GPU.ai. **Saldo verificado (2026-11-17, sesión autenticada del usuario):** USD 25 (`burn_cents_per_hour=0`, auto-pay off). **Spending limit:** no configurado (ver control de gasto). **Presupuesto/techo global GPU:** 25 USD (no implica autorización, viabilidad ni tope total garantizado).  
**Objetivo:** que el tiempo facturable en GPU.ai se dedique solo a operaciones que requieren GPU (validación HW/runtime real, compatibilidad CUDA/NCCL/BF16 en host, smokes distribuidos/DCP y, si autorizado y viable, ejecución).

## 1) Artefactos protegidos (NO modificados)
- Config 30B: `configs/training_axyron_30b_target_v1.json` (sha256 `93b28f8…`, 29,998,454,784 params, dense, `init=random`, bf16, grad_ckpt, ctx 8192, planificación `fsdp_zero3_multi_gpu_multi_node`, `execution_authorization.authorized=false`, `training_execution_blocked=true`).
- Config referencia/plan real `first_training_moe`: `configs/training_axyron_first_real_training_v1.json` (sha256 `d56d2c…`, gates/authorizations no vigentes).
- Tokenizer (existente, train-split-only, no reconstruir): `data/domain/production_vocab/axyron_byte_bpe_32768.json` (`atomic-byte-bpe-v1`, 32768, sha256 `1bc2b94…`, sidecar/registro presentes) — `tokenizer_cli verify` **PASS**. **Linaje:** el sidecar registra `manifest_sha256=59aea08…` y `train_split_sha256=9fcfdade…` (9.252 documentos), mientras el corpus/manifest actual es `04ae1ece…` / `eb0450e4…` (22.251 documentos). El tokenizer es válido y train-only, pero su procedencia es histórica; **no reconstruir sin autorización** y tratar el desajuste como WARN/UNVERIFIED, no como PASS de linaje actual.
- Corpus/manifest aprobados (no reingestar/modificar): `data/domain/approved/manifest/manifest.json` (`atomic-compact-corpus-manifest-v2`, sha256 `0fdb03…`, counts cleaned/input 22251, train 19276, val 1829, test 1146) — `dataset_cli verify` **PASS** (progresivo, hash verificado). Corpus `data/domain/approved/axyron_domain_corpus.jsonl` presente.

## 2) Entorno reproducible (versiones fijadas / hashes)
- **Host prep verificado:** Python 3.12.3, pytest 7.4.4 disponible; torch no instalado en host base (CPU). venv de pruebas: `/tmp/venv-torch` (solo evidencia local).
- **Pins GPU (instalación target, NO ejecutar en tiempo facturable):** `training/native/requirements-gpu.txt` → `--index-url https://download.pytorch.org/whl/cu128`, `torch==2.11.0+cu128` (índice cu128 verificado hasta 2.11.0; **re-verificar instalabilidad en imagen/driver GPU.ai**), `--extra-index-url pypi`, `cryptography>=42,<47` (rango, no pin exacto). Base Docker `training/native/Dockerfile`: `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`, `TORCH_CUDA_VERSION=12.8`, `numpy==2.2.6`.
- **Deps CPU/engine:** `training/native/requirements-optional.txt` (`numpy`, `torch` genérico) — genérico para CI; **no lo usa** `init_gpuai_env.sh`, que instala el lock GPU.
- **Lock/huellas:** `scripts/gpuai_prep/requirements-gpu.lock.txt` (torch/numpy/pytest; `cryptography` sigue como rango). **No es un lock completo de hashes**: los hashes de wheel son plataforma/Python/ABI-dependientes (linux_x86_64, cp312, cu128) y deben generarse/añadirse en host objetivo idéntico antes de la ventana facturable:
  - `python -m pip download -r scripts/gpuai_prep/requirements-gpu.lock.txt -d /mnt/vol/wheelhouse/gpu`
  - Para `--require-hashes`, usar un requirements con `name==version --hash=sha256:...` (p.ej. `pip-compile --generate-hashes`); **la salida de `pip hash` por sí sola no es instalable**.
  - `init_gpuai_env.sh --hashes <archivo>` instala con `--require-hashes`; sin hashes, el lock queda como instalación no hash-locked y debe registrarse como limitación.
- **Requisito bloqueante:** validar en instancia GPU.ai real driver NVIDIA ↔ CUDA runtime/toolkit ↔ `torch.version.cuda` ↔ NCCL ↔ BF16 y consistencia con wheel `cu128`. Si no coincide: STOP.

## 3) Comandos únicos (inicialización y verificación)

**Inicialización (target GPU.ai, ANTES de tiempo facturable; sin training, sin provisionar, sin tocar datos protegidos):**
```bash
cd <REPO_ROOT>  # repo+datos copiados y verificados en /mnt/vol
bash scripts/gpuai_prep/init_gpuai_env.sh --venv /mnt/vol/venv-axyron --wheelhouse /mnt/vol/wheelhouse/gpu --repo <REPO_ROOT>
```
`--wheelhouse` evita descargas en ventana billable. El script ahora **rechaza instalar sin wheelhouse** salvo `--allow-online` explícito; falla ante cualquier error de instalación/`pytest` (ya no usa `|| true`) y no instala `requirements-optional.txt` genérico. Con hashes: `--hashes <requirements-con-hashes>`. Si el wheelhouse/lock no tiene hashes, el resultado debe declararse **NO_HASH_LOCKED**, no reproducible completo.

**Verificación (read-only, segura en CPU/local o host GPU; genera evidencia):**
```bash
cd <REPO_ROOT>
export PYTHONPATH="$PWD/training/native${PYTHONPATH:+:$PYTHONPATH}"
bash scripts/gpuai_prep/verify_gpuai_env.sh --out artifacts/gpuai-prep-verify
# estricto (falla si algún FAIL; WARN CUDA ausente es esperado en CPU): --strict
```

**Comprobaciones rápidas en sesión GPU autorizada (segundos-minutos, sin training):**
```bash
bash scripts/gpuai_prep/gpu_quick_checks.sh   # OUT=/mnt/vol/..., nvidia-smi, torch cuda/bf16/nccl, NCCL smoke si >=2 GPUs
```

**Reporte de preparación basado en evidencia:**
```bash
PYTHONPATH=training/native python3 scripts/gpuai_prep/generate_prep_report.py --out artifacts/gpuai-prep-report.json
```

## 4) Infraestructura/preparación GPU.ai (automatizada donde es seguro)
- **Scripts:** `scripts/gpuai_prep/init_gpuai_env.sh`, `verify_gpuai_env.sh`, `gpu_quick_checks.sh`, `generate_prep_report.py`, `README.md`.
- **Worker/container (existente, no ejecutar sin autorización/grant):** `training/native/Dockerfile`, `docker/entrypoint.sh`, `docker/compose.training-worker.yml` (aislado, `network_mode:none`, inputs ro, signed-grant, caps), `deploy/systemd/*example*`, `atomic_native.training_worker` (verificación grant Ed25519 + hashes + scope + budget/runtime caps).
- **Detección HW/capacidades (CLI reales):** `python -m atomic_native.hardware_cli`, `python -m atomic_native.distributed_cli` (evidencian CUDA/BF16/NCCL/devices/backends; reportan estados NOT_VERIFIED donde aplica).
- **Pre-stage fuera de facturación:** wheelhouse + hashes, imagen Docker revisada/precargada, copia repo+datos protegidos a `/mnt/vol` y `sha256sum` post-transfer, `init+verify` antes de iniciar reloj billable.

## 5) Optimización/configuración entrenamiento 30B (análisis, no ejecutado)
- **Arquitectura (implementada/config):** decoder-only denso, RoPE (dynamic scaling), RMSNorm, SwiGLU, GQA, tied embeddings, 64 capas, d_model 6144, 48 heads/8 kv, d_ff 20480, vocab 32768, train ctx 8192 (max declarado 125k no validado), `init=random`, seed 42.
- **Entrenamiento (plan):** bf16, grad_checkpointing=true, streaming, AdamW (fp32 master+moments), scheduler cosine/warmup, batch/grad_accum/checkpointing según config; hiperparámetros **NOT_TUNED_PLANNING_DEFAULTS**.
- **Distribuido (crítico):** estrategia declarada `fsdp_zero3_multi_gpu_multi_node` = **planificación, NO runtime validado**. `train_cli`/`launch` **fail-closed** para perfiles compuestos sin `--strategy` explícita validada por hardware; FSDP no equivale a ZeRO-3 sharded validado para este perfil. FSDP legacy/full-gather concentra estado en rank0 (no escalable 30B); DCP/sharded experimental no productivo/validado end-to-end a escala 30B. ZeRO requiere DeepSpeed runtime no validado; TP/PP/combos DP/TP/PP/FSDP/ZeRO/DCP **no demostrados** en CUDA/NCCL multi-GPU/multi-nodo. **No lanzar 30B sin evidencia HW real.**
- **Memoria (estimación teórica, no pico medido):** ~447 GiB estático (55.88 pesos + 55.88 grads + 335.26 opt, AdamW fp32) + activaciones/buffers; estimador conservador fsdp/bf16/ckpt ctx8k sugiere **~921 GiB/GPU requeridos con margen incluso a 8x80GB** (y no baja a <80GB al escalar GPUs) ⇒ **configuración 30B densa NO viable en HW típico 80GB sin particionado/implementación validada adicional**. Requiere rediseño/validación de sharding real o hardware mayor antes de cualquier intento.
- **Checkpoints:** `torch_train`/DCP incluyen model/optimizer/scheduler/scaler/step/métricas/hashes/RNG/dataset cursors/lineage/topología según backend; gradientes no se persisten entre pasos. Resume convencional ~391 GiB teóricos (W+O) + metadata; pesos-only ~56 GiB. Frecuencia/rotación y espacio en volumen persistente deben planificarse (varios TB con holgura). Recovery drill obligatorio en GPU real.

## 6) Datos (pipeline preparado, sin cambios)
- Verificados en solo lectura: manifest compacto v2, splits aislados hash-verificados, tokenizer 32768 train-only registrado. **No se reingiere, no se modifican fuentes/tokenizer/vocab/snapshots/manifiestos.** Sin fuentes nuevas.

## 7) Pruebas sin GPU / evidencia CPU (comprobado)
- **Suite histórica chunked (evidencia persistente):** `artifacts/gpuai-prep-logs/pytest-model-native-chunked-summary-20261116.txt` → **741 passed, 3 skipped, 927 subtests, 0 failed (744), EXIT=0 por tramo**. Monolítico se estancó ~62% en este entorno (no falla funcional observada).
- **Re-ejecución focalizada esta sesión (CPU, `/tmp/venv-torch`, PYTHONPATH=training/native):** 14 módulos (tokenizer/corpus gates, launch/preflight/first_training_preflight, checkpoint payload/generation/artifact-path/legacy, rank schema/restore, DCP recovery+experimental s2, distributed streaming gloo) → **91 passed, 6 warnings, 186 subtests en 40.47s**. Cubre pipeline/serialización/checkpoints/config/guards y simulaciones de recuperación/distribuido CPU/Gloo. (Tests que importan torch fallan en host sin torch; cubiertos en venv.)
- **Verificación operativa local:** `scripts/gpuai_prep/verify_gpuai_env.sh` → PASS integridad/hashes pinned (`protected_artifacts.sha256`), gates 30B bloqueados, dataset/tokenizer verify, hardware/distributed CLIs, train_cli 30B guard fail-closed, 1B dry-run CPU; WARN CUDA ausente (esperado CPU) y WARN de linaje histórico del tokenizer. Los checks de config/dataset/tokenizer ya no están enmascarados por `|| true`; un FAIL real termina con `--strict`. Evidencia: `artifacts/gpuai-prep-verify/`, `artifacts/gpuai-prep-report.json`.

## 8) Reducción de coste y plan de ejecución (minimizar tiempo facturable)
- **Gratis/pre-GPU (fuera de reloj):** pre-stage wheelhouse+hashes e imagen Docker; copiar repo+datos a volumen persistente y verificar SHA-256; `init_gpuai_env.sh --wheelhouse`; `verify_gpuai_env.sh`; revisar autorizaciones/gates; confirmar oferta/precio/disponibilidad/capacidad HW (catálogo dinámico) y compatibilidad stack; preparar comandos exactos y logging.
- **Una sola vez por instancia/provisión (en GPU, solo si autorizado):** `gpu_quick_checks.sh` (CUDA/BF16/NCCL/VRAM/nvidia-smi), compatibilidad driver↔CUDA↔torch↔NCCL, NCCL all-reduce >=2 GPUs, smoke DCP save/load/resume distribuido con config autorizada, baseline VRAM/throughput/I-O (sin training real). Repetir solo si cambia imagen/driver/host.
- **Obligatorio en cada sesión billable:** confirmar gates/autorización vigente y budget; `sha256sum` artefactos montados; visibilidad CUDA/NCCL + VRAM libre; escritura/espacio en `/mnt/vol` y ruta checkpoints; arranque logging/monitoreo; parada/terminación verificada al cerrar.
- **Nunca en tiempo facturable:** instalar deps sin wheelhouse, compilar kernels, descargar corpus/modelos, reconstruir tokenizer/manifiestos, depurar entorno evitable, ni explorar sin plan.
- **Control de gasto (actualizado 2026-11-17):** autenticación y saldo verificados en sesión del usuario (USD 25, `burn_cents_per_hour=0`, auto-pay off). `gpu spend-limit -o json` devolvió **not found**: sin límite configurado. API/SDK (`gpuai-sdk` 0.4.4) expone `GET/UPDATE /billing/spending-limit` con `monthly_limit_dollars` (req, min 1), `daily_limit_dollars` (omit=sin cambio, 0=limpiar, >0=establecer), `enforcement` (`stop_running|block_launch|notify_only`), `auto_terminate_hours`; lectura requiere `billing:read`, escritura `billing:write` + org-admin. El CLI solo expone `--monthly/--daily`. **No configurado/modificado.** Un límite mensual/diario no es tope total permanente y no garantiza efectivamente ≤USD 25 por gasto previo/diferido, metering, granularidad, redondeos, egress/disco o semántica del proveedor. En create usar `max_price_per_hour`+`viewed_price_per_hour`+`auto_terminate_hours` y `DELETE`+verificación solo si está autorizado; aun así no garantiza coste máximo fino. Diagnóstico: `artifacts/gpuai-prep/30b_gpuai_instances_route_diagnosis_2026-11-17.md`.

## 9) Pendiente exacto (bloqueantes hasta evidencia real)
1. **Autorizaciones explícitas independientes:** provisión/acceso GPU.ai, gasto/presupuesto, inicio entrenamiento, evaluación, publicación (hoy no vigentes; 30B blocked). Sin estas: STOP.
2. **Control de gasto verificable:** spending limit configurado/leído de vuelta con enforcement adecuado (API/SDK, permisos org-admin+`billing:write`) y aceptación explícita de que no garantiza tope total permanente USD 25; sin esto no ejecutar acciones pagadas.
3. **Stack en host GPU.ai:** compatibilidad real driver/CUDA/NCCL/BF16 y wheel torch cu128 (o ajuste de pin solo si se valida) — no comprobado.
4. **Validación HW/runtime:** CUDA/NCCL multi-GPU/multi-nodo, BF16 kernels, throughput/VRAM pico, estabilidad, I-O persistente.
5. **Distribuido 30B viable:** estrategia sharded real (no full-gather rank0), DCP sharded productivo, save/load/resume y recovery drill end-to-end; TP/PP/ZeRO/combos según evidencia. Hoy **no demostrado**.
6. **Persistencia checkpoint:** destino durable para ~391 GiB (reanudación) verificado; sin volumen/snapshot/stop-start documentado en Instances.
7. **Métricas:** tokens/s, step time, comm overhead, tiempos checkpoint, uso disco/VRAM medidos.

## 10) Porcentaje de preparación real (basado en resultados comprobados)
- **Progreso autorizado: 72%** (`artifacts/gpuai-prep/30b_prep_progress_update.json`). El generador `generate_prep_report.py` conserva además un **subconjunto ponderado CPU/local de 55%** (entorno 10 + datos/tokenizer/manifest 15 + gates/fail-closed 10 + validación CPU/tests 20); no es un segundo progreso ni una regresión, sino la parte del evidence set codificada en sus pesos. La diferencia se registra explícitamente en `progress_reconciliation` y nunca acredita GPU/distribuido/proveedor. **Pendiente para 100%:** stack CUDA/BF16/NCCL validado en GPU.ai target (15), distribuido 30B sharded validado en HW (20), autorizaciones/presupuesto/proveedor listo (10). Fuente: `artifacts/gpuai-prep-report.json`.

**No crear instancias, no gastar, no entrenar, no evaluar, no publicar. No modificar datos protegidos.**

---
## 11) Actualización de viabilidad 30B (2026-11-16, local, sin GPU/sin gasto)
**Evidencia verificable:** `artifacts/gpuai-prep/30b_memory_math.json`, `artifacts/gpuai-prep/30b_viability_scenarios.json`, `artifacts/gpuai-prep/30b_distributed_viability_summary.md`, `artifacts/gpuai-prep/30b_prep_progress_update.json`, `scripts/gpuai_prep/calc_30b_viability.py`. Sin cambios en corpus/tokenizer/vocab/manifiestos.

### 11.1 Desglose memoria 29,998,454,784 parámetros (bf16 + AdamW fp32 master/m/v)
- Pesos (bf16, 2 B/p): **55.876 GiB**; Gradientes (bf16): **55.876 GiB**; Optimizador (fp32 master + exp_avg + exp_avg_sq = 12 B/p): **335.259 GiB**; **Total estático W+G+O = 447.012 GiB**. (FP32 completo alternativo: 558.765 GiB). Arquitectura/config verificada: 64L, d_model 6144, 48H/8KV, d_ff 20480, vocab 32768, ctx 8192, RoPE/RMSNorm/SwiGLU/GQA/tied, dense, `config_hash=30663ddb…`.

### 11.2 Sharding/checkpointing/comunicación (estado real)
- **FSDP:** integrado (auto-wrap transformer) para sharding runtime de parámetros/gradientes/estados de optimizador entre ranks DP. **Corrección aplicada (local, sin commit):** `training/native/atomic_native/distributed_train.py` prohíbe gather completo en rank0 en modo FSDP distribuido (`gather_full_state_dict/gather_full_optimizer_state_dict` fail-closed) para evitar ensamblar el modelo completo en una GPU.
- **Checkpoints distribuidos (DCP):** `torch_train` exige DCP para FSDP distribuido y evita full-state gather; ruta colectiva sharded con `dcp_experimental` (generaciones/manifiestos+hash por archivo, payload de entrenamiento con modelo/opt/scheduler/scaler/RNG por rank/cursores dataset/topología, verificación y carga colectiva). Recuperación/reanudación y guards de topología/cursor implementados a nivel código/rutas soportadas.
- **ZeRO-3 (DeepSpeed):** hooks/config opcionales presentes, runtime no validado (requiere DeepSpeed/CUDA). **Activaciones:** grad checkpointing soportado; memoria de activaciones depende del backend de atención (estimador conservador/materializado ≫ atención eficiente sin SxS). **Comunicación:** collectives torch.distributed; NCCL/CUDA multi-GPU/nodo no verificado.

### 11.3 Evidencia CPU/Gloo ejecutada (esta sesión, sin GPU)
- Tests focalizados: **91 passed, 6 warnings, 186 subtests** (checkpoint/launch/preflight/gates/corpus-tokenizer/distributed streaming).
- DCP/distribuido: **81 passed, 2 skipped, 9 warnings, 22 subtests** (DCP minimal/manifest/streaming/s2-s4/s6-gloo 2-rank, consistencia de recuperación, distributed streaming, rank checkpoint schema/restore/collective/torch wiring, zero optional). Adicional: preflight/launch **12 passed**. `verify_gpuai_env.sh` PASS (CUDA warn esperado CPU). **No evidencia CUDA/NCCL/FSDP real multi-GPU.**

### 11.4 Escenarios de memoria por GPU (FSDP/ZeRO-3 sharding W,G,O; B1, ctx 8192, grad ckpt, overhead 10%*(static/pg+act)+2.5GiB, margen 10%; analítico, no pico medido)
| Modelo de activaciones | Ejemplo mínimo viable (analítico) | 16x80GB req/GPU | 32x80GB req/GPU |
|---|---:|---:|---:|
| eficiente+ckpt bajo (12 GiB) | 8x94GB → 84.9 GiB | 45.1 | 29.6 |
| eficiente+ckpt medio (24 GiB) | 4x192GB → 167.0 GiB | 59.1 | 43.8 |
| eficiente+ckpt alto (60 GiB) | 8x192GB → 143.0 GiB | 98.7 | 63.6 |
| estimador repo conservador/materializado (ref 8 GPUs) | — | — | — (≈739 GiB/GPU @8x80, no cabe) |

Estático por GPU: 4→111.75, 8→55.88, 16→27.94, 32→13.97 GiB. **Conclusión:** con sharding completo y atención eficiente (sin materializar SxS) 30B es **plausible en memoria** ~16x80GB (caso medio) a 32x80GB (margen), pero depende críticamente de kernels/activaciones reales, fragmentación y buffers de comunicación; el estimador conservador actual no cabe. Requiere medición en HW.

### 11.5 Configuración mínima técnicamente viable y coste (sin consultar ofertas)
- **Mínimo analítico (no verificado):** 16 GPUs de 80GB (más seguro 32x80GB), interconexión rápida, FSDP/ZeRO-3 sharding W/G/O sin full-gather rank0, DCP sharded, bf16, grad checkpointing, atención eficiente/flash, ctx 8192, B1 con grad-accum ajustado, almacenamiento persistente multi-TB para checkpoints/artefactos.
- **Coste:** no estimable ni compatible con 25 USD según evidencia previa (ofertas económicas eran GPUs pequeñas únicas; flota 80GB multi-GPU excede ampliamente el presupuesto). **Actualización 2026-11-17 (consulta live, sin gasto):** 4×H200 NVL 141GB $19.14/h, 8×H200 SXM 141GB $31.05/h, 8×A100 80GB $11.25/h, 8×B200 192GB $36/h, 8×B300 288GB $42.30/h. Ninguna combinación cumple VRAM+guardrail+coste ≤25+gate a la vez. Ver `artifacts/gpuai-prep/30b_gpuai_instances_route_diagnosis_2026-11-17.md`.

### 11.6 Preparación real (actualizada, basada en evidencia)
- **62%** (ponderado conservador; `artifacts/gpuai-prep/30b_prep_progress_update.json`): previo 55% + **+7%** por verificación matemática 447 GiB/arquitectura 30B, endurecimiento anti-rank0-gather en ruta FSDP distribuida, implementación/rutas DCP sharded y recuperación con evidencia CPU/Gloo, y calculadora/escenarios de viabilidad reproducibles. **No acreditado:** stack CUDA/NCCL/BF16 en target (0/13), runtime 30B sharded/VRAM/throughput medido en HW (0/15), autorizaciones/presupuesto/proveedor listo (0/10). **Sigue sin autorizar ni ejecutar gasto/entrenamiento.**

## 9) Actualización local (2026-11-16, sin GPU / sin gasto / sin provisión)

**Implementado y verificado en CPU (evidencia reproducible):**
- `training/native/atomic_native/training_budget.py`: control preventivo por sesión/proyecto (estimación wall-time×tarifa×world_size, márgenes), estado atómico `budget_session_state.json`, ledger JSONL, carga de acumulado de proyecto. Sin acceso a billing/provider, sin acciones de gasto.
- Integración en `torch_train.py`/`train_cli.py`/`launch.py`/APIs públicas: `session_budget_usd`, `project_budget_usd`, `project_budget_ledger`, márgenes, `--auto-resume`, controles FSDP/selective-checkpoint, `persistent_*` (backend local/S3 compatible). `discover_latest_checkpoint` (nuevo→viejo, verificado, omite corruptos) y reanudación vía rutas de carga estricta/DCP existentes (modelo/optimizador/scheduler/scaler/RNG/cursor dataset según checkpoint).
- Parada preventiva en límite seguro: evaluación entre pasos comprometidos (`step_update_in_progress` falso), registro de sesión/estado; guardado preferente DCP para rutas distribuidas/FSDP (colectivo), legacy solo single-process seguro. **No garantiza** detención exacta en hardware real ante fallos/OOM fuera de frontera.
- Sin reunión de estados completos en rank 0 en ruta DCP de guardado (estado/optim sharded) y FSDP distribuido exige DCP (contrato en código). Requiere validación CUDA/NCCL multi-GPU.
- `training/native/atomic_native/persistent_storage.py`: interfaz de almacenamiento persistente (mirror local con verificación hash, y S3 compatible vía `boto3`/`aws s3` si disponibles; configurable por env/CLI). No se provisionaron recursos ni se realizaron pagos; sync remoto real requiere endpoint/credenciales (no ejecutado).

**Pruebas ejecutadas (CPU, `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q`):**
- `tests/model-native/test_progressive_budget_recovery.py` → **9 passed in 4.46s** (presupuesto sesión/proyecto preventivo, estado/ledger, auto-resume, salto de candidatos corruptos, continuidad cursor streaming al reanudar, rechazo mismatch config, fail-closed por corrupción, mirror persistente local verificado por hash, contrato sin gather completo rank0 en ruta DCP).
- `tests/model-native/test_torch_train_dcp_minimal.py tests/model-native/test_streaming_training.py tests/model-native/test_distributed_streaming.py` → **22 passed, 1 skipped, 6 warnings in 35.36s**.
- `tests/model-native/test_streaming_training.py tests/model-native/test_native_preflight.py` → **18 passed in 5.32s**.
- `python3 scripts/gpuai_prep/calc_30b_viability.py` → escenarios actualizados en `artifacts/gpuai-prep/30b_viability_scenarios.json`.

**Pendiente / no verificado en hardware (bloqueante para entrenamiento real 30B):** CUDA/NCCL/BF16 y compatibilidad driver↔torch en GPU.ai; VRAM/activaciones/comunicaciones/throughput medidos; ejecución FSDP+DCP multi-GPU/multi-nodo e interrupciones/fallos reales; sync/restore S3 contra endpoint real; viabilidad/costo real por etapa con precios/metering dinámico (1h) y autorizaciones explícitas. **No se provisionó GPU.ai, no se gastaron los 5 USDC, no se inició entrenamiento/evaluación formal.**

**Preparación (evidencia local, conservadora):** ver `artifacts/gpuai-prep/30b_prep_progress_update.json` (70%).

## 10) Auditoría local adicional (2026-11-16, sin GPU / sin gasto / sin servicios contratados)

**Fórmula de coste (auditada, unidades NO asumidas para GPU.ai):**
- `estimated_spent_usd = (session_wall_seconds/3600) * gpu_hourly_cost_usd(operador) * billing_units_assumed`
- `billing_units_assumed = billed_unit_count || world_size`, con `cost_pricing_unit` explícito (`per_gpu_hour` | `per_instance_hour` | `unknown_unverified`). **No confirmado**: base real de facturación GPU.ai (por GPU vs por instancia), nº de GPUs facturadas, granularidad mínima (p.ej. 1h), redondeos ni retraso de metering. La parada es **preventiva/estimada** y depende de que la tarifa/unidad/margen sean conservadores.

**Concurrencia presupuesto/ledger:** escritura/persistencia de estado y ledger solo en rank 0 en rutas `torch_train`; append con `fsync` y lock local best-effort (`.lock`, `fcntl`) en `training_budget.py`. Consistencia multi-nodo sobre filesystem compartido **NO_VERIFICADA**.

**Checkpoint colectivo antes de detener:** decisión de parada con `any_rank_true`; en rutas distribuidas/FSDP se usa guardado DCP colectivo (todos los ranks deben participar) con barreras de publicación/sincronización; no se usa guardado legacy de interrupción en paths distribuidos no verificados. **NO verificado en NCCL/multi-GPU real**.

**S3 simulado local (moto `mock_aws` + boto3, sin endpoint externo, sin gasto):** `tests/model-native/test_s3_simulated_recovery.py` → **3 passed** (subida/descarga + verificación SHA-256 de archivo; sync de artefactos de checkpoint de directorio + restore + verificación SHA-256 + reanudación tras simulación de pérdida de instancia; detección de alteración/mismatch de hash). **No declara S3/R2 real validado.**

**Auditoría almacenamiento persistente (implementación/interfaz):** credenciales no almacenadas/loggeadas por el módulo (resolución estándar env/perfil, mínimo privilegio responsabilidad del operador); cifrado en tránsito depende de endpoint (boto3 verifica TLS en AWS por defecto, endpoint custom no verificado); cifrado en reposo/versionado/retención son configuración del bucket/proveedor (no exigidos ni verificados); integridad por manifiestos SHA-256 en mirror local y en verificación simulada por descarga.

**Tamaño de checkpoint completo 30B (analítico, estado de entrenamiento estático, sin activaciones/overhead FS):** bf16 pesos 55.876 GiB + bf16 gradientes 55.876 GiB + fp32 optimizador maestro+m+v (12 B/parámetro) 335.259 GiB = **447.012 GiB por generación**. Varias generaciones: 1×447.0, 2×894.0, 3×1341.0, 5×2235.1, 10×4470.1 GiB (real depende de layout DCP/metadata/compresión). Costo de conservación depende del almacenamiento/precios reales del proveedor (no verificado).

**Recuperación ante desaparición total de instancia:** simulada en local/S3-mock (restauración de artefactos a directorio limpio + `discover_latest_checkpoint` + `read_training_checkpoint` + `resume`) y verificada en pruebas CPU; recuperación en GPU.ai con volumen efímero perdido **NO verificada**.

**Pruebas adicionales/ejecutadas (CPU):** `test_s3_simulated_recovery.py` 3 passed; `test_progressive_budget_recovery.py` 9 passed; `test_torch_train_dcp_minimal.py` 3 passed, 1 skipped; regresiones previas reportadas se mantienen (22 passed, 1 skipped, 6 warnings en DCP/streaming/distributed CPU). **No ejecutados:** FSDP multi-GPU, CUDA/NCCL, endpoint S3 real.

**Preparación (evidencia local, conservadora):** **72%** (+2 sobre 70 por auditoría de unidades de coste, hardening de escrituras rank-0/lock y evidencia S3 simulada de integridad/recuperación/reanudación; sin crédito por HW/proveedor/servicios reales). Ver `artifacts/gpuai-prep/30b_prep_progress_update.json`.

## 11) Auditoría de fiabilidad/coste/almacenamiento (2026-11-16, local, sin GPU/sin gasto)

**Coste (NO confirmado en GPU.ai):** `estimated_spent_usd=(session_wall_seconds/3600)*gpu_hourly_cost_usd(operador)*billing_units_assumed`, `billing_units_assumed=billed_unit_count||world_size`, `cost_pricing_unit` debe declarar si es por GPU-hora o por instancia-hora. **No verificado:** precio por GPU, precio por instancia, nº de GPUs facturadas, granularidad mínima/1h, redondeo, retraso de metering. Parada = preventiva estimada.

**Concurrencia:** estado/ledger solo rank 0 (`distributed_state.rank==0`) con append `fsync` + lock local `fcntl` (`.lock`). Consistencia multi-nodo/FS compartido y coordinación cross-sesión **no verificada**.

**Checkpoint colectivo en parada:** condición agregada con `any_rank_true`; guardado DCP colectivo en rutas distribuidas/FSDP antes de romper bucle, con barreras; guardado legacy de interrupción omitido en paths distribuidos no verificados. **No verificado en NCCL multi-GPU real.**

**Pruebas CPU ejecutadas (nuevas/acumuladas, exactas):**
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_s3_simulated_recovery.py` → **3 passed in 6.15s** (S3 simulado `moto mock_aws` local: upload/download+SHA-256, sync/restore de artefactos de checkpoint + verificación + reanudación tras pérdida simulada de instancia, detección de hash alterado). Sin endpoint/servicio real, sin gasto.
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_progressive_budget_recovery.py` → **9 passed in 4.24s**.
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_torch_train_dcp_minimal.py` → **3 passed, 1 skipped in 6.26s**.
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_distributed_streaming.py tests/model-native/test_streaming_training.py` → **22 passed, 1 skipped, 6 warnings in 34.87s**.

**Auditoría almacenamiento:** cifrado en tránsito depende de TLS/endpoint (no verificado en endpoint custom); credenciales no persistidas/loggeadas por módulo (controles operativos externos); mínimo privilegio/IAM y cifrado en reposo/versionado/retención son configuración del bucket/proveedor (no verificados); integridad por SHA-256 (mirror local y S3 simulado con verificación por descarga).

**Tamaño checkpoint 30B (estático analítico):** 55.876 GiB (pesos bf16) + 55.876 GiB (grads bf16) + 335.259 GiB (opt fp32 maestro+m+v, 12 B/parámetro) = **447.012 GiB/generación**. Generaciones: 2→894.024, 3→1341.036, 5→2235.059, 10→4470.118 GiB. Real varía por layout DCP/metadata; coste de conservación depende de precios proveedor (no verificado).

**Recuperación por desaparición total de instancia:** verificada en simulación local/S3-mock (restore a dir vacío + descubrimiento/checkpoint verificado + resume con continuación de paso/estado de dataset). **No verificada** en GPU.ai real.

**Pendiente/bloqueos:** unidades/precios/granularidad reales GPU.ai; CUDA/NCCL/BF16/FSDP multi-GPU/multi-nodo y finalización colectiva bajo fallos reales; endpoint S3/R2 real (TLS/IAM/SSE/versioning/lifecycle/coste/egress); consistencia multi-nodo de ledger/estado; autorizaciones de gasto/provisión/entrenamiento. **No declarado validado:** S3 real, FSDP multi-GPU, CUDA/NCCL. **5 USDC no utilizados.**

**Preparación (evidencia local): 72%** (ver `artifacts/gpuai-prep/30b_prep_progress_update.json`).

## 12) Hardening de robustez local adicional (2026-11-16, sin GPU/sin gasto/sin endpoint real)

**Evidencia nueva reproducible (CPU/simulado, `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q`):**
- `tests/model-native/test_dcp_publication_atomicity.py` → **3 passed** (interrupción simulada antes de commit de latest: generación nueva incompleta/no verificada no se promueve ni se selecciona como completa, checkpoint previo sigue legible; corrupción de hash/manifest de generación DCP falla cerrado en lectura; retención `prune_dcp_generations(keep_last_complete=2)` conserva latest verificado y previo recuperable y último checkpoint legible).
- `tests/model-native/test_budget_ledger_hardening.py` → **3 passed** (commit de sesión idempotente, deduplicación/contabilización no inflada en ledger ante reintentos/eventos duplicados de `session_end`, acumulación de proyecto entre sesiones vía `load_project_accumulated_spent`, metadatos de unidades/fórmula/no-verificación en estado).
- `tests/model-native/test_s3_robustness_simulated.py` → **3 passed** (`moto mock_aws` local, sin servicio externo): recuperación por reintento ante fallo transitorio simulado de upload con `sync_path_with_recovery` + verificación SHA-256; syncs concurrentes de artefactos distintos y validación remota por hash contra referencia local; interrupción simulada (objeto remoto eliminado) seguida de resync idempotente restaura conjunto remoto idéntico y hash de muestra válido.
- Suite combinada nueva + previas relevantes: `tests/model-native/test_progressive_budget_recovery.py tests/model-native/test_s3_simulated_recovery.py tests/model-native/test_budget_ledger_hardening.py tests/model-native/test_dcp_publication_atomicity.py tests/model-native/test_s3_robustness_simulated.py` → **21 passed**. `tests/model-native/test_dcp_recovery_consistency_hardening.py` → **6 passed** (aislado, Gloo/CPU).

**Atomicidad/publicación DCP (evidencia de código + local):** publicación a directorio de generación inmutable + manifiesto hash por archivo + lock local de store publicado + commit de `latest_verified.json` solo tras verificación de generación completa y confirmación colectiva; lecturas/descubrimiento seleccionan generaciones completas verificadas y fallan cerrado ante integridad inválida. Generaciones parciales/incompletas no deben tratarse como válidas (probado en simulación local). **No verificado:** consistencia multi-nodo sobre filesystem compartido distribuido real, fallos durante collectives NCCL, ni semántica de rename/visibilidad en todos los backends.

**Retención:** `prune_dcp_generations` (local, lock cooperativo) conserva generaciones completas más recientes según ventana y protege `latest_verified`; prueba local confirma conservación de última y previa recuperable. Política operativa debe mantener al menos latest verificado + 1 previo recuperable fuera de GC agresivo.

**Recuperación DCP con distinto `world_size`/topología (restricción, no validada en HW):** el manifiesto DCP registra `world_size` y rutas incluyen verificación/topología en payload de entrenamiento; cargas/resumes exigen coherencia de estado/topología soportada y fallan cerrado ante incompatibilidades según guards existentes. **Re-sharding automático entre distinto número de ranks/dispositivos para 30B no está demostrado** (depende de planner/estado DTensor/FSDP y configuración real). Tratar cambio de topología/ranks como **no validado** hasta prueba distribuida real; planificar reanudación con misma topología sharded verificada o procedimiento de conversión explícitamente validado.

**Expectativa de tamaño DCP 30B (estructura, analítico, no medido):**
- Estado de entrenamiento estático por generación: **447.012 GiB** (55.876 pesos bf16 + 55.876 gradientes bf16 + 335.259 optimizador fp32 maestro/m/v).
- Muestra DCP local pequeña: `.metadata` + shards `.distcp` + `dcp_experimental_manifest.json` + `dcp_experimental_meta.json` + `train_payload.json` (el payload de entrenamiento puede duplicar/estructurar estado según implementación). Factor de overhead DCP asumido conservador **1.0×–1.3×** (no medido en 30B).
- Estimación por generación: **~447–581 GiB**. Retención de generaciones: 1→447–581, 2→894–1162, 3→1341–1743, 5→2235–2906, 10→4470–5811 GiB. Excluye staging temporal, logs, datasets, slack FS y compresión. Coste real depende de proveedor/precios/egress (no verificado).

**Auditoría de ventana budget-stop (código, sin garantía de metering HW):** coste estimado preventivo `estimated_spent_usd=(session_wall_seconds/3600)*gpu_hourly_cost_usd_operador*billing_units_assumed` con márgenes; decisión agregada entre ranks (`any_rank_true`) y evaluación en fronteras seguras entre pasos comprometidos (`step_update_in_progress` falso). En rutas distribuidas/FSDP/DCP se intenta guardado colectivo antes de salir; escrituras de estado/ledger en rank 0 (lock/fsync local). **No elimina riesgo:** trabajo/coste puede ocurrir dentro de un paso/collective en curso, durante metering delay, por granularidad/redondeo del proveedor, OOM/hang/NCCL fault, o si tarifa/unidades/márgenes son insuficientes. Solo checkpointing/controlado esperado tras trigger de parada (best-effort), no demostrable sin ejecución real.

**Cloudflare R2 (S3-compatible) — configuración requerida (documentación, NO contratado/configurado/validado):**
- Endpoint S3-compatible (`s3_endpoint_url`) y región/compatibilidad según R2; credenciales (Access Key/Secret) vía entorno/perfil/rol con **mínimo privilegio** (solo bucket/prefix necesario, sin permisos amplios de cuenta); no almacenar secretos en repo/logs.
- **TLS en tránsito:** usar HTTPS; verificar certificados (no deshabilitar verificación). Seguridad de endpoint custom depende de configuración del operador.
- **Cifrado en reposo:** habilitar/configurar según capacidades/políticas R2/proveedor (p.ej. SSE gestionado/KMS si aplica) — no asumido por el módulo local.
- **Versionado/lifecycle/retención:** bucket versioning y políticas de lifecycle/object lock según necesidad de recuperación y control de coste; coordinar con retención de generaciones DCP (latest + previo recuperable mínimo).
- **Integridad/recuperación:** validar con sync verificado SHA-256 (`verify_on_sync`/restore-verify), pruebas de restore en entorno aislado antes de uso real, y plan de recuperación ante pérdida total de instancia.
- **Costes operativos:** almacenamiento, operaciones API, egress y retención dependen de precios reales R2/proveedor y patrón de checkpoints (no verificados).

**Límites explícitos:** no se declara validado S3/R2 real, FSDP multi-GPU, CUDA/NCCL, consistencia multi-nodo/FS compartido, ni viabilidad económica/operativa de 30B en 25 USD. Sin provisión, sin gasto, sin entrenamiento/evaluación/publicación, sin cambios en tokenizer/corpus/manifiestos/config 30B.

## 13) Cierre de bloqueos de robustez (2026-11-16, CPU/simulado, sin GPU/sin gasto/sin endpoint real)

**Nuevas pruebas reproducibles ejecutadas (`PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q`):**
- `tests/model-native/test_budget_distributed_concurrency.py` → **5 passed**: appends JSONL concurrentes por hilos preservan líneas JSON válidas/contadas (lock local `fcntl`+`fsync` best-effort); recuperación/reinicio de misma sesión (`session_id`) mantiene commit idempotente sin doble contabilización; estado previo corrupto no bloquea controlador y mantiene parada preventiva ante límite; reconciliación de ledger de proyecto deduplica sesiones/eventos duplicados sin inflación; commits `session_end` multiproceso (posix) se reconcilian sin inflación mayor (~3 sesiones). **Simulado/local FS**; no garantiza semántica de locks/consistencia en FS distribuido multi-nodo.
- `tests/model-native/test_s3_integrity_atomicity_simulated.py` → **4 passed** (`moto mock_aws`, sin servicio externo/credenciales reales/gasto): roundtrip de objeto grande (multipart-capable) con verificación SHA-256; objeto remoto alterado detectado por `validate_remote` (resultado fail-closed, sin elevar excepción no controlada en validación); restore idempotente preserva integridad de manifiesto; estado remoto incompleto detectado frente a manifiesto esperado y recuperado por resync idempotente verificado.
- Combinada con hardening previo relevante: `tests/model-native/test_progressive_budget_recovery.py tests/model-native/test_s3_simulated_recovery.py tests/model-native/test_budget_ledger_hardening.py tests/model-native/test_dcp_publication_atomicity.py tests/model-native/test_budget_distributed_concurrency.py tests/model-native/test_s3_integrity_atomicity_simulated.py` → **27 passed**.
- `tests/model-native/test_dcp_recovery_consistency_hardening.py` → **6 passed** (aislado, CPU/Gloo; sensible a puerto compartido en entorno): generaciones incompletas/inválidas no seleccionadas, corrupción de shard/target falla cerrado, lecturas concurrentes consistentes.

**Consistencia presupuestaria (auditoría de implementación):** escritura de estado/ledger en rank 0 (rutas de loop/finalización), append con `fsync` y lock local best-effort (`.lock`), identidad de sesión (`session_id`) y `event_id`, commit de sesión idempotente, reconciliación/deduplicación por sesión/evento en `load_project_accumulated_spent`. Parada preventiva usa condición agregada entre ranks (`any_rank_true`) y evaluación en fronteras seguras; en rutas distribuidas/FSDP/DCP se intenta guardado colectivo. **Límites:** no transaccional multi-nodo/FS compartido; sin reconciliación con facturación real GPU.ai (unidades/granularidad/metering/límite duro no verificados); controlador **no** es garantía de límite absoluto.

**DCP/FSDP recuperación distribuida (auditoría + local):** generación inmutable publicada, manifiesto hash por archivo, lock local de store publicado, `latest_verified` solo tras generación completa verificada y confirmación colectiva; rechazo fail-closed de integridad/manifiestos incompletos/corrupción; retención conserva latest+previo recuperable. Payload/checkpoint incluye estado de entrenamiento (modelo/opt/scheduler/scaler/RNG/cursor/topología según backend/ruta) sujeto a guards existentes. **world_size/resharding:** manifiestos/validaciones registran y comprueban `world_size`/topología; cambio de ranks/resharding de 30B **no demostrado** y debe permanecer bloqueado/fail-closed salvo validación distribuida real. Fallos de rank/NCCL/multi-nodo **no verificados**.

**Persistencia S3-compatible (local/simulado):** `validate_remote` endurecido para devolver resultado estructurado fail-closed ante mismatch/falta. Simulación moto cubre verificación SHA-256, detección de alteración/incompletitud y recuperación idempotente; no cubre TLS/IAM/SSE/versioning/lifecycle/costes/consistencia/latencias de S3/R2 real. **Sin R2 contratado, sin credenciales reales, sin gasto.**

**Memoria/almacenamiento 30B (distinción):** estático analítico por generación 447.012 GiB (bf16 W+G + fp32 AdamW 12 B/parámetro); estimación DCP estructural conservadora 1.0×–1.3× → ~447–581 GiB/gen, 2–10 gens ~894–5811 GiB (extrapolación, **no medición** de checkpoint 30B; excluye staging temporal, slack FS, logs, datasets, compresión). Activaciones/VRAM runtime y overhead real DCP requieren medición HW.

**Compilación:** `python3 -m py_compile` OK en módulos y tests tocados (`training_budget.py`, `persistent_storage.py`, `dcp_experimental.py`, `torch_train.py`, tests nuevos/modificados).

**Preparación:** **72% sin cambio** (`artifacts/gpuai-prep/30b_prep_progress_update.json` actualizado con evidencia/comandos/resultados). No se declara validado S3/R2 real, FSDP multi-GPU, CUDA/NCCL, consistencia multi-nodo/FS compartido, ni viabilidad económica 30B. Sin provisión, sin gasto, sin entrenamiento/evaluación/publicación, sin cambios en artefactos protegidos (tokenizer/corpus/manifiestos/config 30B).


## 14) Auditoría integral de rutas y correcciones funcionales (2026-11-17, local/CPU/simulado)

**Defectos reales encontrados y corregidos (integrados en código):**
- `training/native/atomic_native/torch_train.py` — **parada/coordinación distribuida no colectiva-segura:** evaluación de parada por presupuesto dependía de decisión de rank 0 sin participación/reducción simétrica garantizada en todos los ranks y sin difusión robusta de motivo; error del controlador de presupuesto no era fail-closed. **Corrección:** en frontera segura entre pasos comprometidos todos los ranks participan en reducciones `any_rank_true` (wall-clock y decisión de presupuesto), rank 0 evalúa controlador con parada fail-closed ante excepción, motivo difundido por `broadcast_object_list` desde rank 0 con fallback fail-closed si falla coordinación. Evita divergencia de ranks en camino de parada colectiva (simulación/contrato de código; no validado en NCCL/fallos HW).
- `training/native/atomic_native/torch_train.py` — **reanudación accidental tras parada preventiva:** no existía marcador persistente de bloqueo. **Corrección:** al detener por motivo presupuestario/preventivo rank 0 escribe `TRAINING_PREVENTIVE_STOP.json` (atómico, fallback best-effort) y el inicio de ejecución en ese `output_dir` falla cerrado (`training_stopped_preventive_resume_blocked`) salvo override explícito `allow_resume_after_preventive_stop=True` (parámetro añadido en `_train_native_impl`/`train_native`; fluye por `**train_kwargs` en `train_from_manifest`). No impide eliminación manual externa del marcador ni mala orquestación del operador.
- `training/native/atomic_native/persistent_storage.py` — **validación remota no estructurada:** `validate_remote` propagaba excepciones ante mismatch/falta en S3 simulado/restore. **Corrección:** captura y retorna resultado estructurado fail-closed `{ok:false, verified:false, error:...}` sin registrar secretos.

**Pruebas nuevas/afectadas ejecutadas (`PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q`):**
- `tests/model-native/test_preventive_stop_resume_block.py` → **1 passed in 2.86s** (marcador de parada preventiva, bloqueo de auto-resume/reinicio, override explícito).
- Suite consolidada afectada: `test_preventive_stop_resume_block.py test_progressive_budget_recovery.py test_budget_distributed_concurrency.py test_budget_ledger_hardening.py test_s3_simulated_recovery.py test_s3_integrity_atomicity_simulated.py test_s3_robustness_simulated.py test_dcp_publication_atomicity.py test_dcp_recovery_consistency_hardening.py` → **34 passed, 3 warnings in 35.96s** (incluye concurrencia/idempotencia ledger, DCP publicación/consistencia/retención, S3 simulado moto integridad/recuperación, Gloo/CPU donde aplica).
- `python3 -m py_compile` OK: `training/native/atomic_native/torch_train.py training/native/atomic_native/persistent_storage.py training/native/atomic_native/training_budget.py training/native/atomic_native/dcp_experimental.py tests/model-native/test_preventive_stop_resume_block.py tests/model-native/test_budget_distributed_concurrency.py tests/model-native/test_s3_integrity_atomicity_simulated.py`.

**Auditoría de rutas/integraciones (revisión de código + pruebas locales):**
- Rutas revisadas: `torch_train.py`, `distributed_train.py`, `train_cli.py`, `launch.py`, `config.py`, `torch_model.py`, `training_budget.py`, `persistent_storage.py`, `dcp_experimental.py`, `rank_checkpoint.py`, `rank_checkpoint_torch.py`. Controles de presupuesto (rank-0, ledger `fsync`+lock local, idempotencia, agregación colectiva de parada), checkpoint DCP colectivo/publicación verificada/retención, rechazo fail-closed de integridad/topología según guards, y fail-closed en config/estrategias no soportadas (`DistributedConfig.validate`, guards FSDP/DCP/no-rank0-full-gather, `train_cli`/`launch` para perfiles complejos/zero sin runtime validado) presentes en rutas inspeccionadas.
- **No demostrado:** ausencia total de rutas alternativas en todo el árbol bajo condiciones de HW/fallos no reproducibles localmente; coordinación multi-nodo/FS compartido, NCCL/CUDA/BF16/FSDP multi-GPU, fallos de rank/nodo durante collectives/checkpoint, y dependencias GPU.ai reales siguen pendientes.

**Separación de estado de validación:**
- *Validado localmente (CPU):* lógica Python, persistencia/ledger local, contratos de parada/marcador, compilación, suites indicadas.
- *Simulado:* DDP/DCP con Gloo/CPU, S3 con `moto mock_aws` local, fallos/interrupciones/tamper/concurrencia en procesos/hilos locales.
- *Revisado por código:* colectividad DCP/barreras/`any_rank_true`/broadcast, guards de topología/world_size, fail-closed FSDP full-gather, plumbing CLI/launch/config.
- *Pendiente HW/infra real:* CUDA/NCCL/BF16/kernels, FSDP multi-GPU/multi-nodo, fallos reales de rank/nodo/red/almacenamiento compartido, S3/R2 real (TLS/IAM/SSE/versioning/lifecycle/coste/egress), facturación/metering GPU.ai.

**Restricciones respetadas:** sin instancias/gasto/R2/credenciales reales/5 USDC, sin entrenamiento/evaluación/publicación, sin cambios en arquitectura/config 30B protegida ni tokenizer/vocab/corpus/snapshots/manifiestos/fuentes, sin Colab T4/OnlineGPU, sin ramas/commits/repos. **Preparación: 72% (sin incremento).**

## 15) Auditoría final de integración de entrada/parada/reanudación (2026-11-17, local/CPU/simulado)

**Alcance:** unificar puntos de entrada, endurecer `TRAINING_PREVENTIVE_STOP.json`, coordinación de parada entre ranks, ciclo de recuperación, seguridad CLI/config y matriz de integración. Sin GPU, sin gasto, sin provisión, sin entrenamiento/evaluación/publicación, sin tocar artefactos protegidos.

### 15.1 Defectos reales encontrados y corregidos
1. **Comprobación del marcador tardía y no validada.** El chequeo anterior vivía dentro de `_train_native_impl` después de construir modelo/optimizador y solo miraba existencia; el contenido no se validaba. **Corregido:** nuevo módulo central `preventive_stop.py` valida `format`, `reason`, `step`, `timestamp` y `session_id`; un marcador ilegible/incompleto falla cerrado.
2. **Override podía eludir un marcador corrupto.** Con `allow_resume_after_preventive_stop=True` el código anterior continuaba sin validar el marcador. **Corregido:** corrupción/incompletitud bloquea incluso con override; la única salida es reparar/eliminar el marcador manualmente con decisión de operador.
3. **Override sin decisión explícita trazable.** Era un booleano sin referencia ni auditoría. **Corregido:** requiere `preventive_stop_override_reference` no genérica (≥8 caracteres), se registra en `TRAINING_PREVENTIVE_STOP_OVERRIDES.jsonl` (append+fsync), en `result["preventive_stop_override"]` y en `run_metadata.json`; el marcador y el historial de parada **no se borran**.
4. **CLI/launch podían habilitar el override sin control.** **Corregido:** `train_cli` exige `--allow-resume-after-preventive-stop` **y** `--preventive-stop-override-reference`; referencia sin flag o flag sin referencia son error. `launch.build_train_command` está apagado por defecto y exige referencia si se habilita. Ninguna variable de entorno activa el override (probado).
5. **Marcador ausente pero estado presupuestario detenido permitía reinicio.** **Corregido:** `budget_session_state.json` con `status=stopped_preventive` o motivo preventivo bloquea aunque el marcador se haya borrado.
6. **Estado presupuestario ilegible se toleraba.** **Corregido:** JSON inválido/no-objeto en `budget_session_state.json` bloquea el inicio (`budget_state_unreadable`) antes de entrenar.
7. **Checkpoint válido en directorio detenido podía reanudarse en otro directorio limpio.** **Corregido:** al reanudar se valida también el directorio de origen del checkpoint (marcador/estado detenido), de forma colectiva si hay ranks.
8. **`auto_resume` arrancaba desde cero si solo había checkpoints corruptos.** **Corregido:** si existen candidatos y ninguno es válido, falla cerrado (`auto_resume_no_valid_checkpoint`); ya no hay reinicio silencioso.
9. **La parada preventiva se degradaba a `interrupted` en el cierre presupuestario.** **Corregido:** el estado final conserva `stopped_preventive` y el resultado expone `preventive_stop=true`.
10. **Chequeo del marcador no colectivo.** **Corregido:** tras `init_process_group`, todos los ranks participan en `any_rank_true` y `all_gather_objects`; un fallo de coordinación bloquea (`preventive_stop_coordination_failed`). El precheck de `train_cli` se limita a un proceso; en distribuido se difiere al chequeo colectivo para no matar un rank antes del grupo.
11. **Discrepancia checkpoint vs presupuesto.** **Corregido:** al reanudar, si `checkpoint.step > budget_state.last_step` falla cerrado (`resume_checkpoint_step_exceeds_budget_state_last_step`).
12. **Worker de primera ejecución aceptaba `--auto-resume`/override.** **Corregido:** `training_worker._validate_child_command` rechaza `auto_resume`, `allow_resume_after_preventive_stop` y la referencia de override.
13. **Estado presupuestario incompleto se trataba como ausencia de parada.** `{}` o `status=running` sin `last_step`/gasto numérico devolvían “sin parada”. **Corregido:** `_validate_budget_state` exige `status`, `last_step` entero ≥0 (o estado de parada) y estimaciones numéricas ≥0; un estado incompleto/corrupto bloquea incluso con override.
14. **Existencia y timestamp del marcador no eran estrictos.** Un marcador ilegible distinto de “no existe” se toleraba y timestamps no-ISO/naive se aceptaban. **Corregido:** `lstat` fail-closed (solo `FileNotFoundError` = ausente; symlink colgante/desaparición posterior también bloquea), timestamp ISO con zona horaria, `session_id` no vacío y errores `preventive_stop_marker_unreadable`/`_vanished_after_stat`/`_timestamp_invalid`/`_timestamp_naive`.
15. **Descubrimiento de checkpoint elegía por mtime.** Un checkpoint antiguo pero con mtime más nuevo podía ganar. **Corregido:** se verifican todos los candidatos y se elige el mayor `step` verificado; `mtime` solo desempata.
16. **Checkpoint copiado fuera de su directorio detenido eludía el marcador.** **Corregido:** el payload guarda `metrics.budget_preventive` en la parada; al reanudar, `authorize_checkpoint_resume` bloquea incluso en un directorio limpio sin marcador/estado, exige la misma referencia de override y registra el mismo journal.
17. **Precheck CLI tardío y argumentos contradictorios.** El marcador se comprobaba después de perfil/preflight; `--resume`+`--auto-resume` y presupuestos NaN/inf/negativos se aceptaban. **Corregido:** autorización previa a perfil/preflight en single-process (distribuido difiere al guard colectivo), flags mutuamente excluyentes y validación numérica finita/no negativa.
18. **`first_training.run(execute=True)` podía saltarse preflight/gate/budget.** **Corregido:** `run()` lanza `legacy_fixture_training_disabled` tras las comprobaciones de autorización, igual que `main()`.
19. **Pruebas de recuperación inalcanzables.** Dos tests de `test_progressive_budget_recovery.py` estaban dentro de `if __name__ == "__main__":`. **Corregido:** movidos a la clase; el módulo pasa de 9 a 11 pruebas ejecutadas.

`distributed_train.py` **no es un punto de entrada de entrenamiento** (no tiene `main` ni bucle de entrenamiento): se auditó como librería de primitivas (`DistributedConfig`, collectives, FSDP/TP/PP). `launch.py` solo genera comandos; el comando generado apunta a `atomic_native.train_cli`. `torch_cli`/`cli.py` mantienen sus rutas de entrenamiento deshabilitadas.

### 15.2 Archivos modificados en esta auditoría
- `training/native/atomic_native/preventive_stop.py` (nuevo): validación/registro central de marcador y override.
- `training/native/atomic_native/torch_train.py`: guard colectivo, guard del directorio de reanudación, marcador atómico central, `preventive_stop`, discrepancia checkpoint/presupuesto, auto-resume fail-closed.
- `training/native/atomic_native/train_cli.py`: flags explícitos, validación de argumentos, precheck y forward del override.
- `training/native/atomic_native/launch.py`: override apagado por defecto y con referencia obligatoria.
- `training/native/atomic_native/training_worker.py`: rechazo de auto-resume/override en primera ejecución.
- `training/native/atomic_native/run_metadata.py`: registra `preventive_stop` y `preventive_stop_override`.
- `tests/model-native/test_preventive_stop_resume_block.py` (reescrito): 9 pruebas.
- `tests/model-native/test_entrypoint_integration_matrix.py` (nuevo): 11 pruebas.
- `tests/model-native/test_entrypoint_audit_hardening.py` (nuevo): 16 pruebas (estado presupuestario incompleto, timestamps, checkpoint copiado con flag embebido, selección por step, flags CLI, `first_training` programático, skew origen/destino).
- `tests/model-native/test_progressive_budget_recovery.py`: pruebas de topología/pointer reubicadas a la clase (9→11 ejecutadas).
- `tests/model-native/test_distributed_stop_coordination_simulated.py` (nuevo): 4 pruebas; 1 Gloo/CPU 2 ranks (decisión de parada y broadcast) y 3 unitarias del guard colectivo (parada de otro rank, fallo de comunicación colectiva, excepción de autorización en un rank).
- `training/native/atomic_native/first_training.py`: ejecución programática legacy deshabilitada.

### 15.3 Comandos y resultados exactos (CPU, sin GPU)
- `python3 -m py_compile training/native/atomic_native/preventive_stop.py training/native/atomic_native/torch_train.py training/native/atomic_native/train_cli.py training/native/atomic_native/launch.py training/native/atomic_native/first_training.py tests/model-native/test_entrypoint_audit_hardening.py tests/model-native/test_progressive_budget_recovery.py` → **OK**.
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_entrypoint_audit_hardening.py` → **16 passed, 11 subtests passed in 4.80s**.
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_progressive_budget_recovery.py` → **11 passed in 4.33s** (dos pruebas antes inalcanzables ahora ejecutan).
- Suite consolidada final (entradas + hardening + presupuesto): `test_entrypoint_integration_matrix.py test_entrypoint_audit_hardening.py test_preventive_stop_resume_block.py test_distributed_stop_coordination_simulated.py test_progressive_budget_recovery.py test_budget_distributed_concurrency.py test_budget_ledger_hardening.py test_training_execution_gate.py test_first_training_preflight.py test_preflight_gates.py` → **84 passed, 3 warnings, 11 subtests in 10.67s**.
- Checkpoints/DCP/fases (regresión por cambio de descubrimiento): `test_checkpoint_* test_legacy_checkpoint_atomic test_rank_checkpoint_* test_dcp_experimental_s2/s3/s4 test_dcp_publication_atomicity test_dcp_recovery_consistency_hardening test_phase11_* test_phase15_* test_phase16_*` → **135 passed, 32 subtests in 22.64s**.
- `PYTHONPATH=training/native /tmp/venv-torch/bin/python -m pytest -q tests/model-native/test_entrypoint_integration_matrix.py tests/model-native/test_preventive_stop_resume_block.py tests/model-native/test_distributed_stop_coordination_simulated.py` → **24 passed in 8.92s**.
- Suite consolidada (nuevas + hardening previo): `... test_entrypoint_integration_matrix.py test_preventive_stop_resume_block.py test_distributed_stop_coordination_simulated.py test_progressive_budget_recovery.py test_budget_distributed_concurrency.py test_budget_ledger_hardening.py test_training_execution_gate.py test_preflight_gates.py` → **58 passed, 3 warnings in 10.88s**.
- Checkpoints/DCP: `test_checkpoint_* test_legacy_checkpoint_atomic test_rank_checkpoint_* test_dcp_experimental_s2/s3/s4 test_dcp_publication_atomicity test_dcp_recovery_consistency_hardening` → **77 passed, 22 subtests in 15.07s**.
- Fases 11/15/16: `test_phase11_* test_phase15_* test_phase16_*` → **20 passed in 4.03s**.
- Streaming/distribuido/TP/PP/zero: `test_distributed_streaming test_streaming_training test_pipeline_parallel_runtime test_tensor_parallel_runtime test_zero_optional_runtime test_s3_* test_training_worker_grants` → **59 passed, 1 skipped, 6 warnings in 113.24s** (Gloo/CPU; `skip` GPU/opcional esperado).
- Regresión focalizada presupuesto/preflight/gate/worker: **68 passed, 3 warnings in 6.14s**. DCP minimal/manifest/rank wiring/streaming: **36 passed, 1 skipped in 7.48s**.

### 15.4 Matriz de rutas y combinaciones comprobadas
| Combinación | Ruta / prueba | Resultado |
|---|---|---|
| CLI normal | `test_cli_normal_route_funnels_common_controls_and_defaults_override_off`; comando de `launch` apunta a `train_cli` | Pass; override apagado y forward de controles |
| Launch normal | `test_launch_command_does_not_enable_override_silently` | Pass; sin flags de override por defecto |
| Ejecución directa `train_native` | `test_direct_train_native_respects_marker_and_marker_corruption` | Pass; bloquea marcador y corrupción |
| Auto-resume | `test_valid_checkpoint_auto_resume_continues_and_incompatible_config_fails`; `test_auto_resume_requires_a_valid_checkpoint_when_candidates_exist` | Pass; continúa válido, falla con solo corruptos |
| Checkpoint válido | misma prueba + `test_checkpoint_in_stopped_directory...` | Pass; reanuda, no elude marcador de origen |
| Checkpoint corrupto | `test_auto_resume_requires_a_valid_checkpoint_when_candidates_exist` + `test_corrupt_checkpoint_payload_fails_closed` | Pass; fail-closed |
| Marcador presente | `test_cli_blocks_marker_and_does_not_call_trainer`; `test_budget_preventive_stop...` | Pass; no llama trainer |
| Marcador corrupto | `test_corrupt_or_incomplete_marker_always_fails_closed` | Pass; bloquea aun con override |
| Override explícito | `test_override_requires_explicit_non_generic_reference`; `test_explicit_override_is_recorded...`; `test_cli_requires_and_forwards...` | Pass; referencia obligatoria, journal, marcador intacto |
| Presupuesto agotado | `test_budget_exhaustion_writes_marker_and_records_state` | Pass; marcador + `stopped_preventive` + override revalidado |
| Estado presupuestario ilegible | `test_unreadable_budget_state_fails_closed_even_without_marker` | Pass; bloquea |
| Estado detenido sin marcador | `test_deleted_marker_but_stopped_budget_state_still_blocks` | Pass; bloquea |
| Configuración incompatible | `test_valid_checkpoint_auto_resume_continues_and_incompatible_config_fails` | Pass; ValueError |
| Override por variable de entorno | `test_environment_variable_cannot_enable_override` | Pass; sin efecto |
| Parada colectiva Gloo | `test_distributed_stop_coordination_simulated.py` (2 ranks) | Pass; `any_rank_true` + broadcast consistentes |
| Parada detectada solo en otro rank | `test_peer_rank_stop_blocks_every_rank` | Pass; el mensaje del peer bloquea a todos |
| Fallo de comunicación colectiva | `test_collective_communication_failure_fails_closed` | Pass; `preventive_stop_coordination_failed` |
| Excepción de presupuesto/autorización en un rank | `test_rank_authorization_exception_blocks_instead_of_continuing` | Pass; bloquea en vez de continuar |
| Discrepancia checkpoint/presupuesto | `test_resume_rejects_checkpoint_ahead_of_budget_state`; `test_resume_source_budget_state_must_not_lag_checkpoint`; `test_resume_target_budget_state_must_not_lag_checkpoint` | Pass; fail-closed en destino y origen |
| Estado presupuestario incompleto | `test_incomplete_budget_state_is_not_treated_as_absent`; `test_stopped_budget_state_without_last_step_still_blocks` | Pass; fail-closed |
| Timestamp/path del marcador inválidos | `test_marker_timestamp_must_be_timezone_aware_iso`; `test_marker_directory_fails_closed`; `test_dangling_marker_symlink_fails_closed` | Pass; fail-closed |
| Checkpoint copiado sin marcador/estado | `test_checkpoint_copied_without_marker_or_budget_state_is_still_blocked`; `test_checkpoint_embedded_stop_requires_override_even_in_clean_directory` | Pass; flag embebido + override/journal |
| Selección de checkpoint | `test_discovery_prefers_highest_verified_step_over_newer_mtime`; `test_discovery_skips_incomplete_highest_step` | Pass; mayor step verificado |
| Argumentos CLI contradictorios/no finitos | `test_cli_rejects_resume_and_auto_resume_together`; `test_negative_or_non_finite_budget_arguments_are_rejected`; `test_launch_builder_rejects_resume_and_auto_resume_together` | Pass; error antes de entrenar |
| Marcador antes de preflight | `test_cli_marker_stop_happens_before_preflight` | Pass; `run_preflight` no se llama |
| Ejecución programática legacy | `test_legacy_fixture_programmatic_execute_is_disabled` | Pass; bloqueada |

No se cuentan pruebas repetidas como evidencia independiente: la matriz cita la prueba que cubre cada combinación; los totales de suites se reportan una sola vez por comando.

### 15.5 Separación de estado de validación
- **Validado localmente (CPU):** validación/registro del marcador, bloqueo temprano de CLI antes de preflight, bloqueo de rutas directa/auto-resume, corrupción e incompletitud de marcador/estado (incluido timestamp no-ISO/naive y estado sin `last_step`), override con referencia, persistencia del marcador, flag de parada embebido en checkpoint copiado, selección por mayor step verificado, discrepancia checkpoint/presupuesto en destino y origen, flags CLI contradictorios/no finitos, ejecución legacy deshabilitada, compilación y suites indicadas.
- **Simulado:** coordinación de parada con Gloo/CPU 2 ranks y unitarias del guard colectivo con fallo de comunicación inyectado; DCP/publicación/retención y S3 `moto` ya existentes (no repetidos aquí como evidencia nueva).
- **Revisado por código:** `launch`/`worker`/`run_metadata`, rutas alternativas y ausencia de variables de entorno que autoricen override.
- **Pendiente HW/infra real:** NCCL/CUDA/BF16; fallo real de rank/nodo/red; rank que deja de responder (timeout local no demuestra recuperación distribuida real); interrupción durante collective/checkpoint; FS de marcador/presupuesto compartido multi-nodo; S3/R2 real; facturación GPU.ai. **Estos aspectos permanecen bloqueados hasta validación real.**
- **Límite del flag embebido:** solo los checkpoints guardados en la frontera de parada llevan `metrics.budget_preventive`; un checkpoint anterior copiado sin marcador/estado no puede distinguirse de uno normal, por lo que la visibilidad del marcador/estado sigue siendo el control primario.

**Preparación: 72% (sin incremento).** La evidencia nueva es local/simulada y no acredita hardware, proveedor ni servicios reales.
