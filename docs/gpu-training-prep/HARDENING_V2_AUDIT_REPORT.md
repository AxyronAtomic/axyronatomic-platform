# HARDENING V2 AUDIT REPORT (final)

- **Rama:** `fix/gpu-prep-hardening-v2` (sin reescritura, commits añadidos sobre publicados previos)
- **HEAD de partida (misión):** `68c2f60a87d9dab0d543d91425452c47bfdf46c2`
- **Entorno de verificación:** Linux, Python 3.12.3, CPU-only (`cuda_available:false`, sin `nvidia-smi`), `torch 2.15.0+cpu` (`/tmp/ax-venv`, `PYTHONPATH=training/native`).
- **Restricciones:** sin GPU/contratación, sin deploy/infra/Docker, sin PR/merge, sin modificar `main/master` ni ramas previas, sin secretos, sin publicar pesos, sin borrar datos/checkpoints.

## Hallazgos y correcciones

### Hallazgo 1 — Mediciones reales de memoria
- **Causa raíz:** `--memory-measured` permitía promover valores CLI/manuales a "medidos".
- **Corrección (`resource_estimate.py`, `preflight.py`, `preflight_cli.py`, `torch_cli.py`):**
  - Valores CLI (`--total-memory-gib/--free-memory-gib`) se clasifican siempre como `USER_SUPPLIED_CLI`/`PROVIDED` (`measurement_state=PROVIDED`, `is_measured=false`, clase `user_supplied_memory_fit_estimate`); **ningún valor manual puede terminar como MEASURED**.
  - `--measure-device-memory` intenta medición real vía APIs de runtime: CUDA (`torch.cuda.mem_get_info`, `memory_allocated/reserved`, total/free) -> `MEASURED` solo si la API responde; sin CUDA/dispositivo compatible -> `BLOCKED`/`NOT_VERIFIABLE`. RAM sistema vía `/proc/meminfo` (MemTotal/MemAvailable) -> `MEASURED` si disponible, si no `NOT_VERIFIABLE`.
  - Se diferencia memoria libre/total/asignada/reservada cuando corresponde; estimaciones teóricas separadas de mediciones reales y de valores provistos.
- **Pruebas:** `tests/model-native/test_gpu_prep_hardening_v2_regressions.py::PreflightTargetDeviceTests` (manual nunca medido, medición CUDA bloqueada/no verificable sin promover usuario, medición CPU por API cuando disponible).
- **Resultado:** **VERIFIED (CPU/lógica y API sistema)**. Medición CUDA real: **NOT_VERIFIABLE/BLOCKED** en este entorno.

### Hallazgo 2 — Validación estricta de checkpoints
- **Causa raíz:** validación crítica condicionada a `training_config` omitido y tolerancias silenciosas.
- **Corrección (`torch_train.py`):**
  - `load_training_checkpoint(..., strict_resume=True)` exige `training_config` actual (error explícito si falta); el trainer interno pasa su `training_config` efectivo en resume.
  - Validación estricta de parámetros críticos checkpoint↔config actual (precision, grad_accum_steps, scheduler_type, max_grad_norm, min_lr_ratio, grad_checkpointing, batch_size, sequence_length, corpus_verified), consistencia modelo/config/hash/lineage, optimizer requerido, scheduler requerido/restaurable si se provee, scaler requerido+estado cuando FP16/config lo exige; rechaza scaler no aplicable.
  - No acepta silenciosamente checkpoints incompletos en modo estricto. Compatibilidad heredada solo explícita (`allow_legacy_incomplete=True`, `strict_resume=False`) con advertencias e incompletitud registrada (`is_reproducible_resume=false`).
- **Pruebas:** `CheckpointRecoveryHardeningTests`, `RNGRestoreStrictnessTests` (requiere training_config), `test_native_engine.py`, `test_phase11_torch.py`, `test_native_growth.py` (legacy explícito).
- **Resultado:** **VERIFIED (CPU)**. Recuperación distribuida/sharded: **NOT_VERIFIABLE/BLOCKED**.

