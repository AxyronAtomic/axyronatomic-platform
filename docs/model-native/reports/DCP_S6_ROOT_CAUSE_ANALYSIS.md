# DCP S6 — Análisis de causa raíz (experimental)

## Entorno observado (evidencia local)
- OS/kernel: Linux 6.8.0-147-generic x86_64 (según salidas de validación).
- Python: 3.12.3 (GCC 13.3.0).
- PyTorch: `2.15.0+cpu` (reportado por `torch.__version__`).
- `torch.version.git_version`: `d0f2af8b66b20da4baa50644c0cd3f887a2eae2e` (verificado en venv).
- `torch.version.cuda`: `None`.
- Backend distribuido en pruebas: `gloo`, `env://`, 2 ranks (`torchrun --standalone --nnodes=1 --nproc_per_node=2`).
- Ruta de trabajo típica: `training/native`, `PYTHONPATH` apuntando a `training/native`.

## Alcance
- Módulo experimental: `training/native/atomic_native/dcp_experimental.py` (no integrado en `torch_train.py`, no usado en producción).
- Scripts: `training/native/scripts/validate_dcp_s6_torchrun.py`, `training/native/scripts/diag_dcp_load_flat.py`.
- Logs: `docs/model-native/reports/dcp_s6_logs/rank_*.jsonl`, `dcp_internal_rank_*.jsonl`, `diag_flat_rank_*.jsonl` (generados en ejecuciones locales del VPS).

## Secuencia de eventos reproducida (resumen)
1. Init PG (`PROCESS_GROUP_READY` PASS, ambos ranks).
2. `write_dcp_staging_experimental` (save colectivo) PASS; publicación atómica/rank0 + broadcast del `published_path` (fix aplicado en validador) PASS.
3. `verify_dcp_experimental_dir` PASS (manifiesto + hashes).
4. Barreras `AFTER_SAVE`, `AFTER_VERIFY` PASS.
5. `RESTORE_START` en ambos ranks; en `dcp_experimental.load_dcp_experimental_dir` se registran: `DCP_LOAD_FUNCTION_ENTER`, `DCP_LOAD_VALIDATE_INPUT/PASS`, `DCP_LOAD_STATE_DICT_PREPARE/PASS`, `DCP_LOAD_STATE_DICT_READY`, `DCP_LOAD_CALL_START`.
6. **No se registran** `DCP_LOAD_CALL_COMPLETE`, `DCP_LOAD_BARRIER_START/COMPLETE`, `DCP_LOAD_POSTPROCESS_*`, `DCP_LOAD_FUNCTION_EXIT` en las corridas observadas. `torchrun`/elastic termina por timeout/cleanup (sigterm/errores de store Gloo en salida), sin `ChildFailedError` con traceback Python útil tras el cuelgue.

## Evidencia de bloqueo (concreta)
- `docs/model-native/reports/dcp_s6_logs/dcp_internal_rank_0.jsonl`: último evento típico `DCP_LOAD_CALL_START` con `checkpoint_id` apuntando a directorio publicado.
- `docs/model-native/reports/dcp_s6_logs/dcp_internal_rank_1.jsonl`: mismo patrón, llega a `DCP_LOAD_CALL_START` y queda sin cierre.
- `docs/model-native/reports/dcp_s6_logs/rank_0.jsonl` / `rank_1.jsonl`: incluyen `RESTORE_START` y no muestran `RESTORE_LOAD_CALL`/`RESTORE_COMPLETE`/`STATE_PARITY_*` en esas corridas.
- Prueba aislada `scripts/diag_dcp_load_flat.py` (save+publish+load con `state_dict_template={"model": ...}`): logs `diag_flat_rank_*.jsonl` muestran `LOAD_FLAT_START` y no completan `LOAD_FLAT_NESTED_CALL/PARITY` → patrón consistente.

## Causa más probable (hipótesis sustentada)
Cuelgue/bloqueo colectivo dentro de `torch.distributed.checkpoint.load(...)` (API `torch.distributed.checkpoint` en PyTorch 2.15.0+cpu, backend gloo, 2 procesos) durante la restauración del checkpoint experimental escrito con `torch.distributed.checkpoint.save(...)` en el mismo flujo. Las etapas previas (init, save, publish, verify, barreras del script) están correctas a nivel de protocolo del validador.

## Hipótesis descartadas o mitigadas
- Desajuste de colectivas por `published_path` distinto entre ranks: corregido con `all_gather_object` en el validador; las corridas posteriores ya no muestran el fallo de secuencia `BARRIER` vs `GATHER` observado en una corrida temprana.
- Fallo temprano de import (`atomic_native`): corregido con `sys.path` en scripts; no se repite en las corridas instrumentadas recientes.
- Verificación de manifiesto/hashes: PASS antes de `load`.

## Hipótesis pendientes (no confirmadas)
- Incompatibilidad de `state_dict_template` / estructura esperada por esta versión exacta de DCP (a pesar de prueba diag con patrón anidado similar al usado en save).
- Limitación o bug conocido de DCP en `torch 2.15.0+cpu` + gloo para este caso de uso.
- Interacción con filesystem/local temp y lectura distribuida en esta configuración.
- Necesidad de pasos adicionales de API no documentados en ejemplos usados.

## Recomendación
1. Reproducir en un entorno con versión de PyTorch/DCP oficialmente recomendada para este flujo (documentar versión elegida) y, si procede, patrón de `load` exacto según esa documentación.
2. Si el cuelgue persiste en entorno “canónico”, clasificar como **BLOCKED por runtime/compatibilidad** para esta combinación y no integrar DCP en producción hasta evidencia PASS multiproceso.
3. Mantener `distributed_resume_not_verified` activo y DCP fuera de `torch_train.py`.

## Referencias en repo
- `training/native/atomic_native/dcp_experimental.py`
- `training/native/scripts/validate_dcp_s6_torchrun.py`
- `training/native/scripts/diag_dcp_load_flat.py`
- `docs/model-native/reports/DCP_S6_TORCHRUN_VALIDATION.md`
