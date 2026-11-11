# Plan de escala hasta 250B

Código: `scaling.py`, `resource_estimate.py`, `distributed_train.py`, `launch.py`. Estado: **planificación**; ningún preset grande entrenado. `250B` bloqueado.

## 1. Presets exactos

| Preset | Parámetros | Precisión | Estático FP32+AdamW | GPUs mínimas (80 GiB, solo estático) | Bloqueado |
|---|---:|---|---:|---:|---|
| smoke_test | 623.232 | fp32 | 0,01 GiB | 1 | no |
| small_model | 128.994.048 | bf16 | 2,16 GiB | 1 | no |
| 1B | 1.002.539.008 | bf16 | 16,81 GiB | 1 | no |
| 3B | 3.020.073.984 | bf16 | 50,63 GiB | 1 | no |
| 7B | 7.046.696.960 | bf16 | 118,13 GiB | 2 | no |
| 14B | 14.019.875.840 | bf16 | 235,03 GiB | 4 | no |
| 32B | 32.017.963.008 | bf16 | 536,74 GiB | 8 | no |
| 70B | 69.995.864.064 | bf16 | 1.173,40 GiB | 17 | no |
| 120B | 119.967.261.696 | bf16 | 2.011,11 GiB | 28 | no |
| 250B | 249.572.438.016 | bf16 | 4.183,78 GiB | 58 | **sí** |

El estático incluye pesos FP32, gradientes FP32 y AdamW (16 bytes/parámetro) más copia autocast. El mínimo de GPUs es un **suelo**, no una recomendación: no incluye activaciones, buffers, fragmentación ni margen. Con FSDP/ZeRO-3 el estático se reparte; con DDP se replica.

## 2. Estrategia por escala

| Escala | Estrategia declarada | Requisito real |
|---|---|---|
| small_model | single GPU bf16 + grad checkpointing | 1 GPU ≥ 8 GiB (estimado) |
| 1B | single GPU 24–48 GiB o DDP | medir activación real; cota conservadora exige >1 GPU |
| 3B–32B | FSDP (ZeRO-3) multi-GPU | NCCL, checkpoint completo, reanudación |
| 70B–120B | FSDP + TP multi-nodo | integración TP **no implementada**; no ejecutable tal cual |
| 250B | FSDP + TP + PP multi-nodo | PP **no implementado**; bloqueado |

## 3. Cálculo de recursos

`estimate_preset_resources(nombre, gpu_count, gpu_memory_gib, micro_batch_size, grad_accum_steps, grad_checkpointing, precision, attention_backend, sharding)` devuelve:

- parámetros reales y tokens por paso de optimizador;
- estático total y por GPU según sharding;
- activación estimada por GPU (cota conservadora);
- total requerido con margen y `fits_gpu_memory`;
- `minimum_gpu_count_for_static_floor`.

Ejemplo:

```bash
PYTHONPATH=training/native python3 - <<'PY'
from atomic_native.scaling import estimate_preset_resources
import json
print(json.dumps(estimate_preset_resources("7B", gpu_count=8, gpu_memory_gib=80,
      micro_batch_size=2, grad_accum_steps=8, grad_checkpointing=True), indent=2))
PY
```

## 4. Bloqueo de 250B

`PRESETS["250B"].locked = True`. `train_cli` rechaza lanzarlo; `launch_plan` solo lo imprime como `DRY_PLAN_ONLY`. Desbloqueo exige:

1. FSDP/TP/PP multi-nodo verificado y recuperación probada.
2. Memoria y throughput medidos a escala.
3. Contexto 125K validado en hardware compatible.
4. Corpus de producción auditado y tokenizer de 65.536.
5. Presupuesto aprobado y autorización explícita del operador.

## 5. Coste

No se inventan precios. `estimate_cost(tarifa_por_gpu_hora, gpu_count, horas)` solo calcula si el operador aporta una tarifa verificada. Sin tarifa, devuelve `None` y `price_source=not_provided`. El coste real también depende de tiempo de arranque, almacenamiento, transferencia y reintentos.

## 6. Advertencia

Entrenar 250B no es solo memoria: requiere datos de calidad a escala, estabilidad numérica, evaluación, presupuesto de cómputo y tiempo. Ninguna de esas condiciones está demostrada. El plan existe para impedir afirmaciones prematuras, no para prometer viabilidad.
