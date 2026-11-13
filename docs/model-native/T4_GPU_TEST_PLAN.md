> **ARCHIVAL EVIDENCE ONLY — 2026-11-13:** Google Colab T4 is no longer the first-training provider. Do not execute this plan or use it as a launch guide. First real training is prepared for OnlineGPU via SSH and persistent volume. See [GPU_TRAINING_RUNBOOK.md](../gpu-training-prep/GPU_TRAINING_RUNBOOK.md) (adjust relative path if already inside gpu-training-prep). Canonical Hugging Face destination: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# AXYRON ATOMIC 2 — Plan de prueba GPU NVIDIA T4 (Colab, corrección de coherencia)

> **Estado**: preparado para ejecución manual. **No ejecutado** en T4 en este entorno. **No aprobado** hasta resolver coherencia de checkout/commits y obtener evidencia real. **No entrenado**, **no desplegado**, **no fusionado**.

## 1. Problema detectado y corrección

**Incidencia (auditoría)**: el procedimiento anterior hacía checkout del commit auditado del motor `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20`, pero los scripts/notebook T4 se añadieron después en un commit de preparación posterior; al situarse en `7046540` los scripts T4 no existían en el árbol.

**Corrección**: se definen y verifican por separado dos commits y dos checkouts explícitos:
- **Commit auditado del motor (engine)**: `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20` (debe coincidir exactamente; archivos/blobs clave del motor verificados).
- **Commit de preparación T4 (prep)**: SHA completo publicado en PR #16 que contiene `training/native/t4_test/*` y este plan/notebook corregidos; **debe ser descendiente** del commit auditado (`git merge-base --is-ancestor 7046540 <prep>`). No se acepta silenciosamente otra versión.

El notebook clona/obtiene el repo y crea: `ENGINE_DIR` en `7046540...` y `PREP_DIR` en el commit de preparación T4. Los scripts se ejecutan desde `PREP_DIR` contra el motor en `ENGINE_DIR` (`--engine-repo-root`).

## 2. Referencias obligatorias

- Repositorio: `korzadi/axyronatomic-platform`
- Rama: `feat/phase11-native-completion`, PR **#16 fusionada en `main`** (`c6e8009724eded2cb96c709bb6256b64eb43860e`) (no usar `main`)
- Motor auditado: `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20`
- Prep T4: SHA completo del commit de preparación publicado en PR #16 (explícito en notebook/preflight)

## 3. Preflight (obligatorio, detiene ante discrepancia)

`training/native/t4_test/check_t4_gpu.py` verifica y falla si hay error:
- `engine_git_head == expected_engine_commit` (`7046540...`) y blobs/archivos clave del motor coinciden.
- `prep_git_head == expected_prep_commit` (SHA completo explícito) y scripts T4 requeridos presentes.
- Relación: motor auditado es ancestro del commit de preparación (no se acepta prep sin relación).
- T4 real, CUDA disponible, operación CUDA básica, FP16/BF16 reportados (con `--require-t4 --require-cuda`).
- `OUT_DIR` persistente cuando se exige (`--require-persistent-out-dir`): rechaza `/content/*` no-Drive y `/tmp`.

## 4. Persistencia de evidencias (Google Drive)

- Montaje manual en Colab: `from google.colab import drive; drive.mount('/content/drive')` (autorización manual).
- `OUT_DIR` debe seleccionarse explícitamente en Drive, p. ej. `/content/drive/MyDrive/atomic2_t4_evidence/...`.
- **No depender de `/content` efímero** para conservar evidencias/checkpoints/reportes.
- Toda salida del experimento (`preflight_gpu.json`, preparado, `run_evidence/*`) se escribe en `OUT_DIR`.

## 5. Artefactos preparados

