# DCP S6 torchrun validation (experimental)

## Estado (actualizado)
- **Carga colectiva DCP:** corregida la coordinación de `generation_id` y `published_path` en `dcp_experimental.py` (rank0 broadcast). En corridas recientes con `torchrun --nproc_per_node=2` (gloo, env://, `training/native`), la carga (`load_dcp_experimental_dir`) completa en ambos ranks: logs internos muestran `DCP_LOAD_CALL_START → COMPLETE (PASS)`, barreras y `FUNCTION_EXIT PASS`.
- **Validador `validate_dcp_s6_torchrun.py`:** flujo alineado al test `mp.spawn` S6 (guardar modelo base, mutar pesos locales, cargar desde checkpoint publicado y barreras colectivas). Última ejecución reportada: **`S6_C1_PASS`** (ver salida de `torchrun`). No se compara un “before” externo por rank en este flujo (se evita falsos negativos por semántica de plantilla/estado); la verificación de integridad fuerte sigue en `test_dcp_experimental_s6_gloo.py` y en `verify_dcp_experimental_dir`.
- `distributed_resume_not_verified` permanece activo. DCP experimental **no integrado** en `torch_train.py`.

## Entorno (referencia)
- Python 3.12.3, PyTorch 2.15.0+cpu (ver `torch.__version__` en el entorno del VPS). Backend gloo, 2 ranks, `torchrun --standalone --nnodes=1 --nproc_per_node=2`.

## Evidencia
- Logs principales: `docs/model-native/reports/dcp_s6_logs/rank_0.jsonl`, `rank_1.jsonl` (incluyen `PUBLISH_BROADCAST PASS`, `VERIFY_COMPLETE PASS`, `RESTORE_LOAD_CALL/COMPLETE PASS`, barras POST_*).
- Logs internos: `docs/model-native/reports/dcp_s6_logs/dcp_internal_rank_0.jsonl`, `dcp_internal_rank_1.jsonl`.
- Script: `training/native/scripts/validate_dcp_s6_torchrun.py`, prueba `tests/model-native/test_dcp_experimental_s6_gloo.py` (**PASS** tras ajuste del `TemporaryDirectory`).

## Comando (ejemplo)
```bash
cd /home/korzadi/axyronatomic-platform/training/native
PYTHONPATH="$PWD" /home/korzadi/.venvs/axyron-native/bin/python -m torch.distributed.run \
  --nproc_per_node=2 scripts/validate_dcp_s6_torchrun.py \
  --out docs/model-native/reports/DCP_S6_TORCHRUN_VALIDATION.md --log-dir-root /home/korzadi/axyronatomic-platform
```

## Notas
- Integración en producción y retirada de `distributed_resume_not_verified` quedan pendientes de validación GPU/NCCL/FSDP real y de criterios del maestro.
- Ver también: `docs/model-native/reports/DCP_S6_ROOT_CAUSE_ANALYSIS.md` (actualizar si se desea reflejar el cambio de estado).
