# Plan de escalado hacia 250B parámetros y 125K contexto (objetivos futuros)

**Estado:** plan técnico por etapas. 250B y 125K **no** están implementados, entrenados ni validados.

## Etapa 0 — Consolidación local/CPU (actual, parcial)
- [x] Auditoría del motor nativo y brechas.
- [x] Entrenamiento pequeño reproducible, checkpoint/resume/inferencia/eval en CPU.
- [x] Preflight, estimación, hardware/distributed introspection, gradient checkpointing flag.
- [ ] CI completa verde en PR; limpieza de inconsistencias documentales legacy.
- **Gate:** evidencia reproducible y revisión técnica.

## Etapa 1 — Validación en 1 GPU de pago (cuando se autorice)
- Validar CUDA, drivers, PyTorch CUDA, bf16/fp16, memoria pico real vs estimada.
- Ejecutar smoke runs (minutos) con corpus autorizado pequeño, checkpoints en almacenamiento persistente, interrupción/reanudación real.
- Medir tokens/s, VRAM pico, estabilidad numérica, tiempo de guardado/restauración.
- **Gate:** run pequeño completado y reanudado con artefactos íntegros; métricas registradas.

## Etapa 2 — Robustez de entrenamiento (1 GPU → pocas GPUs)
- Implementar/validar dataloading eficiente, logging estructurado, manejo de OOM, límites de coste/tiempo.
- Añadir y validar DDP (mínimo viable) antes de FSDP/ZeRO.
- Perfilar memoria de activaciones y efecto real de gradient checkpointing.
- Definir esquema de versionado de experimentos y retención de checkpoints.
- **Gate:** entrenamiento multi-step estable con recuperación probada.

## Etapa 3 — Arquitectura de contexto largo (camino a 125K)
- Evaluar y seleccionar estrategia posicional (RoPE/variantes de escalado) frente a embeddings absolutos actuales; justificar decisión.
- Implementar atención eficiente compatible (FlashAttention/SDPA kernels adecuados) y KV cache para inferencia.
- Curriculum/progressive context length (p.ej. 2K→8K→32K→…) con datos y evaluación específicos.
- Pruebas: needle-in-haystack/retrieval por posición, degradación de calidad, memoria/latencia por longitud.
- **Gate:** evidencia en longitudes intermedias; 125K solo tras medición exitosa.

## Etapa 4 — Distributed training real (camino a 10B+)
- Implementar FSDP o ZeRO (según stack validado), sharding de optimizer/grad/params, checkpointing distribuido.
- Validar en 2/4/8 GPUs: corrección numérica, throughput scaling, tolerancia a fallos.
- Integrar almacenamiento distribuido de checkpoints y reanudación coordinada.
- **Gate:** scaling efficiency medida y checkpoints distribuidos íntegros.

## Etapa 5 — Escalado de modelo por hitos (datos y cómputo medidos)
- Hitos sugeridos: ~100M → ~1B → ~3B → ~7B → ~10B+ (cada uno condicionado a datos autorizados, métricas y presupuesto).
- En cada hito: ablations de arquitectura/hiperparámetros, evaluación, coste real, análisis de estabilidad.
- Ajustar estimaciones económicas con mediciones reales (no extrapolar linealmente sin evidencia).
- **Gate por hito:** modelo entrenado/evaluado en su escala, informe de costes y decisión go/no-go.

## Etapa 6 — Programa 250B / 125K (solo si etapas previas exitosas)
- Diseñar arquitectura final, particionamiento, paralelismo (tensor/pipeline/data/context según necesidad), y plan de datos/curriculum a gran escala.
- Asegurar infraestructura multi-nodo, red de alta velocidad, almacenamiento y operaciones 24/7 con presupuesto aprobado.
- Ejecutar campañas piloto, luego entrenamiento principal con auditoría continua.
- **Gate:** viabilidad demostrada por prototipos y presupuesto/infraestructura aprobados; nunca asumir éxito previo.

## Dependencias transversales
- Corpus propio con procedencia/licencia/autorización verificable y calidad suficiente.
- Seguridad, cumplimiento, trazabilidad de experimentos y control de costes.
- Equipo/procesos para operación de clúster y respuesta a incidentes.
