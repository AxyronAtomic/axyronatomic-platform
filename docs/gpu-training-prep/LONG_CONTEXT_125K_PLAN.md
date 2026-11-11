# Plan de contexto largo — 125.000 tokens

Código: `long_context.py`, RoPE/KV cache en `torch_model.py`. Objetivo declarado: **125K**. Estado de capacidad real: **NO_VERIFICABLE**.

## 1. Qué existe

- `rope_scaling_type` `linear`, `ntk` y `dynamic`; `rope_scaling_factor`.
- `max_context_length` separado de `context_length` de entrenamiento.
- KV cache por capa y `forward_with_cache` con offset de posición.
- `kv_cache_equivalence`: compara prefill incremental contra forward completo; en CPU el delta es < `1e-4`.
- `progressive_lengths()`: 8.192 → 16.384 → 32.768 → 65.536 → 125.000.
- `probe_context_lengths`: intento real de forward por longitud, con estado por longitud (`VERIFIED_FORWARD`, `EXCEEDS_CONFIGURED_MAX`, `CUDA_OOM`, `NOT_VERIFIABLE_ON_CPU`).
- `passkey_retrieval_harness`: construcción y puntuación de una prueba de recuperación; con pesos aleatorios reporta `capability_claim=NOT_CLAIMED_RANDOM_INITIALIZATION`.

## 2. Qué no se afirma

- Un forward exitoso **no** demuestra que el modelo recupere información ni mantenga coherencia a 125K.
- `VERIFIED_FORWARD` solo significa que la arquitectura ejecutó en ese hardware y longitud.
- No hay benchmark de contexto largo aprobado ni modelo entrenado.
- La memoria de atención crece cuadráticamente; 125K exige un kernel eficiente verificado o paralelismo de secuencia.

## 3. Memoria: cota conservadora

El estimador materializa atención. Con `context_length=8192`, micro-batch 1 y gradient checkpointing, la estimación por GPU (sin sharding) es:

| Preset | Activación estimada | Total estimado + margen 10% |
|---|---:|---:|
| 1B | 78,8 GiB | 105,2 GiB |
| 3B | 137,9 GiB | 207,4 GiB |
| 7B | 212,3 GiB | 363,5 GiB |
| 32B | 584,5 GiB | 1.233,4 GiB |
| 250B | 2.506,5 GiB | 7.359,3 GiB |

Son **cotas de planificación**, no picos. En CUDA, SDPA puede despachar flash/mem-efficient y reducir mucho la activación; eso debe medirse. Para 125K, incluso el preset 1B excede varias GPU con esta cota.

## 4. Estrategia por etapas

1. **8K (entrenamiento base).** Entrenar con `context_length=8192`, RoPE dinámico, GQA, gradient checkpointing.
2. **16K.** Extender `max_context_length`, continuar entrenamiento con curriculum y medir pérdida por posición.
3. **32K.** Igual, con atención eficiente verificada y control de memoria.
4. **64K.** Requiere paralelismo de secuencia o kernel especializado; medir throughput.
5. **125K.** Solo con evidencia de memoria, estabilidad y recuperación; validar con passkey y benchmarks independientes.

Cada etapa exige checkpoint, evaluación en validation y prueba de reanudación. No se salta una etapa sin datos.

## 5. Evaluación de capacidad (pendiente de modelo entrenado)

- Passkey retrieval a varias profundidades y longitudes.
- Perplejidad por tramos de posición (inicio/medio/final).
- Coherencia y repetición en generación larga.
- Comparación contra el mismo modelo sin extensión de contexto.
- Pruebas con el test split reservado, nunca con train.

## 6. Cómo ejecutar la sonda

```bash
PYTHONPATH=training/native python3 - <<'PY'
import torch
from atomic_native.scaling import get_preset
from atomic_native.torch_model import AtomicTorchDecoder
from atomic_native.long_context import probe_context_lengths

model = AtomicTorchDecoder(get_preset("smoke_test").config).to("cuda")
report = probe_context_lengths(model, lengths=[8192, 16384, 32768, 65536, 125000],
                               device="cuda")
print(report)
PY
```

En CPU, longitudes por encima de `cpu_max_length` se declaran `NOT_VERIFIABLE_ON_CPU`; no se simulan resultados.
