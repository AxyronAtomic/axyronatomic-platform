# FASE 15 — Métricas y observabilidad (preparación)

**Sin ejecución ni mediciones fabricadas.**

- `training/native/atomic_native/phase15_metrics.py` (formato `axyron-phase15-metrics-v1`)
- Campos preparados: train/validation loss, learning rate, tokens procesados y tokens/s, tiempo/paso, VRAM/RAM/almacenamiento, gradientes no finitos, NaN/Inf, balance/utilización de expertos, recuperaciones y errores.
- Clases obligatorias por métrica: `MEASURED|ESTIMATED|SIMULATED|UNKNOWN`.
- Reglas: valores `MEASURED` requieren valor presente y procedencia no fabricada; `provenance.fabricated` prohibido; plantillas en `UNKNOWN` sin inventar datos.
- GSM8K test (1319) permanece aislado de preparación/entrenamiento/tokenizer/vocab/hiperparámetros/selección de checkpoints (solo evaluación final expresamente autorizada).