- `training/native/t4_test/AXYRON_ATOMIC2_T4_manual_test.ipynb` — manual, sin auto-entrenamiento; 2 checkouts (engine+prep), montaje Drive, OUT_DIR explícito.
- `training/native/t4_test/check_t4_gpu.py` — T4/CUDA + coherencia engine/prep + scripts + blobs motor + OUT_DIR persistente.
- `training/native/t4_test/generate_tiny_corpus.py` — corpus sintético pequeño autorizado/no confidencial.
- `training/native/t4_test/make_t4_experiment.py` — manifiesto/splits/config/estimación (sin GPU/training), exige engine commit.
- `training/native/t4_test/run_t4_experiment.py` — runner manual en T4, flujo oficial `train_from_manifest`, registra commits engine/prep y OUT_DIR.
- `training/native/t4_test/t4_safe_config.json` — configuración experimental reducida (2 capas, `d_model=64`, no 10B).

## 6. Identidad nativa y límites (conservados)

- Pesos inicializados aleatoriamente (sin pesos preentrenados). Prohibido Qwen/DeepSeek/Llama/ATOMIC 1.1.
- Sin tokenizers/vocab externos; ByteBPE nativo aprendido **solo** con `train`.
- `train`/`validation`/`test` separados; `test` **nunca** en entrenamiento.
- Dominio: pérdida solo sobre completion (`completion_token_cross_entropy`).
- Flujo oficial verificado `train_from_manifest` (único que marca corpus verificado tras verificar manifiesto/hashes/separación).

## 7. Configuración pequeña y segura (16 GB, experimental)

- `n_layers=2`, `d_model=64`, `n_heads=4`, `d_ff=256`, `context_length=64`, vocab ~300 (train-only ByteBPE).
- `batch_size=2`, `grad_accum_steps=2`, `steps=4` (2–10), `precision=fp16` si compatible.
- Memoria: estimación **proxy** antes de entrenar; motor comprueba VRAM libre real CUDA antes de crear modelo. Pico VRAM **medido** con `torch.cuda.max_memory_allocated/reserved` (diferenciado de estimación).

## 8. Ejecución manual (no automática)

1. Runtime Colab T4. Montar Drive y fijar `OUT_DIR` persistente explícito.
2. Definir `T4_PREP_COMMIT` (SHA completo). Crear `ENGINE_DIR` (`7046540`) y `PREP_DIR` (prep commit); verificar relación/ancestro.
3. Preflight obligatorio (T4, CUDA, commits, scripts, OUT_DIR). Si falla: detener.
4. Generar corpus fixture + manifiesto/splits/config (`generate_tiny_corpus.py`, `make_t4_experiment.py` contra `ENGINE_DIR`).
5. Ejecutar `run_t4_experiment.py` manualmente solo si preflight OK; guarda evidencias en `OUT_DIR` persistente.
6. Recoger evidencias antes de cerrar runtime.

## 9. Evidencias obligatorias (si se ejecuta)

- `preflight_gpu.json`: hardware/VRAM/versiones, commits engine+prep, relación ancestro, scripts presentes, OUT_DIR persistente.
- Config completa, nº parámetros, precisión, tiempos.
- `resource_estimate.json` (proxy, no pico medido) vs `peak_vram_allocated_gib`/`peak_vram_reserved_gib` (`peak_vram_is_measured=true`).
- Pérdidas train/validation, evaluación final con `test` reservado **después** del entrenamiento (`test_split_used_for_training=false`).
- Checkpoint nativo/tokenizer/lineage, manifiesto/hashes, registro de errores, `experiment_summary.json`.

## 10. Seguridad y límites

- No entrenamiento grande, no GPU de pago, no ejecución automática.
- No subir secretos/`.env`/corpus privado.
- No modificar/desplegar VPS, DB, backups o servicios.
- No modificar `main` directamente (trabajar en rama/PR nueva sin fusionar), no cambiar arquitectura/motor sin aprobación.
- Sin evidencia real completa no declarar preparación aprobada ni prueba T4 ejecutada.
