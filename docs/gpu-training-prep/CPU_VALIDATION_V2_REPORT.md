# CPU VALIDATION V2 REPORT — AXYRON ATOMIC GPU Preparation Hardening V2

## 1. Fecha y hora de ejecución
- Inicio de validación (UTC, obtenido en VPS): `2026-11-11T02:28:46Z`
- Ejecución de suites: 2026-11-11 (UTC), sesión CPU en VPS.

## 2. VPS y entorno utilizado
- **Host/OS:** Linux `srv1832434`, kernel `6.8.0-147-generic #147-Ubuntu SMP PREEMPT_DYNAMIC Thu Sep 24 11:33:16 UTC 2026`, `x86_64`
- **CPU:** 4 vCPU, `AMD EPYC 9354P 32-Core Processor` (QEMU)
- **RAM:** total 15Gi, disponible ~13Gi al inicio (swap 4.0Gi)
- **Repositorio (ruta):** `/home/korzadi/axyronatomic-platform`
- **Entorno Python:** venv existente `/tmp/ax-venv` (aislado; sin instalaciones globales). `PYTHONPATH=training/native`, `CUDA_VISIBLE_DEVICES=""`
- **NumPy:** no disponible en el venv (relevante para rutas de restauración RNG NumPy no verificables/indisponibles en entorno).

## 3. Rama, SHA descargados y confirmación de origen
- **Remoto:** `origin https://github.com/korzadi/axyronatomic-platform.git` (fetch/push)
- **Rama trabajada:** `fix/gpu-prep-hardening-v2` (exclusiva)
- **HEAD local antes de actualizar:** `94c15a8dc2c5c5ecd8e2588fe8a74c4e45d73a88` (working tree limpio)
- **Actualización:** `git fetch origin` → `94c15a8..ea65269 fix/gpu-prep-hardening-v2 -> origin/fix/gpu-prep-hardening-v2`; `git merge --ff-only origin/fix/gpu-prep-hardening-v2` (fast-forward)
- **SHA descargado/probado (HEAD exacto):** `ea65269f803fdae7b5c25d7888aa3096b0dbaf35`
- **Confirmación:** `git rev-parse HEAD` == esperado; archivos de código/pruebas/docs corresponden a ese commit (`ea65269 docs(native): clarify hardening v2 regression validation state`, `7f689b1 test/native strict resume config and CUDA RNG device mapping`, etc.). No se usaron comandos destructivos; no había cambios locales que preservar.

## 4. Versiones de Python y PyTorch / estado CUDA
- **Python:** 3.12.3
- **PyTorch:** 2.15.0+cpu (`/tmp/ax-venv`)
- **CUDA:** `torch.cuda.is_available() == False`, `torch.version.cuda == None`, `CUDA_VISIBLE_DEVICES=""` (forzado). **Estado CUDA: no disponible (CPU-only).**

## 5. Comandos ejecutados y resultados

