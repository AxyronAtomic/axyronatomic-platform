# Estado de criterios de aceptación (evidencia)

| Criterio | Estado | Evidencia | No ejecutado / motivo |
|---|---|---|---|
| 1. Auditoría completa del motor | IMPLEMENTADO | `docs/gpu-training-prep/AUDIT_AND_PREP_REPORT.md` secciones 1-3 | - |
| 2. Entrenamiento pequeño reproducible | VERIFICADO | `tests/model-native/smoke_native_pipeline.py` OK; `evidence/gpu-training-prep/cpu-smoke-run/` (train/resume/infer/eval) | - |
| 3. Compatibilidad GPU comprobada cuando haya hardware disponible | BLOQUEADO | `hardware_cli` reporta `cuda_available:false`, sin nvidia-smi; checks/memory path en código | Sin GPU en entorno |
| 4. Configuración de precisión mixta | IMPLEMENTADO / PARCIAL | `precision fp16/bf16` en trainer/CLI, scaler fp16 CUDA; tests previos bf16 CPU; grad checkpointing integrado | Sin validación bf16/fp16 en GPU real |
| 5. Gestión de memoria | IMPLEMENTADO / PARCIAL | `resource_estimate.py`, preflight, memory check CUDA, `--grad-checkpointing` | Pico real no medido |
| 6. Checkpoints íntegros | VERIFICADO | SHA-256 manifests, `read_training_checkpoint` verifica; tests checkpoint + manifests en run | - |
| 7. Reanudación verificada | VERIFICADO | Resume 2→3 pasos en evidencia CPU | Interrupción abrupta en GPU real no probada |
| 8. Inferencia funcional | VERIFICADO | `infer_cli` sobre checkpoint verificado | Rendimiento/KV cache no optimizado |
| 9. Evaluación reproducible | VERIFICADO | `eval_cli` reporte JSON; tests `test_native_evaluation.py` en suite nativa | Benchmarks externos no incluidos |
| 10. Preparación distribuida demostrada o limitaciones documentadas | PARCIAL | `distributed_cli`, recomendaciones en estimador/docs; limitaciones explícitas | DDP/FSDP/ZeRO no implementado/validado |
| 11. Arquitectura de contexto largo diseñada y evaluada según pruebas disponibles | PARCIAL | Config acepta 125K, análisis de gaps (positional encoding absoluto, sin KV cache, atención estándar) | Sin pruebas 125K ni RoPE/atención eficiente |
| 12. Estimación de recursos y costes | IMPLEMENTADO | `ECONOMIC_FEASIBILITY.md` con escenarios y supuestos teóricos | Mediciones reales ausentes |
| 13. Pruebas automatizadas | VERIFICADO (parcial) | 55 tests `test_native_*.py` + smoke pipeline + preflight/torch tests OK | CI completa Node/integration no ejecutada aquí |
| 14. Documentación operativa para contratar GPU posteriormente | IMPLEMENTADO | `GPU_DEPLOYMENT_RUNBOOK.md`, `configs/gpu-providers/*` | No validado en proveedor real |