### Hallazgo 3 — Restauración estricta del estado RNG
- **Causa raíz:** restauración podía ignorar errores (NumPy `except Exception: pass`) y no validar presencia/resultado estrictamente.
- **Corrección (`torch_train.py`):**
  - Guarda estados disponibles (Python, NumPy, PyTorch CPU, CUDA por dispositivo cuando aplica) y registra captura/errores de captura.
  - Recuperación estricta: valida presencia/restauración; **no ignora excepciones** (NumPy/torch/CUDA fallos -> error explícito). Sin CUDA, no declara restauración RNG CUDA verificada (`NOT_VERIFIABLE/BLOCKED`).
  - Diferencia `VERIFIED`/`PARTIAL`/`BLOCKED`/`NOT_VERIFIABLE`/`FAILED` en `recovery.rng` y `reproducibility_state`; recuperación parcial solo si se permite explícitamente y se registra.
- **Pruebas:** `RNGRestoreStrictnessTests` (ausentes, corruptos, fallo NumPy no silenciado, CUDA no verificable sin CUDA, parcial explícito incompleto).
- **Resultado:** **VERIFIED (CPU)**. Restauración RNG CUDA en GPU real: **NOT_VERIFIABLE/BLOCKED**.

### Hallazgo 4 — Anomalía de fechas y trazabilidad
- **Investigación:** evidencia histórica `evidence/gpu-training-prep/hardening-cpu-evidence/evidence-base-smoke.json` tiene `timestamp_utc: 2026-11-11T01:16:21Z` (commit contenedor `b1ac5aa430ca4536f950afb8cbc44de57076ad31`, Author/CommitDate `2026-11-11 01:18:59 +0000`, `commit` referenciado `b5e17cdd...`). Fecha actual de referencia de esta auditoría: `2026-11-10`.
- **Hallazgo:** la marca `2026-11-11T01:16:21Z` es posterior a la fecha de referencia (`2026-11-10`) y su origen no puede demostrarse completamente con metadatos disponibles (posibles causas: reloj del sistema, zona horaria, generación previa, o desfase); no hay evidencia suficiente para atribución concluyente.
- **Estado:** **UNRESOLVED** (no se modifica ni falsifica la marca histórica). Falta evidencia: hora/zona del sistema de ejecución original, logs de generación de la evidencia, y trazabilidad completa de procedencia.
- **Acción:** registro histórico intacto; discrepancia documentada.

### Hallazgo 5 — Documentación de aceptación
- **Corrección:** este reporte y `HARDENING_V2_ACCEPTANCE_STATUS.md` actualizados para reflejar correcciones/pruebas reales y estados finales. Publicación de rama marcada verificada solo tras comprobar commit/SHA publicado. Sin marcar como verificados: entrenamiento CUDA real, kernels GPU, VRAM GPU real, NCCL, multi-GPU, DDP/FSDP/ZeRO integrados/ejecutados, recuperación distribuida, contexto real 125K, entrenamiento 250B (todos **PENDING/BLOCKED/NOT_VERIFIABLE**).

## Pruebas ejecutadas (comandos y resultados)
- `python3 -m py_compile training/native/atomic_native/{resource_estimate,preflight,preflight_cli,torch_cli,torch_train,torch_model,evidence,distributed}.py tests/model-native/test_gpu_prep_hardening_v2_regressions.py` — **OK**
- `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_v2_regressions` — **26 OK**
- `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_modules` — **9 OK**
- `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p "test_native*.py"` — **55 OK**
- `PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_t4_prep` — **10 OK**
- Escaneo de secretos en diff/staged (patrones `AKIA`, `ghp_`, `sk-*`, claves privadas, `password/token=`): **sin hallazgos**.

## Límites
- Sin GPU/CUDA real: mediciones CUDA, kernels, VRAM pico, NCCL/multi-GPU, DDP/FSDP/ZeRO ejecución/recovery, RNG CUDA verificado, 125K/250B no verificables.
- DDP/FSDP/ZeRO no integrados en trainer; recuperación distribuida no implementada/validada.
- Estimaciones son teóricas/proxy; mediciones solo cuando API runtime disponible y reportada como tal.
