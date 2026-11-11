# GPU Training Readiness Report

**Fecha de generación:** evidencia en `evidence/gpu-training-prep/master-infra-cpu/evidence.json`.
**Host de validación:** Linux, 4 vCPU AMD EPYC 9354P, ~15 GiB RAM, Python 3.12.3, `torch 2.15.0+cpu`, `cuda_available=false`.
**Rama de trabajo:** `fix/gpu-preflight-streaming-remediation` (desde `master`; sin merge).
**Actualización:** streaming de corpus, tokenizer incremental, preflight obligatorio sin bypass y `dataset_state` en checkpoints. Ver `STREAMING_PREFLIGHT_REMEDIATION_REPORT.md`.

## 1. Veredicto

- **Infraestructura CPU:** lista y probada (290 tests OK; streaming y recuperación incluidos).
- **Ejecución GPU:** preparada pero **no verificada**. No hay CUDA, ni multi-GPU, ni NCCL, ni presupuesto autorizado.
- **Entrenamiento real:** **no iniciado**. No existe modelo entrenado ni checkpoint representativo.
- **250B / 125K:** objetivos bloqueados hasta cumplir `TRAINING_ACCEPTANCE_CRITERIA.md`.

## 2. Clasificación

### IMPLEMENTADO
- Presets `smoke_test`, `small_model`, `1B`, `3B`, `7B`, `14B`, `32B`, `70B`, `120B`, `250B` con `parameter_count()` exacto.
- RoPE con escalado `linear`, `ntk` y `dynamic`; RMSNorm; SwiGLU; GQA; KV cache con máscara causal por offset; generación con caché.
- DDP y FSDP reales; recogida de `state_dict` y estado de optimizador completo; particionado determinista por rank.
- Primitivas `ColumnParallelLinear`/`RowParallelLinear`; plan TP/PP que declara integración no implementada.
- Generación de configuración DeepSpeed ZeRO 1/2/3 (sin integración en trainer).
- Pipeline de datos: calidad, dedup exacta y near-dup, packing, `PackedTokenDataset`, `StreamingPackedDataset`, dataloaders multi-worker, registro append-only y manifiestos SHA-256.
- Sonda de contexto progresivo, equivalencia KV cache, arnés de passkey.
- Capa de proveedores sin llamadas API; perfiles de lanzamiento; pre-flight; Dockerfile y requisitos fijados.
- Monitor de salud, checkpoints por OOM/interrupción, límite de tiempo de pared, coste opcional.

### PROBADO_EN_CPU
- Suite nativa completa: **290 tests OK** (`tests/model-native/test_*.py`).
- Streaming de train/validation desde JSONL con hashes, resume exacto y rechazo de estado manipulado.
- Tokenizer BPE incremental, roundtrip multilingüe/código y tokens especiales opcionales.
- Equivalencia KV cache: delta máximo < `1e-4`.
- Forward real a 128, 512, 1024 y 2048 tokens con modelo smoke.
- Pre-flight: PASS con manifiesto/tokenizer válidos, BLOCKED sin ellos, FAIL ante desajustes.
- Dedup, packing, registro append-only y detección de manipulación de manifiestos.
- Presets: desviación máxima < 5% respecto al objetivo declarado.

### PROBADO_EN_GPU
- **Vacío.** Ninguna prueba se ejecutó en GPU.

### NO_VERIFICABLE (desde este host)
- Kernels CUDA reales, VRAM pico, throughput, estabilidad térmica.
- NCCL, multi-GPU, multi-nodo, recuperación distribuida.
- Integración TP en modelo y PP (no implementada).
- Ejecución real a 125K y calidad de recuperación/coherencia.
- Viabilidad, duración y coste de 250B.
- Entrenamiento/validación del tokenizer de producción de 65.536 tokens (requiere corpus autorizado; el algoritmo ya lo soporta).

### PENDIENTE
- Corpus autorizado de producción y tokenizer.
- Aprovisionamiento GPU, ejecución, evaluación independiente.
- Evidencia de desbloqueo de 250B.

## 3. Bloqueadores actuales

| Bloqueador | Estado | Desbloqueo |
|---|---|---|
| Sin GPU/CUDA | BLOCKED | Alquiler autorizado o host propio con CUDA |
| Sin corpus de producción | BLOCKED | Corpus con licencia, procedencia y autorización auditadas |
| Sin tokenizer de producción | BLOCKED | Entrenar tokenizer sobre el corpus aprobado |
| HF sin autenticación | BLOCKED | Token con permisos, fuera de logs |
| 250B bloqueado | BLOCKED | Evidencia multi-nodo, memoria, contexto, datos y presupuesto |
| Docker no construido | NOT_VERIFIED | Build en host con Docker/GPU; validar rueda CUDA efectiva (el índice `cu128` no ofrece 2.15.0) |

## 4. Cómo reproducir

```bash
mods=$(ls tests/model-native/test_*.py | sed 's#/#.#g; s#\.py$##' | tr '\n' ' ')
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest $mods

PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m atomic_native.evidence \
  --out /tmp/evidence.json --tests-total 290 --tests-passed 290 \
  --test-command "python -m unittest tests.model-native.test_*"
```

La evidencia registra SHA de git, `worktree_dirty`, hardware, software, presets, resultados de la sonda de contexto, entorno distribuido, catálogo de proveedores y pre-flights. Si el árbol está sucio, `worktree_dirty=true` lo indica; no se oculta.
