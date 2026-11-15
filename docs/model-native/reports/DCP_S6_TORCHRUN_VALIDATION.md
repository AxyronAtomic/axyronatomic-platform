# DCP S6 torchrun validation (experimental)

## Estado
**BLOCKED / NO COMPLETADO (S6 C1).** No se demuestra restauración colectiva (`torch.distributed.checkpoint.load`) en el entorno probado. `distributed_resume_not_verified` permanece activo. DCP experimental **no integrado** en producción.

## Entorno (últimas corridas instrumentadas)
```json
{
  "backend": "gloo",
  "cuda_available": false,
  "platform": "Linux-6.8.0-147-generic-x86_64-with-glibc2.39",
  "python": "3.12.3 (main, Aug 31 2026, 10:18:26) [GCC 13.3.0]",
  "torch": "2.15.0+cpu",
  "torch_git_version": "d0f2af8b66b20da4baa50644c0cd3f887a2eae2e",
  "torch_cuda": null,
  "world_size": 2,
  "launcher": "torchrun --standalone --nnodes=1 --nproc_per_node=2"
}
```

## Evidencia
- Logs principales: `docs/model-native/reports/dcp_s6_logs/rank_0.jsonl`, `rank_1.jsonl`.
- Logs internos `dcp_experimental.load_dcp_experimental_dir`: `docs/model-native/reports/dcp_s6_logs/dcp_internal_rank_0.jsonl`, `dcp_internal_rank_1.jsonl` (último evento observado en corridas: `DCP_LOAD_CALL_START`, sin `DCP_LOAD_CALL_COMPLETE`).
- Diagnóstico aislado: `docs/model-native/reports/dcp_s6_logs/diag_flat_rank_0.jsonl`, `diag_flat_rank_1.jsonl` (llegan a `LOAD_FLAT_START`, no completan load/paridad en el flujo probado).
- Script de validación: `training/native/scripts/validate_dcp_s6_torchrun.py` (con broadcast de `published_path` entre ranks). Diagnóstico: `training/native/scripts/diag_dcp_load_flat.py`.

## Cronología resumida (carrera representativa)
- Init PG, save colectivo, publicación (broadcast), verify de manifiesto/hashes, barreras `AFTER_SAVE`/`AFTER_VERIFY`: PASS en ambos ranks.
- `RESTORE_START` y entrada a `load_dcp_experimental_dir` hasta `DCP_LOAD_CALL_START`: ambos ranks.
- No hay cierre de `DCP_LOAD_*` ni `STATE_PARITY_*` ni `PROCESS_GROUP_DESTROYED` limpio registrado tras ese punto en las corridas analizadas; `torchrun` finaliza por timeout/cleanup elástico.

## Causa (resumen)
Cuelgue/bloqueo colectivo dentro de `torch.distributed.checkpoint.load` en este stack (ver análisis completo). No se demuestra fallo por desajuste de broadcast tras la corrección del validador.

## Notas
- No se integró DCP en `torch_train.py`. No se retiró `distributed_resume_not_verified`.
- Ver detalle completo: `docs/model-native/reports/DCP_S6_ROOT_CAUSE_ANALYSIS.md`.