| # | Comando | Resultado |
|---|---|---|
| 1 | `cd /home/korzadi/axyronatomic-platform && git branch --show-current && git status --short && git rev-parse HEAD` | rama `fix/gpu-prep-hardening-v2`, limpio, `94c15a8...` |
| 2 | `git fetch origin && git rev-parse origin/fix/gpu-prep-hardening-v2` | fast-forward disponible, remoto `ea65269f803fdae7b5c25d7888aa3096b0dbaf35` |
| 3 | `git merge --ff-only origin/fix/gpu-prep-hardening-v2 && git rev-parse HEAD` | **OK**, HEAD `ea65269f803fdae7b5c25d7888aa3096b0dbaf35` |
| 4 | `uname -a; nproc; free -h; python3 --version` | entorno registrado (arriba) |
| 5 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.version.cuda)"` | `2.15.0+cpu False None` (UserWarning NumPy ausente esperado en este venv) |
| 6 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_v2_regressions` (inicial, HEAD) | **FAIL (6)** — RNG tests: `resume_training_config_mismatch:learning_rate:expected=0.0:got=0.001` antes de alcanzar aserciones RNG (mismatch setup test/checkpoint bajo validación estricta) |
| 7 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_modules` | **OK** — 9 tests, 0.070s |
| 8 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_t4_prep tests.model-native.test_t4_progressive` | **OK** — 25 tests, 8.715s (`plan ok`, sha256 impreso por test) |
| 9 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p "test_native*.py"` (inicial, HEAD) | **FAIL (1 error)** — `test_fp16_checkpoint_round_trip_restores_grad_scaler`: `resume_training_config_missing_current_keys:learning_rate` (strict resume requiere `learning_rate` en config actual) |
| 10 | Correcciones locales de pruebas (ver sección errores/correcciones), sin commits | aplicado |
| 11 | `python3 -m py_compile training/native/atomic_native/{torch_train,preflight,preflight_cli,torch_cli,resource_estimate,distributed,evidence,torch_model}.py tests/model-native/{test_gpu_prep_hardening_v2_regressions,test_native_engine}.py` | **OK** (exit 0) |
| 12 | `rg -n --hidden --glob '!.git' --glob '!**/__pycache__/**' "(AKIA...|ghp_...|github_pat_...|sk-...|-----BEGIN ... PRIVATE KEY-----)" .` | **OK** — sin coincidencias (exit 0), sin mostrar secretos |
| 13 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_v2_regressions` (post-fix) | **OK** — 29 tests, 1.520s |
| 14 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_gpu_prep_hardening_modules` (post-fix) | **OK** — 9 tests |
| 15 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_native_engine` (post-fix) | **OK** — 18 tests, 4.411s |
| 16 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest discover -s tests/model-native -p "test_native*.py"` (post-fix) | **OK** — 55 tests, 10.454s |
| 17 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_phase11_torch tests.model-native.test_phase11_checkpoint tests.model-native.test_phase11_resume_cli tests.model-native.test_phase11_resume_train_cli tests.model-native.test_native_preflight tests.model-native.test_native_torch_preflight_cli tests.model-native.test_phase11_cli` | **OK** — 22 tests, 21.408s (salida JSON esperada de CLIs; ResourceWarnings de archivos temporales en tests, no fallos) |
| 18 | `CUDA_VISIBLE_DEVICES="" PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest tests.model-native.test_t4_prep tests.model-native.test_t4_progressive` | **OK** — 25 tests (ejecutado también inicialmente) |

> Nota: advertencia recurrente `UserWarning: Failed to initialize NumPy` proviene de PyTorch en entorno sin NumPy; no causó fallos de suites.

## 6. Pruebas aprobadas y fallidas (tras correcciones de misión)
- **Aprobadas (ejecuciones finales):** 29 (v2 regressions) + 9 (hardening modules) + 55 (`test_native*.py` discover) + 25 (t4_prep + t4_progressive) = **118 pruebas ejecutadas OK** en suites objetivo; adicionalmente 22 (fase11/preflight/CLI/resume checkpoint set, solapadas parcialmente con `test_native*`) **OK**.
- **Fallidas (final):** **0** en suites ejecutadas.
- **Fallos iniciales (HEAD `ea65269`, antes de corrección de pruebas):** 6 FAIL en `test_gpu_prep_hardening_v2_regressions` + 1 ERROR en `discover test_native*.py` (ver correcciones).

## 7. Pruebas omitidas y motivo
- No se omitieron pruebas intencionalmente para “poner en verde”. No se ejecutó la totalidad de `tests/model-native/*` fuera de las suites relevantes solicitadas (otras pruebas evolution/etc. no forman parte de la misión indicada); suites críticas solicitadas fueron ejecutadas.
- Sin ejecución de pruebas dependientes de CUDA/GPU física, NCCL, multi-GPU, entrenamiento real, o hardware específico (no disponible / fuera de alcance CPU-only).

## 8. Errores encontrados y correcciones realizadas
1. **`test_gpu_prep_hardening_v2_regressions.RNGRestoreStrictnessTests` (6 tests) — mismatch `learning_rate` antes de aserción RNG**  
   - **Causa:** `_make_checkpoint` guardaba con `save_training_checkpoint` (default `learning_rate=0.0`) pero `_base_training_config()` exige `learning_rate=1e-3`; la validación estricta de config (H2, reforzada en HEAD) rechazaba correctamente con `resume_training_config_mismatch:learning_rate:expected=0.0:got=0.001`, impidiendo alcanzar los escenarios RNG (missing/corrupt python/torch, numpy restore, CUDA RNG sin CUDA, device-count mismatch simulado).  
   - **Corrección (local, no commit):** `tests/model-native/test_gpu_prep_hardening_v2_regressions.py` — guardar checkpoint RNG con `learning_rate=1e-3` y sincronizar `manifest['training']/['critical_state']` tras mutaciones de payload para mantener integridad de lectura. Sin debilitar aserciones de seguridad/RNG.  
   - **Regresión:** los mismos 6 tests + nuevo `test_cuda_rng_device_count_mismatch_is_rejected` (mock) pasan verificando los rechazos/estados RNG previstos.  
   - **Re-ejecución:** suite v2 regressions **29/29 OK**.

2. **`test_native_engine.NativeTrainingTests.test_fp16_checkpoint_round_trip_restores_grad_scaler` — `resume_training_config_missing_current_keys:learning_rate`**  
   - **Causa:** la recuperación estricta en HEAD requiere `learning_rate` como clave crítica en `training_config` actual; el test no la incluía en sus bloques de config.  
   - **Corrección (local, no commit):** `tests/model-native/test_native_engine.py` — añadido `learning_rate` a los `training_config` del test (preservando semántica/valores esperados de cada caso).  
   - **Re-ejecución:** `test_native_engine` **18/18 OK**, `discover test_native*.py` **55/55 OK**.

No se detectaron defectos de producto que requirieran corrección de código fuente dentro del alcance; los fallos se debieron a desalineación de fixtures/tests con el endurecimiento estricto introducido en `ea65269`.

## 9. Evidencias obtenidas
- **Checkout/versión:** HEAD `ea65269f803fdae7b5c25d7888aa3096b0dbaf35` verificado; fast-forward desde `94c15a8`.
- **Config estricta checkpoints:** rechazos verificados en v2 regressions (`resume_requires_training_config_in_strict_mode`, claves actuales/almacenadas faltantes incl. `warmup_steps`/`learning_rate`, `resume_training_config_mismatch:*`), checks de modelo/config/optimizer/scheduler, recovery no reproducible si incompleto.
- **RNG:** restauración Python/NumPy/torch CPU, detección de ausentes/corruptos, rechazo en modo estricto, legacy explícito con estado `PARTIAL`/incompleto; NumPy: fallo no silenciado (en entorno sin NumPy se rechaza restauración no verificable en estricto según implementación/tests). 
- **RNG CUDA (simulado, mocks, sin GPU física):** desajuste de número de dispositivos CUDA guardados/disponibles rechazado; estados incompatibles/no verificables sin CUDA manejados; **no** se marca restauración CUDA verificada sin CUDA real. *Prueba simulada, no validación física.*
- **Recursos/memoria:** separación estimada/provista/medida y backends solicitado/disponible/seleccionado/verificado ejercitada por suites de hardening/v2/preflight (CPU).
- **Evidencias/checkpoints:** hashes/manifests/integridad/lineage/estados de recuperación y artefactos ausentes/corruptos cubiertos por suites nativas/hardening; sin declarar verificado binario no disponible.
- **Estático:** `py_compile` OK; escaneo secretos sin coincidencias. Pruebas usan `tempfile.TemporaryDirectory`/rutas temporales según código observado.
- **Integridad git:** `git status` muestra solo cambios locales no comiteados en archivos de test ajustados y este informe (sin commits/push).

## 10. Limitaciones
- Ejecución **exclusivamente CPU** (`torch 2.15.0+cpu`, `cuda_available=False`, `CUDA_VISIBLE_DEVICES=""`).
- **Sin NumPy** en venv: rutas que dependen de NumPy real ejercitadas según disponibilidad; comportamiento de “no verificable/indisponible” observado en entorno.
- No se realizó entrenamiento real, ni pruebas con dependencias externas de red/hardware más allá del entorno local.
- No se ejecutaron suites completas no solicitadas (`tests/model-native` completas fuera de native/t4/hardening/phase11-preflight-cli indicadas).

## 11. Estado final de cada requisito

| Requisito | Estado | Nota |
|---|---|---|
| Actualización desde GitHub y HEAD esperado (`ea65269...`) | **PASS** | fetch + fast-forward verificados |
| Entorno CPU preparado y documentado (sin CUDA, sin deps globales) | **PASS** | torch CPU, `CUDA_VISIBLE_DEVICES=""`, venv aislado |
| Config estricta de checkpoints (ausente/incompleto/incompatible, `learning_rate`/`warmup_steps`/batch/seq/modelo/opt/scheduler, no incompleto como reproducible) | **PASS** | verificado por v2 regressions + suites nativas/phase11 |
| RNG y reproducibilidad (Python/NumPy/PyTorch CPU, ausentes/corruptos, estricto, legacy explícito, PARTIAL cuando aplica) | **PASS** | CPU; NumPy condicionado a disponibilidad del entorno |
| RNG CUDA mediante pruebas simuladas (mocks: device-count mismatch, incompatibles, sin omisión silenciosa, no verificado sin CUDA real) | **PASS** | **simulado/mocked**, no validación física |
| Estimación de recursos (estimada/provista/medida separadas, atención conservadora, backend solicitado/disponible/seleccionado/verificado real) | **PASS** | en CPU/pruebas unitarias; sin evidencia de kernels reales |
| Evidencias y recuperación (hashes, manifests, config/lineage, estados, ausentes/corruptos, no verificar binario no disponible) | **PASS** | por suites ejecutadas |
| Validación estática (`py_compile`, unit/regresión/integración CPU aplicable, escaneo secretos, imports/deps, sin escrituras fuera de temp) | **PASS** | py_compile OK, suites OK, secrets scan limpio |
| Entrenamiento CUDA real | **NOT_VERIFIABLE** | no ejecutado (prohibido/sin GPU) |
| VRAM física | **NOT_VERIFIABLE** | sin GPU |
| Rendimiento de kernels de atención | **NOT_VERIFIABLE** | sin GPU/kernels reales |
| NCCL | **NOT_VERIFIABLE** | sin entorno multi-GPU |
| Entrenamiento multi-GPU | **NOT_VERIFIABLE** | CPU-only |
| DDP/FSDP/ZeRO en ejecución real | **NOT_VERIFIABLE** | no ejecutado |
| Recuperación distribuida real | **NOT_VERIFIABLE** | no ejecutado |
| Contexto de 125K | **NOT_VERIFIABLE** | fuera de alcance/entorno |
| Escalabilidad real a 250B parámetros | **NOT_VERIFIABLE** | fuera de alcance/entorno |

**Estado global CPU de la misión:** **PASS** (validación CPU requerida superada con evidencia reproducible en `ea65269f803fdae7b5c25d7888aa3096b0dbaf35`; pruebas CUDA descritas como simuladas). Objetivos de hardware real permanecen **NOT_VERIFIABLE** en este entorno.

## 12. Cambios locales (no publicados)
- Modificados (ajustes de pruebas para alinear con validación estricta de HEAD, sin commits): `tests/model-native/test_gpu_prep_hardening_v2_regressions.py`, `tests/model-native/test_native_engine.py`
- Añadido (este informe, sin commit): `docs/gpu-training-prep/CPU_VALIDATION_V2_REPORT.md`
- Sin modificaciones a `main`/`master`, sin push, sin PR/merge, sin infra/Docker/servicios, sin datos borrados, sin secretos/.env tocados.
