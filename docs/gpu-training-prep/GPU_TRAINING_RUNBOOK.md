# Runbook de entrenamiento — GPU.ai

**Modelo:** AxyronAtomic-v1.0-APEX-AEE  
**Objetivo:** 30B parámetros, inicialización aleatoria, contexto 128K  
**Proveedor único:** GPU.ai  
**Límite máximo total:** USD 25

Este documento prepara la ejecución; no constituye por sí mismo una autorización para provisionar GPU o iniciar entrenamiento.

## Estado de artefactos

- Tokenizer ByteBPE de 32.768 tokens presente en el repositorio HF privado.
- El manifiesto del tokenizer declara 32.512 merges.
- SHA-256 del tokenizer declarado: 4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5.
- SHA-256 del manifiesto del corpus declarado: 04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb.
- SHA-256 del split train declarado: eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc.
- Conteos declarados: 19.276 train, 1.829 validation y 1.146 test.
- No se encontró train.jsonl ni manifest.json dentro del repositorio HF. El corpus tampoco aparece como archivo train en el inventario actual de GitHub.
- No se ha medido todavía el número real de tokens del split train.

## Fuentes aprobadas

El registro de autorización vigente permite ingestión y tokenizer train-only para:
- cisa-kev
- openai-gsm8k
- python-docs-examples
- rust-book-official
- go-official-docs-examples
- mitre-attack-stix-data

Esta autorización no permite entrenamiento, evaluación formal, adquisición GPU ni publicación. GSM8K test nunca se utiliza para train, tokenizer, selección de vocabulario ni tuning.

## Configuración objetivo

La configuración de referencia es configs/training_axyron_30b_target_v1.json:
- 30B parámetros; inicialización aleatoria.
- Contexto de entrenamiento y objetivo: 128K.
- 10.000 pasos, batch 1, grad accumulation 64.
- BF16 y gradient checkpointing.
- Estrategia distribuida multi-GPU; hardware y memoria todavía deben verificarse.
- Estos valores son objetivos de planificación, no prueba de viabilidad ni autorización de ejecución.

No modificar la arquitectura, el contexto ni los hiperparámetros objetivo sin autorización expresa.

## Preparación requerida antes del worker

1. Sincronizar el paquete de entrenamiento HF con el último commit de master.
2. Verificar los hashes del tokenizer y su sidecar en el entorno de ejecución.
3. Obtener el manifiesto canónico y el split train exacto desde almacenamiento privado aprobado.
4. Montar corpus, manifiesto, registro de fuentes y autorización como volúmenes de solo lectura.
5. Confirmar que el corpus contiene únicamente las seis fuentes autorizadas y que los splits no se solapan.
6. Ejecutar el tokenizer real sobre train y registrar el conteo exacto de tokens.
7. Confirmar que GSM8K test permanece excluido.
8. Validar en GPU.ai GPU/VRAM, driver, CUDA, PyTorch, NCCL, ancho de banda, almacenamiento persistente y recuperación.
9. Calcular el coste máximo con número de GPU, tarifa, tiempo máximo, almacenamiento y cargos adicionales.
10. Demostrar un mecanismo de parada que impida superar USD 25.

El corpus y los splits no deben subirse al repositorio Hugging Face. Deben llegar al worker desde almacenamiento privado aprobado.

## Límites de gasto

- USD 25 es el máximo total, no un saldo objetivo que pueda agotarse por encima del límite.
- No top-ups, sobregiro, pagos externos, renovaciones ni cargos recurrentes.
- No provisionar si la tarifa, el tiempo máximo y los cargos asociados no permiten garantizar razonablemente el límite.
- La preparación y el preflight no autorizan gasto.

## Autorizaciones

- Ingestión/tokenizer: permitidos únicamente dentro del alcance del registro de fuentes vigente.
- Entrenamiento: bloqueado hasta autorización expresa de ejecución.
- Evaluación formal: requiere autorización independiente.
- Publicación de pesos/checkpoints: requiere autorización independiente y el destino HF debe seguir privado.

## Registro de ejecución

Solo después de superar los gates y recibir autorización:
- Registrar commit exacto, configuración, hashes, hardware, duración, coste y métricas.
- Guardar checkpoints en almacenamiento persistente verificado.
- Comprobar integridad y recuperación.
- Detener y verificar apagado antes de alcanzar el límite.
- No publicar pesos ni checkpoints.
