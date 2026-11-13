# Fase 11 — Informe de ejecución M0–M10
**Fecha:** 2026-11-10  
**Rama:** `phase/11-native-model`  
**Base sincronizada:** `master` — `d28e3bb188f585d468709d51e50c12595029a250`  
**Identidad oficial:** `AXYRON ATOMIC — Autonomous Evolution Engine`  
**HF:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`

## Dictamen ejecutivo

La rama exclusiva existía, pero estaba idéntica a `master` al comenzar esta ejecución. La Fase 10 (GPU Bridge) está integrada en la base de `master` como infraestructura de software local; no equivale a una sesión Colab/GPU real. Se ha corregido el contrato de identidad nativa y se ha hecho explícito `init=random` en la configuración PyTorch, CLI, lineage y pruebas.

**Resultado:** preparación de ingeniería avanzada, no un modelo entrenado. No se ha iniciado entrenamiento real, GPU, Colab, gasto, publicación ni subida de pesos/checkpoints.

## M0–M10

Los porcentajes son estimaciones de implementación; no equivalen a validación real ni a calidad del modelo.

| Hito | Implementación estimada | Estado y evidencia | Pendiente / gate |
|---|---:|---|---|
| M0 Identidad, especificación y linaje | 95% | Identidad canónica, repo HF separado, linaje sin pesos base/profesor, flags de no-pretrained | Auditoría completa de todo artefacto/checkpoint y metadatos |
| M1 Transformer nativo | 80% | Decoder-only PyTorch, causal attention, embeddings, pre-LN, MLP GELU, loss next-token, init aleatoria | Cerrar especificación final y validar escalado/arquitectura a tamaño objetivo |
| M2 Tokenizer propio | 85% | Byte-level BPE determinista, serialización/hash, entrenamiento desde train split | Validación de calidad/eficiencia con corpus propio autorizado representativo |
| M3 Corpus y derechos | 70% | Manifiestos SHA-256, procedencia, licencia, referencia de autorización, deduplicación y splits | No hay corpus de producción cargado; las referencias de permiso deben revisarse legalmente |
| M4 Trainer PyTorch | 80% | AdamW, grad accumulation, clipping, scheduler, autocast opcional, validación, CLI protegido | Medir throughput/VRAM real; optimización de rendimiento |
| M5 Checkpoints/reanudación | 75% | Checkpoint con hash, optimizer/scheduler/RNG/scaler, configuración, corpus/tokenizer y linaje | Ensayo autorizado de interrupción/reanudación en GPU y almacenamiento persistente |
| M6 Evaluación reproducible | 55% | Loss por split, evaluación de completion tokens y reportes JSON | Benchmark de dominio independiente, seguridad, robustez y evaluación adversarial |
| M7 GPU Bridge | 65% | Integración de frontera y protocolo GPU Bridge en base F10 | Control plane/worker/Colab reales aún no validados |
| M8 Viabilidad 10B | 30% | Cálculo analítico reproducible documentado abajo | Medición de hardware, throughput, memoria pico, duración y precio de proveedor |
| M9 Preparación entrenamiento desde cero | 70% | Flujo protegido, corpus-manifest, tokenizer train-only, preflight y no uso de test | Congelar corpus autorizado, hardware, presupuesto, runbook y autorización separada |
| M10 Evaluación, empaquetado y release | 15% | Política HF y requisitos de bundle/gates | No hay pesos entrenados; evaluación final, auditoría y autorización de release pendientes |

**Entrenamiento del modelo final: 0%. Validación de GPU real: 0%. Release de pesos: 0%.**

## Arquitectura nativa

- Decoder-only Transformer con self-attention causal, embeddings de token/posición, bloques pre-LayerNorm, MLP GELU y proyección de vocabulario.
- Parámetros inicializados localmente de forma aleatoria y determinista. El contrato del modelo usa literalmente `init="random"`; no carga pesos preentrenados.
- Tokenizer byte-level BPE propio, entrenado únicamente con el split `train`.
- Trainer PyTorch independiente del SaaS y del runtime comercial.
- Checkpoint con pesos, estados de optimizer/scheduler, RNG y GradScaler cuando corresponde; hash SHA-256, config, corpus, tokenizer y linaje.
- Evaluación validation-only para selección; test reservado para evaluación final.
- El código Python es la implementación del modelo. El paquete TypeScript solo expone metadatos, no implementa una segunda arquitectura.

### Linaje y exclusiones

No se utiliza Qwen, DeepSeek, ATOMIC 1.1, Llama ni otro modelo externo como base, profesor, corpus, destilación, tokenizer, inicialización o dependencia del modelo nativo. `base_weights=null`, `teacher_model=null`, `pretrained_weights_used=false` y `atomic_1_1_used=false` se registran en el linaje del checkpoint.

## Autonomous Evolution Engine — motores gobernados

| Motor | Estado de ingeniería | Límite de autoridad |
|---|---|---|
| Core | Planificador determinista de cola de trabajo | No ejecuta ni muta estados |
| Memory | Store con procedencia, expiración y aprobación/revocación | No autoriza corpus ni cambios de pesos |
| Learning | Propuestas desde fuentes aprobadas | No incorpora corpus por sí solo |
| Research | Registro de fuentes, extractos y derechos | No declara derechos legales suficientes |
| Optimization | Parámetros/growth y estimaciones | No aplica cambios de pesos |
| Training | Trainer/checkpoints/resume | Requiere grant explícito de ejecución |
| Experiment | Especificaciones deterministas, revisiones y eventos | Transiciones protegidas y trazables |
| Evaluation | Reports y comparación por política | No promueve candidatos |
| Evolution | Comparación de candidato/champion | Solo registra elegibilidad de revisión |
| Recovery | Planificador conservador de recuperación | No reinicia jobs ni hace rollback |

La promoción del champion requiere aprobación explícita del operador, evidencia y revisión de versión. Ningún motor puede aprobar su propia propuesta, iniciar una campaña, cambiar/promover pesos o saltarse los gates. La automatización actual es un conjunto de contratos y planificadores, no un agente autónomo operativo.

## Análisis histórico del preset intermedio 10B (objetivo final actualizado a 250B)

### Configuración analizada

Preset de referencia del código: vocabulario 50.000, contexto 4.096, 40 capas, dimensión 5.120, FFN 13.824, batch 1. Con la fórmula de parámetros del decoder implementado:

`P = 2VD + CD + 2D + L(4D² + 2D F + F + 5D)`

Resultado: **10.391.173.120 parámetros (10,39B)**.

### Memoria estimada

| Componente | GiB estimados |
|---|---:|
| Pesos FP32 | 38,71 |
| Gradientes FP32 | 38,71 |
| Dos estados AdamW FP32 | 77,42 |
| Suelo entrenamiento FP32 (16 bytes/parámetro) | **154,84** |
| Copia temporal de autocast (2 bytes/parámetro) | 19,36 |
| Suelo mixed precision según implementación actual | **174,20** |
| Proxy de activaciones (no medido; preset batch/context) | 12,50 |
| Total de planificación FP32 | **167,34** |
| Total de planificación mixed precision | **186,70** |
| Checkpoint de inferencia FP32 | 38,71 |
| Checkpoint de entrenamiento (pesos + dos momentos AdamW; metadatos por tensor excluidos) | **116,13** |

Son estimaciones del código actual, no mediciones de pico. La implementación mantiene parámetros, gradientes y estados AdamW en FP32 incluso con autocast; no debe asumirse que BF16/FP16 reduce el suelo persistente.

### Comparación de hardware y estrategias

- **Una NVIDIA T4 de 16 GB:** no viable para entrenamiento completo 10B con el trainer/AdamW actual. El suelo FP32 calculado ya es 154,84 GiB y el suelo mixed precision 174,20 GiB, antes del proxy de activaciones y otros overheads.
- **Una GPU de 80 GB:** tampoco cubre el suelo estimado del trainer actual.
- **Multi-GPU con FSDP/ZeRO o equivalente:** estrategia candidata para repartir parámetros, gradientes y estados del optimizador. Cuatro GPU de 80 GB suman 320 GB nominales, pero eso no prueba que la implementación distribuida actual funcione ni que el reparto/activaciones quepan. Ocho GPU de 80 GB sería un escenario más conservador para investigar, no una recomendación validada.
- **Optimizer offload / CPU-NVMe offload:** puede reducir VRAM a costa de RAM, almacenamiento y rendimiento; no está implementado/medido.
- **Gradient checkpointing:** puede reducir memoria de activaciones con mayor cómputo; no hay medición del modelo objetivo.
- **Gradient accumulation:** reduce batch residente, pero no elimina el suelo de pesos/gradientes/optimizer.
- **Modelo menor:** permite validación inicial del pipeline, pero no debe presentarse como validación de 10B.

### Almacenamiento, duración y coste

Un checkpoint de entrenamiento del preset se estima en ~116,13 GiB (pesos FP32 + dos momentos AdamW FP32; excluye metadatos por tensor y overhead de serialización); tres copias equivaldrían a ~348,39 GiB antes de logs, dataset, tokenizer, redundancia y snapshots. El peso FP32 de inferencia estimado es ~38,71 GiB. El almacenamiento persistente deberá ser externo y portable, no ligado permanentemente al VPS actual.

No se puede dar una duración o coste responsable sin throughput medido (tokens/s), cantidad de tokens objetivo, precio/horas de GPU, paralelismo, tiempo de comunicación, fallos y número de reanudaciones. Fórmula: `horas = tokens_objetivo / tokens_por_segundo / 3600`; `coste = horas_GPU_por_tipo × tarifa_verificada`. No se han supuesto tarifas ni se ha contratado/provisionado hardware.

**Dictamen M8 (análisis histórico):** el preset intermedio de 10,39B no cabe en una T4 de 16 GB con el trainer actual. La meta final del proyecto se actualiza a 250B parámetros y 125.000 tokens de contexto. Este informe no contiene una estimación completa de memoria/coste ni una validación de viabilidad para 250B. La ruta requiere arquitectura distribuida, una arquitectura de contexto largo validada para 125K, sharding de parámetros y estados del optimizador, estrategia de interconexión, offload, checkpoint/recovery y campañas de medición multi-nodo antes de afirmar viabilidad.

## Corpus y derechos

El pipeline exige metadatos por documento (source, license, provenance, authorization), hashes, deduplicación y aislamiento de splits. La validación de formato de una referencia `record:`, `contract:`, `permission:`, URL, DOI u otra forma reconocida **no demuestra** que la autorización sea válida. El propietario debe conservar evidencia real del permiso/base legal y revisar las condiciones. No se incorporó corpus externo en esta ejecución.

## Verificación y estado de CI

CI histórico verificado para `41cee565bb332785a5f025ec38daed6ad18ddb6d`: workflow run `42852209340` terminó en SUCCESS. Para `4a19865b6357aecfa9802cc02973c10941eda769`, el workflow `42853323762` terminó en FAILURE: `test` pasó, pero `native-torch` falló porque `tests/model-native/test_native_engine.py` todavía esperaba 20 bytes por parámetro para el checkpoint AdamW, mientras la corrección documentada es 12 bytes por parámetro (el contador `step` es escalar por tensor). Se corrigió esa expectativa en el commit `904eabeeabdb818e412bbadaf43a10a5568ade81`. El HEAD nuevo necesita una ejecución CI propia; no reutilizar ni atribuirle resultados de SHA anteriores. CI aprobado no sustituye la auditoría técnica, la validación GPU real ni los gates de corpus, entrenamiento y release.

## Cambios aplicados en esta ejecución

- Contrato de configuración y CLI cambiado a `init="random"` (no alias `random_normal`).
- Verificación y metadato de linaje PyTorch alineados con `init=random`.
- Linaje legacy corregido al nombre oficial.
- Paquete TypeScript metadata corregido al nombre oficial.
- Prueba explícita para el contrato `init=random`.
- Documentación de arquitectura/evidencia alineada con la identidad oficial.

## Bloqueos y prohibiciones vigentes

1. No existe corpus de producción con derechos auditados.
2. No hay throughput, VRAM pico, duración ni coste medidos en GPU.
3. No hay entrenamiento real ni pesos finales.
4. No hay validación Colab/worker real de GPU Bridge.
5. No hay evaluación independiente de calidad/capacidades.
6. No hay autorización de publicación ni release HF.

No iniciar GPU/Colab, no incurrir en gastos, no iniciar entrenamiento real y no subir pesos/checkpoints. Mantener el diseño portable para sacar la infraestructura del VPS en el futuro; no ejecutar esa migración ahora.


### Robustez de persistencia de checkpoints (implementación posterior)

- Los checkpoints PyTorch y sus manifiestos JSON ahora se escriben primero en archivos temporales dentro del mismo directorio, se sincronizan (fsync) y se publican con os.replace.
- Esto evita exponer archivos parcialmente escritos en cada artefacto y limpia el temporal cuando falla la escritura. El checkpoint y su manifiesto son dos reemplazos atómicos separados; si el proceso cae entre ambos, la verificación de hash falla de forma cerrada y el artefacto no se acepta como válido.
- Se añadió una comprobación de prueba para asegurar que el flujo de entrenamiento no deja temporales .atomic-tmp-* después de guardar checkpoints. También se prueba que una excepción durante la escritura conserva intacto el checkpoint anterior y elimina el temporal.
- Implementación en training/native/atomic_native/torch_train.py; prueba en tests/model-native/test_phase11_torch.py. CI del nuevo HEAD todavía pendiente.

### Auditoría adicional de checkpoint (última revisión)

- Se reforzó `_read_verified_payload` para comparar también `training`, `metrics`, `authenticity` y `growth` del manifiesto contra el payload cuyo SHA-256 se verifica. Antes solo se comparaban formato, nombre, paso, hashes de tokenizer/corpus y linaje.
- Se añadió una prueba que modifica `corpus_verified` en el manifiesto sin modificar el checkpoint y exige `checkpoint_manifest_payload_mismatch:training`.
- Se aclaró que la estimación de 12 bytes/parámetro excluye metadatos `step` por tensor y overhead de serialización.
- Estos cambios están en la rama `phase/11-native-model`, último commit `e650b68c75cb2549a8319c854decfd28fa645518`. No hay workflow run asociado a ese SHA (`total_count=0`) y el estado combinado figura `pending` sin checks. Por tanto, los cambios requieren CI ejecutado sobre el HEAD exacto antes de aceptar el gate.


> **Identity/provider update 2026-11-13:** The current Hugging Face destination is `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. First-training provider is OnlineGPU; historical T4/Colab references in this report describe earlier validation only.
