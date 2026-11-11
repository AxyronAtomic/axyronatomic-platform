# HARDENING ACCEPTANCE STATUS

**Rama:** `fix/gpu-training-prep-audit-hardening` (base `b5e17cdd...`)  
**Criterio:** verificado solo con pruebas/evidencias ejecutadas. Código/documentación sin ejecución no se marca como verificado.

| Área | Estado | Evidencia / notas |
|---|---|---|
| Estimador GPU | **IMPLEMENTADO / PARCIAL (CPU)** | `resource_estimate.py` ampliado (teórico/estimado, grad ckpt, batch/seq/precision/accum/attention backend, overhead CUDA proxy, warnings, fit con safety margin). Tests: `test_native_engine` 18 OK, `test_gpu_prep_hardening_modules` 9 OK. **No medido** en GPU real. |
| Preflight | **IMPLEMENTADO / VERIFICADO (CPU)** | `torch_cli --preflight-only` transmite `grad_checkpointing/grad_accum_steps/memory params`; `preflight_cli` flags ampliados; `effective_training_config`, rechazo/flag insuficiente. Tests preflight/torch_cli 7+9 OK, native preflight suite incluida en 55 OK. |
| Gradient checkpointing | **IMPLEMENTADO / VERIFICADO (CPU lógica)** | Flag/modelo/trainer/preflight/estimador integrados; smoke con `--grad-checkpointing` en auditoría previa y tests de configuración/estimación. **Ahorro de VRAM real no medido**. |
| Checkpoints | **IMPLEMENTADO / VERIFICADO (CPU)** | Metadatos enriquecidos (global step, dataset/batch/seq/lr/grad_ckpt, RNG CUDA multi-device cuando aplique), hash/manifest/lineage. Tests checkpoint existentes y suites nativas 55+30 OK. |
| Reanudación | **IMPLEMENTADO / VERIFICADO (CPU parcial)** | Validación de compatibilidad reforzada con errores explícitos, restauración optimizer/scheduler/scaler/RNG. Tests de resume/errores en suites nativas. **CUDA/multi-GPU no verificado**. |
| Pruebas automatizadas | **IMPLEMENTADO / VERIFICADO (CPU relevante)** | Nuevas/actualizadas: `test_gpu_prep_hardening_modules.py`, ajustes `test_native_engine.py`, preflight/torch paths. Ejecutadas: 24 + 18 + 9 + 55 + 30 = suites reportadas OK (algunas solapadas). `t4_prep` 10 OK. |
| Evidencias | **IMPLEMENTADO / PARCIAL** | `evidence.py` + `hardening-cpu-evidence/evidence-base-smoke.json`; separación manifiesto/binario y verificación de disponibilidad/hash. **Binario .pt base no verificado en esta entrega** si ausente (gitignore) — registrado explícitamente. |
| DDP | **IMPLEMENTADO (lógica CPU) / BLOQUEADO (validación real)** | Helpers init/sampler/consistency en `distributed.py`, tests CPU OK. **Sin ejecución multi-GPU/NCCL/grad sync real.** |
| FSDP | **PENDIENTE (diseño/preparación)** | Solo readiness/notas; sin implementación ni wrapping/sharding validado. |
| ZeRO | **PENDIENTE (diseño/preparación)** | Solo consideraciones en estimador/docs; sin integración validada. |
| Contexto 125K | **PENDIENTE (no implementado/validado)** | Arquitectura actual (positional embeddings absolutos, sin KV cache eficiente, sin RoPE/atención long-context validada). Config puede aceptar valores, pero **no hay soporte funcional validado**. Plan progresivo documentado. |
| Escalabilidad 250B | **DISEÑADO (teórico) / NO VALIDADO** | Plan y estimaciones con supuestos/incertidumbre en docs; sin entrenamiento/mediciones. |
| Portabilidad cloud | **IMPLEMENTADO / PARCIAL (documentación+config)** | Runbook/plantillas proveedor, config desacoplada, evidencias portables; **sin ejecución en proveedor externo**. |

## 1. Código implementado
- `training/native/atomic_native/resource_estimate.py` (estimador ampliado)
- `training/native/atomic_native/preflight.py`, `preflight_cli.py`, `torch_cli.py` (propagación preflight/grad ckpt/params)
- `training/native/atomic_native/torch_train.py` (metadatos checkpoint/reanudación, RNG CUDA, validación)
- `training/native/atomic_native/distributed.py` (lógica CPU-testable, init condicional, sampler/consistency)
- `training/native/atomic_native/evidence.py` (registros reproducibles)
- Tests: `tests/model-native/test_gpu_prep_hardening_modules.py`, ajustes `tests/model-native/test_native_engine.py`
- Docs: `HARDENING_AUDIT_REPORT.md`, `HARDENING_ACCEPTANCE_STATUS.md`, actualizaciones de planes/reportes de hardening

## 2. Pruebas ejecutadas
- `unittest`: `test_native_preflight`, `test_native_torch_preflight_cli`, `test_phase11_torch`, `test_native_manifest_flow` (24 OK), `test_native_engine` (18 OK), `test_gpu_prep_hardening_modules` (9 OK), `discover test_native_*.py` (55 OK), `test_t4_prep` (10 OK) — **CPU, torch 2.15.0+cpu, CUDA no disponible**.
- `py_compile` en módulos modificados/añadidos.

## 3. Funcionalidad verificada
- Preflight refleja grad checkpointing y parámetros efectivos; puede señalar/rechazar memoria insuficiente estimada.
- Estimador distingue componentes teóricos/estimados y responde a batch/seq/precisión/grad ckpt.
- Checkpoints/lineage/hash y reanudación con validaciones críticas en flujos CPU probados.
- Utilidades hardware/distributed/evidence ejecutables en CPU; partición de sampler consistente.

## 4. Funcionalidad no verificada
- Cualquier comportamiento dependiente de CUDA/GPU/multi-GPU/NCCL, VRAM pico real, 125K, 250B, kernels long-context, entrenamiento distribuido real.

## 5. Limitaciones
- Proxies de memoria no sustituyen profiling real; arquitectura no apta para 125K/250B; trainer single-process efectivo.
- Evidencia completa requiere binarios `.pt` accesibles y verificados; algunos pueden no estar versionados por tamaño.

## 6. Bloqueos de hardware
- Sin GPU/NCCL/multi-nodo: CUDA, DDP/FSDP/ZeRO real, mediciones de VRAM/throughput, 125K performance **BLOCKED**.

## 7. Riesgos pendientes
- OOM/costes en primera ejecución GPU si estimación subestima; drift de compatibilidad de checkpoints; complejidad distribuida/long-context aún no implementada.

## 8. Costes estimados
- Ver `docs/gpu-training-prep/ECONOMIC_FEASIBILITY.md` y plan actualizado: **solo estimaciones teóricas** con supuestos e incertidumbre; sin cotizaciones inventadas ni recursos contratados.

## 9. Próximos pasos
1. CI completa + revisión. 2. 1 GPU autorizada: smoke, medición real, resume, precisión/grad ckpt. 3. DDP real y después FSDP/ZeRO. 4. RoPE/KV cache/atención eficiente + curriculum 8K→125K. 5. Hitos de escala con datos/mediciones/costes reales.
