# AXYRON FIRST TRAINING V1 — implementación inicial

**Estado:** IMPLEMENTACIÓN CREADA; entrenamiento no ejecutado por esta entrega.  
**Rama:** `mission/axyron-first-training-v1-prep`  
**Runner:** `training/native/atomic_native/first_training.py`  
**Configuración:** `configs/training_axyron_first_training_v1.json`

## Qué hace esta primera implementación

1. Lee el fixture sintético versionado del repositorio.
2. Crea un manifiesto compacto con splits train/validation/test no vacíos y hashes verificables.
3. Aprende el tokenizer byte-BPE exclusivamente con el split train, incluyendo los tokens especiales declarados.
4. Ajusta el tamaño real de vocabulario del modelo al vocabulario que el tokenizer haya podido aprender. El valor 1.024 es un máximo solicitado, no una garantía con un corpus pequeño.
5. Construye el decoder MoE nativo desde inicialización aleatoria; no carga pesos, adaptadores, profesores ni tokenizadores externos.
6. Entrena con streaming, next-token loss, AdamW, scheduler, acumulación/clipping, evaluación de validación y checkpoints.
7. Al terminar, evalúa una vez el split test reservado y escribe `first_training_report.json`.
8. Registra hashes de configuración, corpus, manifiesto y tokenizer; número real de parámetros totales/activos; pérdidas y ubicación de checkpoints.

## Configuración experimental V1

| Parámetro | Valor |
|---|---:|
| Capas | 4 |
| Dimensión del modelo | 256 |
| Atención | 8 cabezas / 4 KV |
| Expertos | 4 routed + 1 shared |
| Expertos routed activos/token | 2 |
| Contexto de entrenamiento | 32 tokens |
| Vocabulario solicitado | 1.024 máximo |
| Pasos | 5 |
| Batch | 1 |
| Acumulación | 1 |
| Learning rate | 0,0003 |
| Precisión | FP32 |
| Scheduler | Cosine |
| Checkpoint | Cada 2 pasos |

El split del fixture es determinista por ID y usa ratios 60/25/15. Se eligió porque el fixture es pequeño y se exige que train, validation y test contengan documentos. El contexto corto y los cinco pasos solo permiten comprobar la primera corrida; no sirven para medir convergencia ni calidad.

## Ejecución controlada

La orden predeterminada solo muestra el plan; no crea archivos ni entrena:

```bash
PYTHONPATH=training/native python -m atomic_native.first_training
```

Para ejecutar la primera corrida en CPU:

```bash
PYTHONPATH=training/native python -m atomic_native.first_training --execute --device cpu
```

Para usar una GPU ya disponible, únicamente si es gratuita o su uso ya está aprobado:

```bash
PYTHONPATH=training/native python -m atomic_native.first_training --execute --device cuda --confirm-free-gpu
```

El runner no crea instancias, no llama proveedores, no compra cómputo, no despliega y no publica pesos. Se niega a sobrescribir un directorio de salida que ya contenga archivos.

## Artefactos esperados

En `runs/axyron_first_training_v1/`:

- `corpus/manifest.json` y los tres archivos JSONL de splits.
- `tokenizer.json`.
- `run_config.json`.
- `checkpoint-*.pt`, `checkpoint-last.pt` y sus manifiestos de integridad.
- `lineage.json`, historial y plan de streaming.
- `first_training_report.json`, con evaluación test separada.

## Límites

- El corpus actual es sintético y de prueba; no es el corpus autorizado de producción.
- Esta implementación no demuestra especialización en ingeniería de software, ciberseguridad defensiva ni razonamiento avanzado.
- No representa el modelo MoE de 250B ni valida contexto 125K.
- No se ha ejecutado entrenamiento GPU ni se ha medido compatibilidad T4/16 GB.
- La implementación no convierte los pesos en un producto publicable.
- No se lanzan pruebas automatizadas ni GitHub Actions desde esta entrega; la validación ampliada queda para cuando se restablezca el presupuesto de Actions.

## Próxima etapa

Cuando se autorice ejecutar el entrenamiento, realizar primero la corrida experimental de cinco pasos y revisar su reporte, los hashes, los checkpoints y la evaluación test. Solo después se diseñará la primera corrida con un corpus real autorizado y un presupuesto/hardware expresamente aprobado.
