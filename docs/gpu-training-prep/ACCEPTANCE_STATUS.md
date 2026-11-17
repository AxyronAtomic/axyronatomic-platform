> **HISTORICAL ACCEPTANCE SNAPSHOT:** this record reflects an earlier CPU/local test cycle and must not be used as current project status or GPU provider instructions. Current provider: GPU.ai only; maximum GPU budget: 25 USD. Current global progress: docs/PROJECT_PROGRESS.md. Current runbook: GPU_TRAINING_RUNBOOK.md.

# Estado de criterios de aceptación (evidencia)

> **Actualización 2026-11-11 (rama `fix/gpu-preflight-streaming-remediation`):** el entrenamiento ya consume splits JSONL verificados en streaming, el tokenizer tiene aprendizaje incremental y tokens especiales opcionales, y el preflight no admite bypass. La suite nativa suma **290 tests OK** en CPU. Ver `STREAMING_PREFLIGHT_REMEDIATION_REPORT.md`. Las filas de GPU real siguen bloqueadas.

| Criterio | Estado | Evidencia | No ejecutado / motivo |
|---|---|---|---|
| 1. Auditoría completa del motor | IMPLEMENTADO | `docs/gpu-training-prep/AUDIT_AND_PREP_REPORT.md` secciones 1-3 | - |
| 2. Entrenamiento pequeño reproducible | VERIFICADO (CPU) | Smoke CPU + `test_streaming_training.py`; no hay run GPU ni modelo representativo | GPU real pendiente |
| 3. Compatibilidad GPU comprobada cuando haya hardware disponible | BLOQUEADO | `hardware_cli` reporta `cuda_available:false`, sin nvidia-smi; checks/memory path en código | Sin GPU en entorno |
| 4. Configuración de precisión mixta | IMPLEMENTADO / PARCIAL | `precision fp16/bf16` en trainer/CLI, scaler fp16 CUDA; tests previos bf16 CPU; grad checkpointing integrado | Sin validación bf16/fp16 en GPU real |
| 5. Gestión de memoria | IMPLEMENTADO / PARCIAL | `resource_estimate.py`, preflight, memory check CUDA, `--grad-checkpointing` | Pico real no medido |
| 6. Checkpoints íntegros | VERIFICADO | SHA-256 manifests, `read_training_checkpoint` verifica; tests checkpoint + manifests en run | - |
| 7. Reanudación verificada | VERIFICADO (CPU) | Resume de streaming con `dataset_state`, RNG y scheduler; tests de estado ausente/corrupto | Interrupción abrupta en GPU real no probada |
| 8. Inferencia funcional | VERIFICADO | `infer_cli` sobre checkpoint verificado | Rendimiento/KV cache no optimizado |
| 9. Evaluación reproducible | VERIFICADO | `eval_cli` reporte JSON; tests `test_native_evaluation.py` en suite nativa | Benchmarks externos no incluidos |
| 10. Preparación distribuida demostrada o limitaciones documentadas | PARCIAL | DDP/FSDP implementados en código y CPU; `distributed_cli`; FSDP resume no verificado | Multi-GPU/NCCL y resume FSDP no validados |
| 11. Arquitectura de contexto largo diseñada y evaluada según pruebas disponibles | PARCIAL | Presets con RoPE/RMSNorm/SwiGLU/GQA/KV cache y arnés progresivo | Sin modelo entrenado ni benchmark 125K real |
| 12. Estimación de recursos y costes | IMPLEMENTADO | `ECONOMIC_FEASIBILITY.md` con escenarios y supuestos teóricos | Mediciones reales ausentes |
| 13. Pruebas automatizadas | VERIFICADO (CPU) | **290 tests** `tests/model-native/test_*.py` OK con `torch 2.15.0+cpu` | CI completa Node/integration y GPU no ejecutadas aquí |
| 14. Documentación operativa para contratar GPU posteriormente | IMPLEMENTADO | `GPU_DEPLOYMENT_RUNBOOK.md`; plantillas de proveedores alternativos retiradas (GPU.ai exclusivo) | No validado en proveedor real |
