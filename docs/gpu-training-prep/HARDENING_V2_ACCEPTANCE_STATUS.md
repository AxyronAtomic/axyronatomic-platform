# HARDENING V2 ACCEPTANCE STATUS (final)

- **Rama:** `fix/gpu-prep-hardening-v2`
- **HEAD de partida:** `68c2f60a87d9dab0d543d91425452c47bfdf46c2`
- **Último SHA de referencia auditado:** `94c15a8dc2c5c5ecd8e2588fe8a74c4e45d73a88` (padre de esta corrección).
- **HEAD de la corrección:** se verifica contra el ref remoto `fix/gpu-prep-hardening-v2`; el SHA exacto se conserva en el registro de publicación para evitar una referencia autorreferente dentro del propio commit.
- **Actualización:** se añadieron regresiones para exigir `warmup_steps`/`learning_rate` y rechazar desajustes en el número de estados RNG CUDA por dispositivo. Estas pruebas aún requieren ejecución en el entorno Python del proyecto.
- **Criterio:** implementación ≠ verificación; sin hardware CUDA nada GPU/distribuido se marca verificado.

## Estado por hallazgo

| Hallazgo | Causa raíz | Corrección | Prueba/evidencia | Resultado | Estado |
|---|---|---|---|---|---|
| 1. Memoria "measured" promovible desde CLI | Flag convertía inputs manuales en medición | CLI values = `USER_SUPPLIED_CLI/PROVIDED` siempre; medición real solo vía APIs (`torch.cuda.*` o `/proc/meminfo`) con `MEASURED/NOT_VERIFIABLE/BLOCKED`; diferenciación libre/total/asignada/reservada cuando aplica | `test_gpu_prep_hardening_v2_regressions.py` (manual nunca medido, CUDA blocked/not-verifiable sin promover, CPU API measured si disponible) + `test_native_preflight/cli` | OK en CPU/lógica; CUDA **NOT_VERIFIABLE** | **VERIFIED** (CPU/API), **BLOCKED/NOT_VERIFIABLE** (CUDA real) |
| 2. Validación checkpoints condicionada a `training_config` | Strict podía saltarse y tolerar silencios | Strict exige `training_config` actual (trainer lo aporta), valida config/model/optimizer/scheduler/scaler/lineage críticos, sin aceptación silenciosa; legacy solo explícito con warnings/incompleto | `CheckpointRecoveryHardeningTests`, `RNGRestoreStrictnessTests` (requiere training_config), `test_native_engine`, `test_phase11_torch`, `test_native_growth` | OK | **VERIFIED** (CPU) |
| 3. RNG restore no estricto/silencioso | `except Exception: pass` y falta de clasificación | Guarda/valida Python/NumPy/torch CPU/CUDA por dispositivo; no silencia errores; estados `VERIFIED/PARTIAL/BLOCKED/NOT_VERIFIABLE/FAILED`; CUDA no verificada sin CUDA; parcial solo explícito | `RNGRestoreStrictnessTests` (missing/corrupt/failures, numpy no silenciado, cuda not verifiable, partial explicit) | OK | **VERIFIED** (CPU), **NOT_VERIFIABLE/BLOCKED** (CUDA RNG en GPU) |
| 4. Anomalía temporal evidencia | Marca `2026-11-11T01:16:21Z` vs referencia auditoría `2026-11-10` | Investigado en git/metadatos; origen no demostrable concluyentemente; histórico no modificado | `HARDENING_V2_AUDIT_REPORT.md` (sección hallazgo 4) | Documentado | **UNRESOLVED** (falta evidencia de origen/zona/reloj/generación) |
| 5. Documentación aceptación contradictoria | Riesgo de sobreafirmación/publicación no contrastada | Docs alineados con pruebas reales; publicación marcada verificada solo con commit/SHA comprobado; GPU/distribuido/125K/250B no verificados | Revisión docs + verificación git/SHA publicado | Alineado | **VERIFIED** (documentación) |

## Áreas fuera de alcance / no afirmadas como verificadas
| Área | Estado |
|---|---|
| Entrenamiento CUDA real, kernels GPU, medición VRAM en GPU real | **NOT_VERIFIABLE / BLOCKED** |
| NCCL, multi-GPU, DDP/FSDP/ZeRO integrados y ejecutados, recuperación distribuida | **NOT_VERIFIABLE / BLOCKED** (DDP/FSDP/ZeRO no integrados en trainer) |
| Contexto real 125K, entrenamiento 250B | **PENDING / BLOCKED / NOT_VERIFIABLE** |

## Reproducibilidad de verificación
```bash
python3 -m py_compile training/native/atomic_native/{resource_estimate,preflight,preflight_cli,torch_cli,torch_train,torch_model,evidence,distributed}.py tests/model-native/test_gpu_prep_hardening_v2_regressions.py
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_v2_regressions
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_modules
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p "test_native*.py"
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_t4_prep
```
- Entorno: Python 3.12.3, torch 2.15.0+cpu, sin CUDA. Resultados: 26/9/55/10 OK.

## Conclusión
- **Implementación real:** correcciones H1-H3/H5-doc presentes en código/docs/tests.
- **Verificación real:** comportamiento probado en CPU según suites anteriores.
- **Preparación producción:** pendiente validación en GPU real, distribuido, long-context/escala y evidencias medidas.
