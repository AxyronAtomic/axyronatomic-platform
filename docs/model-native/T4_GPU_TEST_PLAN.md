# AXYRON ATOMIC 2 — Plan de prueba GPU NVIDIA T4 (Colab)

> **Estado**: preparado para ejecución manual. **No ejecutado** en T4 en este entorno. **No entrenado**, **no desplegado**, **no fusionado**.

## 1. Referencia auditada (obligatoria)

- Repositorio: `korzadi/axyronatomic-platform`
- Rama de trabajo/auditoría: `feat/phase11-native-completion`
- Commit auditado: `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20`
- PR: **#16 abierta y sin fusionar** (no usar `main`)

Antes de cualquier paso, verificar:

```bash
git rev-parse HEAD
# esperado: 7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20
```

El notebook/script de pre-vuelo detiene la ejecución si el commit no coincide.

## 2. Identidad nativa y límites (conservados)

- Inicialización aleatoria de pesos propios (sin pesos preentrenados).
- Prohibido: Qwen, DeepSeek, Llama, ATOMIC 1.1 como base/profesor/adaptador/fuente de pesos.
- Sin tokenizers/vocabularios externos; ByteBPE nativo aprendido **solo** con `train`.
- `train`/`validation`/`test` separados; `test` **nunca** participa en entrenamiento.
- Evaluación de dominio: pérdida solo sobre tokens de completion (`completion_token_cross_entropy`), prompt excluido.
- Flujo oficial verificado (`train_from_manifest`): solo él puede registrar `corpus_verified=true` tras verificar manifiesto/hashes/separación; APIs públicas low-level no pueden declararlo.

## 3. Artefactos preparados (esta rama)

- `training/native/t4_test/AXYRON_ATOMIC2_T4_manual_test.ipynb` — notebook manual (no auto-ejecuta entrenamiento).
- `training/native/t4_test/check_t4_gpu.py` — comprobación GPU/commit/software.
- `training/native/t4_test/generate_tiny_corpus.py` — corpus sintético pequeño, autorizado (fixture) y no confidencial.
- `training/native/t4_test/make_t4_experiment.py` — prepara manifiesto/splits/config/estimación (sin GPU ni entrenamiento).
- `training/native/t4_test/run_t4_experiment.py` — ejecuta experimento manual en T4 y guarda evidencias.
- `training/native/t4_test/t4_safe_config.json` — configuración experimental reducida para 16 GB.

## 4. Preparación en Google Colab (manual)

1. Entorno: **Runtime > Change runtime type > T4 GPU**.
2. Subir/clonar el repo en el commit auditado (sin pesos externos).
3. Abrir `training/native/t4_test/AXYRON_ATOMIC2_T4_manual_test.ipynb`.
4. Ejecutar **solo** las celdas de comprobación:
   - Detecta GPU real T4, CUDA, PyTorch, VRAM total/libre.
   - Comprueba FP16/BF16 y operación CUDA.
   - Verifica commit exacto `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20`.
5. **Si no hay T4**: el pre-vuelo falla y muestra motivo. No continuar en CPU (no sustitución silenciosa).

## 5. Configuración pequeña y segura (16 GB, experimental)

- Arquitectura nativa reducida (no 10B): `layers=2`, `d_model=64`, `n_heads=4`, `d_ff=256`, `context_length=64`, `vocab_size` ~300 (ByteBPE aprendido de train).
- Batch pequeño + gradient accumulation: `batch_size=2`, `grad_accum_steps=2`.
- Precisión: `fp16` si compatible (autocast; parámetros/gradientes/AdamW permanecen FP32 en la implementación actual).
- Pasos: 2–10 (por defecto 4 en config).
- Corpus: sintético pequeño, autorizado/no confidencial, con manifiesto/hashes/procedencia y splits reales train/validation/test.
- Memoria: antes de entrenar se imprime estimación (proxy) y el motor comprueba VRAM libre real CUDA; si no hay margen suficiente, reduce configuración o detén (override explícito documentado solo si se decide conscientemente y no altera estimaciones).

## 6. Ejecución manual (no automática)

1. Generar corpus fixture y manifiesto/splits/config: `generate_tiny_corpus.py` + `make_t4_experiment.py`.
2. Revisar `resource_estimate` (proxy) vs VRAM libre real.
3. Ejecutar `run_t4_experiment.py` (solo si pre-vuelo T4/commit/CUDA OK). El notebook incluye la celda pero **no** se ejecuta al abrir.
4. Recoger evidencias del directorio de salida.

## 7. Evidencias obligatorias (si se ejecuta)

- Hardware/VRAM detectados, versiones software, commit exacto.
- Configuración completa, nº parámetros, precisión.
- Tiempo, VRAM máxima observada (`peak_vram_allocated/reserved_gib`, **medición real**) vs estimación (**proxy, no pico medido**).
- Pérdidas train/validation, evaluación final con `test` reservado (no usado en train).
- Checkpoint nativo, manifiesto/hashes, registro de errores.
- Distinguir siempre estimación de memoria vs pico real medido.

## 8. Seguridad y límites

- No entrenamiento grande, no GPU de pago, no ejecución automática.
- No subir secretos/`.env`/corpus privado a Colab.
- No modificar/desplegar VPS, DB, backups o servicios.
- No modificar `main`, no fusionar PR #16, no cambiar arquitectura sin aprobación.
- Modelo no entrenado / capacidades no demostradas por esta preparación.

## 9. Validación local realizada (sin GPU)

- Sintaxis/imports de scripts y notebook JSON válidos.
- `check_t4_gpu.py` detecta correctamente ausencia de T4/CUDA/torch y commit.
- `generate_tiny_corpus.py` + `make_t4_experiment.py` generan manifiesto/splits/config con estimación.
- Suite nativa y checks del proyecto ejecutables localmente según evidencia previa del commit (ver entrega).

## 10. Resultado esperado

Preparación reproducible lista para ejecución manual en T4; **ninguna ejecución real en T4 afirmada** hasta que se realice y se adjunten evidencias.
