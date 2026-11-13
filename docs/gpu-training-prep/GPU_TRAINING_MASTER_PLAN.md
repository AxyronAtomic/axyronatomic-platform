> **ACTUALIZACIÓN VIGENTE 2026-11-13:** Google Colab T4 queda retirado; el único proveedor GPU previsto para el primer entrenamiento es OnlineGPU (consola + SSH, volumen persistente `/mnt/vol`). El perfil inicial vigente es `first_training_moe`, MoE nativo desde cero; no usar `small_model` denso ni notebooks T4. Destino Hugging Face: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. La ejecución sigue bloqueada por 0 fuentes aprobadas, corpus real no verificado y GPU física no medida. Ver [ONLINEGPU_FIRST_TRAINING_RUNBOOK.md](ONLINEGPU_FIRST_TRAINING_RUNBOOK.md) y [GPU_TRAINING_RUNBOOK.md](GPU_TRAINING_RUNBOOK.md). Esta nota prevalece sobre cualquier referencia histórica posterior dentro de este documento.

# AXYRON ATOMIC — Plan maestro de entrenamiento en GPU

**Estado:** infraestructura implementada y probada en CPU (290 tests); streaming de corpus y preflight obligatorio integrados; entrenamiento real **no ejecutado**.
**Remediación 2026-11-11:** ver `STREAMING_PREFLIGHT_REMEDIATION_REPORT.md`.
**Objetivo:** motor nativo propio, decoder-only, 250B parámetros y 125K de contexto, ejecutable en GPU de alquiler sin depender de este VPS.
**Regla de honestidad:** implementado ≠ probado; probado en CPU ≠ probado en GPU. Cada afirmación lleva su clasificación.

## 1. Alcance

| Área | Entregable | Módulo |
|---|---|---|
| Arquitectura escalable | RoPE con escalado, RMSNorm, SwiGLU, GQA, KV cache, contexto declarado separado del de entrenamiento | `torch_model.py`, `config.py` |
| Escalas progresivas | Presets exactos de `smoke_test` a `250B` | `scaling.py` |
| Entrenamiento GPU | FP32/BF16/FP16, AMP, grad accumulation, grad checkpointing, optimizador, scheduler, checkpoints, resume, RNG, validación, métricas, tiempo/coste | `torch_train.py` |
| Distribuido | DDP real, FSDP real, recogida de estado completo, particionado, primitivas TP, plan TP/PP, configuración DeepSpeed | `distributed_train.py` |
| Datos | Ingesta streaming, calidad, dedup exacta/casi, tokenización BPE incremental, packing, splits, dataloaders, registro versionado, manifiestos, entrenamiento sin tensor completo | `data_pipeline.py`, `corpus.py`, `dataset.py`, `torch_train.py` |
| Contexto largo | RoPE linear/NTK/dynamic, sonda progresiva 8K→125K, equivalencia KV cache | `long_context.py`, `torch_model.py` |
| Salud y recuperación | NaN/Inf, explosión de gradiente, estancamiento, colapso, OOM, checkpoint interrupción | `health.py`, `torch_train.py` |
| Proveedores | Capa portable RunPod / SSH genérico / local, sin llamadas API ni gasto | `providers.py` |
| Lanzamiento | Perfiles con pre-flight obligatorio y comandos reproducibles | `launch.py`, `train_cli.py` |
| Contenedor | Dockerfile y dependencias fijadas (imagen **no construida**) | `training/native/Dockerfile` |

## 2. Fases

1. **Fase A — Arquitectura y presets.** Implementado. Conteos de parámetros exactos calculados por fórmula y contrastados con el modelo real.
2. **Fase B — Datos.** Implementado y conectado al trainer en streaming. El corpus/tokenizer de producción autorizado no existe todavía; el pipeline está listo para recibirlo.
3. **Fase C — Entrenamiento y recuperación.** Implementado en CPU (single-process y wrapping distribuido). La ejecución multi-GPU no está verificada.
4. **Fase D — Contexto largo.** Arquitectura y arnés implementados. La capacidad real a 125K requiere modelo entrenado y GPU.
5. **Fase E — Escala.** Presets y estimaciones estáticas. `250B` bloqueado por evidencia insuficiente.
6. **Fase F — GPU real.** Pendiente de autorización, presupuesto, credenciales y hardware.

## 3. Límites explícitos

- No se ha entrenado ningún preset grande. El único checkpoint es un smoke CPU pequeño y no representativo; no es un modelo entrenado. El run del ciclo de remediación usa un fixture aún menor.
- El modelo no tiene capacidades demostradas de ciberseguridad, software o razonamiento; esas son **especializaciones objetivo**.
- Las cifras de memoria son cotas estáticas/estimadas, no picos medidos. La atención materializada del estimador es conservadora.
- Pipeline parallelism y la integración TP en atención/MLP están **NOT_IMPLEMENTED**.
- DeepSpeed solo genera configuración; el trainer no lo integra.
- No se inventan precios ni tiempos de GPU. Cualquier coste exige tarifa aportada por el operador.

## 4. Restricciones operativas respetadas

Sin cambios en `main`/`master`, sin borrar datos/evidencias/checkpoints, sin secretos, sin publicar pesos, sin contratar GPU, sin gasto, sin despliegue, sin reconstruir Docker, sin entrenamiento pagado. Todo el trabajo va en una rama de features y se publica solo tras pruebas y revisión.

## 5. Criterio de finalización

La infraestructura se considera **lista para GPU** cuando: tests CPU pasan, pre-flight distingue PASS/BLOCKED/FAIL, los presets son exactos, el pipeline de datos tiene manifiestos verificables y el runbook permite ejecutar sin ambigüedad. El **entrenamiento** solo se declara válido con evidencia GPU medida; ver `TRAINING_ACCEPTANCE_CRITERIA.md`.
