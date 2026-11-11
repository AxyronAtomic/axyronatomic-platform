# HARDENING V2 ACCEPTANCE STATUS

- **Rama:** `fix/gpu-prep-hardening-v2` (base publicada `7e455802d2383d1cfbcaf1ecaa14bbeef366a3f6`, sin reescritura; commits V2 adicionales encima).
- **Criterio:** `IMPLEMENTADO/VERIFICADO` solo con evidencia ejecutada en este entorno; sin GPU nada CUDA/multi-GPU/dispatch real se marca verificado.

## Resumen por requisito

| # | Requisito | Estado | Evidencia / nota |
|---|---|---|---|
| 1 | Estimador conservador: no asumir memoria reducida flash/efficient/xFormers sin ejecución real verificada | **IMPLEMENTADO / VERIFICADO (CPU, lógica)** | `resource_estimate.py` (backend effective_verified gate, quadratic conservative for unverified/sdpa, warnings). Tests: `test_gpu_prep_hardening_v2_regressions.EstimatorBackendSafetyTests`, `test_native_engine`, suites nativas. Kernel dispatch real **NO VERIFICABLE** sin CUDA. |
| 2 | Preflight: sin detección forzada a CPU, dispositivo objetivo, diferenciar estimado CPU/GPU y memoria medida | **IMPLEMENTADO / VERIFICADO (CPU, lógica/CLI)** | `preflight.py/preflight_cli.py/torch_cli.py` (`--device`, `--memory-measured`, `estimate_scope`, `memory_source`, clases measured vs provided). Tests: `PreflightTargetDeviceTests`, `test_native_preflight`, `test_native_torch_preflight_cli`. Medición CUDA real **NO VERIFICABLE**. |
| 3 | Checkpoint recovery: rechazar si faltan scheduler/optimizer/scaler requeridos; validar compatibilidad config; no continuar silenciosamente | **IMPLEMENTADO / VERIFICADO (CPU)** | `torch_train.py` (errores explícitos, compat crítica, scaler/scheduler requeridos, legacy solo explícito, RNG restore explícito). Tests: `CheckpointRecoveryHardeningTests`, `test_phase11_torch`, `test_native_engine` (resume/scaler/config). RNG CUDA/multi-GPU **NO VERIFICABLE**. |
| 4 | Pruebas específicas de los 3 problemas, regresiones y checkpoints históricos | **IMPLEMENTADO / VERIFICADO** | `tests/model-native/test_gpu_prep_hardening_v2_regressions.py` (16 tests) + suites existentes relevantes ejecutadas OK. |
| 5 | `distributed.py` y documentación con estados diferenciados; no afirmar DDP integrado en trainer | **IMPLEMENTADO / VERIFICADO (CPU, lógica/reportes)** | `distributed.py` reporta detection/preparation/initialization/implementation/execution/verification; `ddp_integrated_in_trainer=false`, estados NOT_VERIFIED/NO_EJECUTADO. Tests: `DistributedStateSeparationTests`. Ejecución DDP/FSDP/ZeRO real **BLOQUEADO/NO VERIFICADO**. |
| 6 | Investigar fecha futura evidencia anterior; documentar causa o no verificable; no falsificar | **IMPLEMENTADO / VERIFICADO (investigación documental)** | `evidence-base-smoke.json` timestamp `2026-11-11T01:16:21Z` en commit `b1ac5aa` (01:18:59Z) — no futuro respecto al commit; causa exacta no concluyente con git, consistente con generación previa al commit o skew menor. Registro histórico **no modificado**. Detalle en `HARDENING_V2_AUDIT_REPORT.md`. |
| 7 | Documentos obligatorios V2 | **IMPLEMENTADO** | `docs/gpu-training-prep/HARDENING_V2_AUDIT_REPORT.md`, `docs/gpu-training-prep/HARDENING_V2_ACCEPTANCE_STATUS.md`. |
| 8 | Pruebas relevantes, diff revisado, sin secretos | **VERIFICADO** | Suites listadas OK (CPU). `git diff` acotado; escaneo de patrones sensibles en diff: sin hallazgos. |
| 9 | Publicar nuevos commits solo en `fix/gpu-prep-hardening-v2` | **PENDIENTE DE EJECUCIÓN EN ESTE PASO** | Se realizará tras commit(s) locales; sin PR/merge. |

## Estados de aceptación (áreas)

| Área | Estado | Nota |
|---|---|---|
| Estimador memoria/atención | **IMPLEMENTADO / PARCIAL-VERIFICADO** | Lógica conservadora y cuadrática verificada en CPU; backend efectivo/picos GPU **NO VERIFICABLE**. |
| Preflight | **IMPLEMENTADO / PARCIAL-VERIFICADO** | Dispositivo/medido-vs-estimado verificado; ajuste real GPU **BLOQUEADO**. |
| Checkpoints/reanudación | **IMPLEMENTADO / VERIFICADO (CPU)** | Rechazos/compat/histórico explícito cubiertos; CUDA/multi-GPU **NO VERIFICABLE**. |
| Pruebas automatizadas | **VERIFICADO** | Regresiones + suites nativas/t4 relevantes en verde (CPU). |
| Evidencias | **IMPLEMENTADO / PARCIAL** | Investigación documentada, histórico intacto; esquema v2 en `evidence.py`; sin mediciones GPU reales. |
| DDP | **IMPLEMENTADO (detección/prep/helpers CPU) / NO INTEGRADO / NO VERIFICADO** | No integrado en trainer; ejecución real **BLOQUEADO**. |
| FSDP / ZeRO | **NO INTEGRADO / NO VERIFICADO / BLOQUEADO** | Solo estado/preparación documental en distributed report. |
| Contexto 125K | **NO IMPLEMENTADO / NO VERIFICADO / BLOQUEADO** | Sin soporte/validación long-context real. |
| Escalabilidad 250B | **NO VALIDADO / BLOQUEADO** | Estimaciones teóricas sujetas a medición real. |

## Comandos de reproducción (entorno usado)
```bash
# tests (CPU, /tmp/ax-venv, torch 2.15.0+cpu)
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m py_compile training/native/atomic_native/{resource_estimate,preflight,preflight_cli,torch_cli,torch_train,torch_model,evidence,distributed}.py tests/model-native/test_gpu_prep_hardening_v2_regressions.py
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_v2_regressions
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_modules
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_native_engine tests.model-native.test_phase11_torch
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_native_preflight tests.model-native.test_native_torch_preflight_cli
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p "test_native*.py"
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_t4_prep
```

## Riesgos/limitaciones residuales
- Sin mediciones GPU reales, estimaciones pueden subestimar/sobreestimar; validación de kernels/VRAM/throughput pendiente.
- Resume distribuido/sharded y entrenamiento DDP/FSDP/ZeRO no implementados en trainer.
- Long-context 125K y escala 250B fuera de capacidad validada actual.
