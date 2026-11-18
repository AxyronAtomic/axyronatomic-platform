# AXYRON ATOMIC — Estado integral del modelo nativo

> **Documento maestro de seguimiento técnico.** Consolida lo implementado, lo existente sin validación suficiente, los bloqueos conocidos y el trabajo pendiente desde datos hasta ejecución y artefactos. No sustituye las pruebas ni convierte una implementación en una capacidad validada.
>
> **Repositorio:** `AxyronAtomic/axyronatomic-platform` · rama `master`  
> **Modelo:** `AxyronAtomic-v1.0-APEX-AEE`  
> **Actualización documental:** 2026-11-18  
> **Estado global:** **NO-GO para iniciar el entrenamiento real 30B**. Hay código y preparación sustanciales, pero persisten bloqueos de viabilidad, persistencia, compatibilidad y validación física.

## 1. Alcance, identidad y reglas inmutables

El modelo nativo forma parte del producto general `axyronatomic-platform`; no es un repositorio o producto separado. Este documento cubre arquitectura, tokenizer, datos, entrenamiento, distribución, checkpoints, recuperación, inferencia, evaluación, seguridad, infraestructura y publicación de artefactos.

Reglas que deben preservarse:

- Inicialización aleatoria desde cero y arquitectura propia. No Qwen, modelos base preentrenados, pesos de terceros, LoRA, adaptadores ni destilación.
- Proveedor GPU exclusivo: **GPU.ai**.
- Ejecución autorizada: **10.000 pasos**. La única limitación económica es un **gasto GPU total acumulado máximo de USD 25**. No se establecen límites adicionales por hora, instancia, almacenamiento, transferencia ni categorías de gasto. El control de ejecución debe impedir que el gasto GPU total supere USD 25.
- No iniciar recursos facturables mientras no se demuestre la viabilidad técnica y económica.
- El tokenizer y corpus ya existentes se reutilizan. No reconstruir, regenerar, reemplazar ni volver a subirlos por rutina.
- Repositorio HF único: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`, siempre privado. No crear otro repo ni publicar pesos públicamente.
- Está autorizada la conservación/subida automática de futuros checkpoints y pesos al mismo repositorio privado HF. Esto no significa que ya existan: **no se ha completado el primer entrenamiento real y no hay checkpoints ni pesos entrenados de esa ejecución**.
- La autorización de entrenamiento y de almacenamiento de checkpoints/pesos no autoriza evaluación formal, despliegue ni publicación pública.
- `test` queda aislado: no entrenamiento, tokenizer, selección de vocabulario ni ajuste de hiperparámetros.
- No borrar, duplicar ni sustituir componentes existentes del proyecto.
- No revisar, ejecutar ni modificar CI/workflows. La verificación de este documento se basa en inspección del repositorio y evidencias ya registradas, no en una ejecución nueva de CI.

## 2. Arquitectura del modelo

### 2.1 Objetivo de primera generación

La configuración de producción actual es `configs/training_axyron_30b_target_v1.json`:

| Propiedad | Configuración |
|---|---:|
| Parámetros realizados | 29.998.454.784 (~30B) |
| Arquitectura | Transformer decoder-only denso |
| Capas | 64 |
| `d_model` | 6.144 |
| Cabezas / KV heads | 48 / 8 (GQA) |
| `d_ff` | 20.480 |
| Vocabulario | 32.768 |
| Contexto configurado | 128.000 |
| Posición | RoPE dinámico |
| Normalización / MLP | RMSNorm / SwiGLU |
| Embeddings | Compartidos (tied) |
| Precisión de entrenamiento | BF16 |
| Inicialización | Aleatoria, seed 42 |
| MoE en el perfil 30B | Desactivado |

El modelo 30B de esta configuración es **denso**, no un MoE activo. Existen componentes MoE reutilizables en la plataforma y un preset histórico `first_training_moe`, pero ese preset de ~120,6M parámetros no es el primer modelo de producción y no debe sustituir al objetivo 30B.

### 2.2 Lo implementado

- Configuración y conteo de parámetros en `atomic_native.config` y perfiles de `scaling.py`.
- Modelo nativo en `model.py` y `torch_model.py`.
- Bloques Transformer, atención/GQA, RoPE, RMSNorm y SwiGLU.
- Inicialización local reproducible con semilla; el diseño evita alterar el RNG global al construir el modelo.
- Componentes MoE y cálculo/selección de expertos disponibles como infraestructura reutilizable.
- Linaje que declara inicialización aleatoria y rechaza procedencia de pesos externos en rutas protegidas.

### 2.3 Pendiente de arquitectura

- Verificar por ejecución que el conteo real del modelo construido coincide exactamente con 29.998.454.784.
- Validar forward/backward, estabilidad numérica BF16 y gradientes a escala real.
- Validar el contexto configurado de 128K: memoria, RoPE dinámico, atención, throughput y calidad. La configuración no demuestra que 128K funcione.
- Resolver y documentar de forma única la diferencia entre el contexto 128K declarado en la configuración actual y evidencias/runbooks anteriores que describen 8K/125K. No mezclar resultados de configuraciones distintas.
- Validar el backend Flash/SDPA realmente seleccionado y efectivo en el runtime GPU.ai; no basta con solicitarlo en la configuración.
- Confirmar inicialización y entrenamiento de 30B en hardware real. No existe aún esa evidencia.

## 3. Tokenizer

### 3.1 Estado existente

- Tokenizer propio Byte-level BPE: `atomic-byte-bpe-v1`.
- Vocabulario: **32.768** tokens; 32.512 merges.
- Artefacto canónico ya existente en la raíz del repo HF privado:
  - `axyron_byte_bpe_32768.json`
  - `axyron_byte_bpe_32768.manifest.json`
- Hash del artefacto registrado: `4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5`.
- Sidecar registra construcción train-only y ausencia de uso de validation/test; round-trip registrado como correcto.
- El código de tokenizer está en `training/native/atomic_native/tokenizer.py`, con CLI en `tokenizer_cli.py` y soporte incremental en `tokenizer_v43_incremental.py`.

### 3.2 Pendiente

- Verificar el hash y el sidecar directamente contra el artefacto que se descargue para el run, antes de iniciar.
- Verificar compatibilidad exacta entre IDs, merges, special tokens y configuración del modelo.
- Verificar encode/decode, límites, Unicode, bytes arbitrarios y comportamiento de secuencias largas en el entorno final.
- Medir el volumen real de tokens del split train con este tokenizer. No estimarlo a partir del tamaño en bytes.
- No reconstruir ni volver a subir el tokenizer salvo autorización explícita y evidencia de corrupción que requiera una decisión.

## 4. Corpus, procedencia y permisos

### 4.1 Artefactos canónicos actuales en HF

Repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`:

| Archivo | Registros | Bytes | SHA-256 |
|---|---:|---:|---|
| `corpus/train.jsonl` | 19.276 | 62.958.393 | `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc` |
| `corpus/validation.jsonl` | 1.829 | 9.276.820 | `006df1356346c5832bbbb5eec9c9ecd6451bf62bcc2fc609365c63d51abef386` |
| `corpus/test.jsonl` | 1.146 | 3.148.726 | `af4c816eb5e578058199a9f6225c6ba5f860e66337370d62662fecb5b7fe7e14` |
| `corpus/manifest.json` | — | — | Manifest SHA: `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb` |

El manifiesto usa `atomic-compact-corpus-manifest-v2`. Totales registrados: 22.251 entradas limpias/consideradas; train 19.276, validation 1.829 y test 1.146. Split ratios [0.8, 0.1, 0.1], seed 42. El tokenizer existente se construyó train-only.

**Nota de ubicación:** el artefacto `test.jsonl` se encuentra en el inventario de trabajo/evidencia local citado; no forma parte de los archivos de corpus que se deben subir al HF privado. La separación de test debe preservarse.

### 4.2 Fuentes y autorizaciones

- CISA KEV: fuente aprobada según snapshot autorizado.
- OpenAI GSM8K: usar únicamente el pool de entrenamiento aprobado.
- GSM8K test (1.319 ejemplos del snapshot de fuente): exclusivamente evaluación; nunca entrenamiento, tokenizer, selección de vocabulario ni ajuste de hiperparámetros.
- Python docs examples: DEFER.
- Otras fuentes candidatas (CodeQL, Go docs, Rust book, NIST/MITRE, PySecPatch, Code Security, Cyberset y similares): sujetas a sus estados de revisión, permisos y gates registrados; no incorporarlas por inferencia ni por estar disponibles públicamente.
- Cada registro debe conservar fuente, licencia, snapshot, procedencia, autorización y hashes.

### 4.3 Pipeline implementado

Módulos principales:

- `acquisition_pipeline.py`, `source_adapters.py`: adquisición/adaptadores y control de fuente.
- `source_registry.py`, `source_authorization.py`, `incorporation_authorization.py`: registro, permisos y gates.
- `corpus_pipeline.py`, `corpus.py`, `data_contract.py`, `storage.py`: normalización, validación, almacenamiento y contrato de datos.
- `compact_manifest.py`: manifiesto compacto, verificación de hashes, paths confinados y lectura streaming.
- `cross_split_audit.py`, `dataset.py`, `dataset_cli.py`: deduplicación, separación, contaminación y verificación.
- `snapshot_reconcile.py`: reconciliación de snapshots.
- Inventarios, planes y procedimientos bajo `data/domain/corpus_real/`.

Capacidades implementadas incluyen normalización determinista, validación de metadatos, deduplicación exacta y controles de duplicación, aislamiento por grupos/splits, SHA-256, manifiestos, streaming y persistencia/reanudación del pipeline.

### 4.4 Pendiente de datos

- Descargar/obtener el corpus y tokenizer existentes desde el HF privado en el entorno de ejecución y verificar cada hash contra el manifiesto canónico.
- Ejecutar una verificación integral de todos los registros y del aislamiento entre splits en el entorno que se usará para entrenar.
- Calcular tokens reales de train con el tokenizer canónico; informar distribución de longitudes, truncamientos, ejemplos descartados y tokens útiles.
- Definir explícitamente el muestreo/reutilización de los 19.276 registros durante 10.000 pasos: epochs equivalentes, ventanas por documento, mezcla, shuffle reproducible, padding/packing y tratamiento de documentos cortos/largos.
- Confirmar que el pipeline de streaming entrega exactamente el número de tokens/ventanas esperado sin fuga de validation/test.
- Verificar que la validación solo se usa para evaluación durante el entrenamiento y test queda fuera del proceso de entrenamiento y del ajuste.
- No concluir que el corpus es insuficiente por sus bytes o por multiplicar pasos × batch × contexto; se requiere medición real y una política de reutilización documentada.

## 5. Entrenamiento nativo

### 5.1 Código disponible

- `train.py`, `torch_train.py`, `torch_cli.py`, `train_cli.py`.
- `data_pipeline.py`: `StreamBatchIterator`, `StreamingTokenWindows` y resolución de fuentes de streaming.
- `resource_estimate.py`: estimaciones de parámetros, memoria, activaciones y estrategias.
- `health.py`: monitorización de salud del entrenamiento.
- `training_budget.py`, `preventive_stop.py`: presupuesto, estado de gasto y parada preventiva.
- `execution_gate.py`, `training_worker.py`, `run_metadata.py`: gates, worker, grant y metadatos del run.

Capacidades declaradas en el motor: AdamW, warmup y scheduler lineal/coseno, acumulación de gradientes, clipping, FP32/BF16/FP16 CUDA, seeds, detección de loss no finita, evaluación periódica, checkpoints y reanudación con estado de modelo/optimizador/scheduler/RNG/scaler cuando corresponde.

### 5.2 Configuración de entrenamiento objetivo

La configuración 30B declara:

- 10.000 pasos; batch 1; acumulación 64.
- LR 6e-5; weight decay 0,1; warmup 2.000; cosine.
- BF16; gradient checkpointing.
- Evaluación cada 500 pasos, 20 batches.
- Checkpoint cada 1.000 pasos.
- Streaming; atención solicitada `flash`.
- Estrategia prevista: FSDP multi-GPU en un solo nodo.
- Hiperparámetros: valores de planificación **NOT_TUNED**, no optimizados mediante entrenamiento.

### 5.3 Pendiente

- Validar el camino real completo desde CLI protegida hasta el worker y el proceso distribuido.
- Validar la secuencia exacta de autorizaciones/grants, hashes, ventana de entrenamiento y prevención de bypass.
- Validar scheduler, reanudación, cursor de datos y RNG para que el reinicio sea equivalente al run interrumpido.
- Medir tokens/s, step time, throughput de datos, utilización GPU, memoria máxima, estabilidad y duración total.
- Estimar si 10.000 pasos caben dentro de USD 25 con datos medidos de coste/tiempo. No extrapolar desde una oferta teórica sin medición controlada.
- Verificar que auto-stop, monitor de coste y limpieza de recursos funcionan incluso ante pérdida de conexión, excepción o cierre inesperado.
- No iniciar entrenamiento hasta cerrar todos los bloqueos de las secciones 7–9.

## 6. Distribución y escalabilidad 30B

### 6.1 Implementado parcialmente

- `distributed_train.py`: DDP/FSDP, estrategia FULL_SHARD, auto-wrap y mixed precision.
- `distributed.py`, `distributed_cli.py`: utilidades/diagnóstico distribuido.
- `rank_checkpoint.py`, `rank_checkpoint_collective.py`, `rank_checkpoint_torch.py`: estado local por rank y recuperación.
- `dcp_experimental.py`: writer/reader experimental de checkpoints distribuidos.
- `tensor_parallel_runtime.py` y herramientas relacionadas: infraestructura experimental/diagnóstica según pruebas.
- DeepSpeed/ZeRO tiene referencias/hooks opcionales, pero no se considera ruta validada.

La evidencia disponible incluye pruebas locales CPU/Gloo y simulaciones. Esto no valida CUDA/NCCL ni una ejecución de 30B.

### 6.2 Bloqueos

- FSDP FULL_SHARD + DCP sharded debe validarse en CUDA/NCCL con múltiples GPUs reales.
- No se ha demostrado inicialización, forward/backward, sincronización, guardado y recuperación a escala 30B.
- Multi-node, filesystem compartido, red, NCCL, NVLink/PCIe/IB y tolerancia a fallos no están verificados.
- Debe comprobarse la topología real del SKU GPU.ai y su compatibilidad con la estrategia exigida por el CLI.
- No aceptar como prueba de capacidad los resultados CPU/Gloo ni la mera presencia de código.
- La ruta DCP experimental y la ruta legacy monolítica deben quedar inequívocamente separadas. El entrenamiento FSDP distribuido no puede caer silenciosamente en FULL_STATE_DICT/gather completo a rank 0.

## 7. Memoria y factibilidad del 30B

Para 29.998.454.784 parámetros, BF16 y AdamW con estados FP32, los cálculos registrados son:

| Componente | Estimación |
|---|---:|
| Pesos BF16 | 55,876 GiB |
| Gradientes BF16 | 55,876 GiB |
| Master weights + momentos AdamW FP32 | 335,259 GiB |
| Total estático pesos + gradientes + optimizador | 447,012 GiB |
| Estado mínimo resumible pesos + optimizador | 391,135 GiB |

FSDP FULL_SHARD reparte el estado estático entre ranks, pero no elimina memoria de activaciones, buffers, comunicaciones ni fragmentación. La memoria de activación depende radicalmente del backend de atención y del checkpointing. El estimador conservador con atención materializada puede ser inviable; la banda eficiente de 12–60 GiB es una hipótesis analítica, no una medición.

### Resultado de la investigación GPU.ai registrada el 2026-11-17

El informe de viabilidad registra **NO-GO**:

- 4×H200 NVL: precio base registrado USD 19,14/h, VRAM insuficiente con margen y compatibilidad de driver/runtime no demostrada.
- 8×H200 SXM: USD 31,05/h, excede el techo de USD 25 incluso antes de completar el run.
- 8×A100 80GB: USD 11,25/h, VRAM insuficiente según escenarios con margen y compatibilidad no demostrada.
- 8×B200/B300: VRAM candidata en los escenarios analíticos, pero tarifas registradas exceden el presupuesto.
- No se encontró una oferta verificada que reúna simultáneamente VRAM suficiente, stack compatible, persistencia, validación FSDP/DCP y gasto total ≤USD 25.

Los precios son evidencia histórica del diagnóstico, no cotizaciones actuales garantizadas. No provisionar basándose en ellos.

## 8. Checkpoints, recuperación y almacenamiento

### 8.1 Implementado

- Checkpoints con manifiestos, hashes, validación de payload y linaje.
- Generaciones inmutables y publicación atómica en la ruta local.
- Bloqueo cooperativo con `flock` en rutas de lectura/publicación.
- Selección de checkpoint íntegro y validación fail-closed.
- Captura de optimizer/scheduler/scaler/RNG, cursor del dataset y datos de topología según el camino.
- DCP experimental con archivos sharded, manifiesto por archivo y verificación SHA-256.
- `persistent_storage.py`: backend local verificado y soporte de backend S3-compatible en código.

### 8.2 Bloqueo crítico de persistencia

La evidencia de 2026-11-17 estima:

- Checkpoint resumible mínimo: ~391,135 GiB.
- Estado estático completo: ~447,012 GiB, antes de overhead DCP.
- Espacio libre local registrado: ~143 GiB.
- No hay evidencia de volumen durable GPU.ai, snapshots, almacenamiento externo contratado ni credenciales/endpoints S3 autorizados.

Por tanto, **no está resuelta la persistencia durable del estado necesario para reanudar un entrenamiento 30B**. El disco efímero de una instancia no garantiza recuperación después de terminación/reclaim. Un export de pesos-only (~55,876 GiB) no conserva optimizer/scheduler/RNG y no equivale a un checkpoint reanudable.

La subida a HF de futuros checkpoints/pesos está autorizada, pero el mecanismo real debe demostrar que puede transferir y verificar artefactos de este tamaño sin perder la generación válida ni exceder el límite GPU. No se debe confundir autorización de almacenamiento con disponibilidad de almacenamiento o capacidad de transferencia ya probada.

### 8.3 Pendiente

- Validar DCP FSDP save/load/resume multi-rank en el stack exacto del worker.
- Probar fallos de rank, interrupciones, shard ausente/corrupto, manifiesto inválido y publicación interrumpida.
- Verificar atomicidad y recuperación desde última generación completa.
- Medir espacio real requerido, staging, transferencia y tiempo de checkpoint.
- Resolver y validar el destino durable real para checkpoints reanudables, sin convertir el presupuesto GPU total de USD 25 en límites adicionales por almacenamiento o transferencia.
- Implementar/validar sincronización a HF privado, hashes remotos, reintentos y reconciliación. No declarar sincronización automática operativa hasta probarla.
- La limpieza automática de generaciones no debe activarse sin protocolo de bloqueo/retención y pruebas; preservar generaciones válidas.

## 9. GPU.ai, contenedor y entorno

### 9.1 Código y artefactos

- `training/native/Dockerfile`.
- `training/native/docker/entrypoint.sh`.
- `training/native/docker/compose.training-worker.yml`.
- `training/native/deploy/systemd/atomic-training-worker.service.example`.
- `training/native/requirements-gpu.txt`, `requirements-optional.txt`.
- `scripts/gpuai_prep/`: diagnóstico, preparación, matriz de stack, estimación de viabilidad, persistencia y verificación del entorno.
- `notebooks/AXYRON_GPUAI_TRAINING_PREPARATION_V1.ipynb`.

El worker incluye diseño de grants firmados, validación de artefactos protegidos y aislamiento de ejecución. El runbook describe montajes de solo lectura para datos/tokenizer/autorización y volumen de salida separado.

### 9.2 Compatibilidad conocida

El pin GPU registrado es PyTorch `2.11.0+cu128`; imagen base registrada CUDA 12.9.1. El informe de stack identificó ofertas GPU.ai con driver/stack CUDA 12.4 en algunas opciones y CUDA 12.8 en otras. La compatibilidad real driver ↔ CUDA runtime ↔ PyTorch ↔ NCCL ↔ BF16 no se ha probado dentro de una instancia GPU.ai.

### 9.3 Pendiente

- Verificar versiones reales disponibles en el host GPU.ai elegido, sin provisionar hasta cerrar coste/viabilidad.
- Confirmar driver, CUDA, PyTorch, NCCL, BF16, Flash SDPA y dependencias.
- Construir/reproducir imagen de entrenamiento y verificar SBOM/hashes.
- Verificar UID/permisos, mounts read-only, volumen de salida, aislamiento de red y secretos.
- Probar auto-stop y límites de gasto en un mecanismo que no permita superar USD 25.
- Medir disco y persistencia reales; no asumir que disco local de instancia es durable.
- Validar el worker firmado end-to-end, incluido grant, clave pública, autorización, ventana y proceso torchrun.

## 10. Preflight y CLI: discrepancias conocidas

Módulos relevantes: `preflight.py`, `preflight_cli.py`, `launch.py`, `train_cli.py`, `execution_gate.py`, `preventive_stop.py`.

Se añadieron cambios recientes para que el preflight acepte manifiestos compactos y cargue el tokenizer existente, en vez de volver a entrenarlo. Deben comprobarse todas las llamadas y compatibilidad con manifiestos legacy.

Discrepancias que deben resolverse:

1. Runbook antiguo documenta rutas locales `data/domain/approved/...` y `data/domain/production_vocab/...`, pero los artefactos canónicos vigentes están en HF como `corpus/train.jsonl`, `corpus/validation.jsonl`, `corpus/manifest.json` y tokenizer en la raíz. Adaptar el runbook/config de montaje a esos paths reales sin regenerar ni mover los artefactos.
2. La configuración 30B actual declara contexto 128K; algunos informes de factibilidad anteriores calculan escenarios a 8K. No mezclar cifras ni declarar viabilidad 128K a partir de cálculos 8K.
3. El runbook anterior contiene afirmaciones contradictorias sobre techo de gasto, publicación y comandos/rutas. Debe alinearse con la autorización vigente: máximo GPU USD 25, no publicación pública, checkpoints/pesos futuros solo en HF privado y evaluación/despliegue separados.
4. Verificar `preflight_cli` contra el manifiesto compacto actual; el runbook registra que una versión anterior de esa CLI no lo soportaba. No asumir que el cambio reciente cerró todas las llamadas.
5. Revisar call sites de `preflight_manifest`, CLI, `build_profile`, `run_preflight` y `train_cli`; los nuevos argumentos de tokenizer pueden haber dejado invocaciones antiguas incompatibles.
6. Verificar integridad de tokenizer sidecar y lineage, no solo igualdad de vocab size.
7. Asegurar que los gates no se contradicen entre JSON de configuración, runbook, source registry, autorización y worker.
8. Corregir nombres obsoletos de proveedores/rutas si aparecen en documentos ejecutables; GPU.ai es el único proveedor permitido.

## 11. Evaluación e inferencia

### Implementado

- `evaluate.py`, `eval_cli.py`: loss/perplexity por split.
- Suite de dominio con completion-only token cross-entropy para filas de ingeniería de software, ciberseguridad defensiva y razonamiento.
- `infer_cli.py`, `inference.py`: carga e inferencia nativa.
- `long_context.py`: utilidades de contexto largo.
- Comparación de checkpoints y reportes JSON.
- `publication_gate.py`: gates de publicación.

### Pendiente / no autorizado

- No existe resultado de evaluación de un modelo entrenado, porque aún no hay primer entrenamiento real.
- La evaluación formal requiere autorización independiente.
- No ejecutar benchmarks formales ni usar GSM8K test fuera de la autorización específica de evaluación.
- Validar generación, calidad, seguridad, rechazo de entradas adversarias, comportamiento de contexto largo y rendimiento una vez que exista un checkpoint y autorización.
- Despliegue no autorizado; no activar endpoints de producción ni presentar el modelo como funcional.
- Los pesos aleatorios no demuestran ninguna especialidad ni capacidad útil.

## 12. Evolución autónoma y relación con AEE

El repositorio contiene `training/native/evolution_engine/` con módulos para core, experimentos, learning, memory, optimization, research, recovery, champion, evidence, registry y evaluación de evolución.

El plan general AEE contempla 30 workers, 10 motores especializados y capas compartidas (Prompt, RAG, Tools, Access, Guardrails, Cache, Router y Observability). Esto pertenece a la integración del producto y no debe confundirse con que el modelo base 30B ya esté entrenado.

Pendiente:

- Validar contratos entre modelo nativo y motores/workers.
- Asegurar schemas estrictos, validación sintáctica/semántica/de seguridad, observabilidad y control de acceso.
- Validar que los mecanismos de evolución no puedan modificar corpus, permisos, tokenizer, configuración protegida ni ejecutar entrenamiento/gasto sin gates.
- Definir y probar continuidad de linaje entre generaciones; el plan de expansión a 70B/120B/180B/250B es plan, no implementación validada.
- No permitir auto-mejora que autorice por sí misma nuevas fuentes, evaluación, despliegue o gasto.

## 13. Seguridad, integridad y controles

Capacidades existentes en módulos de fuente, worker, gates, checkpoint, manifest, storage y prevención:

- Validación de permisos por fuente y registro.
- Verificación de hash e integridad.
- Restricciones de paths y rechazo de rutas fuera del directorio autorizado en manifiestos compactos.
- Rechazo de symlinks/archivos no regulares en rutas protegidas.
- Gates fail-closed para entrenamiento y recuperación.
- Grants firmados y validación de autorización en worker.
- Prevención de gasto/stop y estado de ejecución.
- Linaje que rechaza pesos preentrenados.
- Manifiestos de artefactos y protección de archivos críticos.

Pendiente:

- Auditoría integral de todas las rutas de entrada y bypass posibles (CLI, API, worker, scripts, módulos legacy).
- Pruebas de permisos/ownership de los archivos protegidos en contenedor real.
- Pruebas de carrera, symlink/TOCTOU, interrupción y corrupción en filesystem objetivo.
- Verificar que secretos y claves nunca se incluyan en logs, imágenes o repositorio.
- Validar integridad y autenticidad de artefactos remotos; SHA-256 detecta alteraciones, pero por sí solo no prueba quién creó el archivo.
- Revisión de dependencias y cadena de suministro del entorno de entrenamiento.
- Confirmar que los gates de presupuesto y autorización son consistentes y no pueden omitirse por una ruta alternativa.

## 14. Pruebas y evidencia existente

El repositorio contiene una suite amplia bajo `tests/model-native/`, incluyendo pruebas para:

- Corpus, fuentes, autorizaciones, deduplicación, aislamiento y tokenizer.
- Modelo, inferencia, evaluación y entrenamiento.
- Preflight, gates, CLI y worker.
- Budget ledger, parada preventiva y concurrencia.
- Checkpoints legacy, integridad, publicación, recuperación y reanudación.
- DCP experimental, streaming distribuido, rank snapshots, Gloo y rutas FSDP.
- Fases de preparación e integración.

**Evidencia histórica registrada, no equivalente a aprobación de producción:**

- Informes de preparación registran ejecuciones focales de pruebas CPU/Gloo, incluidas suites con decenas de pruebas aprobadas.
- Un resumen distribuido registra pruebas CPU/Gloo y simuladas; CUDA/NCCL multi-GPU y multi-node siguen NOT VERIFIED.
- Diagnóstico de hardware guardado registra entorno CPU, sin CUDA, sin GPUs y sin NCCL. Otro probe histórico registra ausencia de PyTorch en ese entorno concreto.
- Los resultados antiguos no demuestran que el estado actual de `master` pase todas las pruebas. No se ha ejecutado una batería nueva para crear este documento.
- No se ha usado CI en esta revisión y no debe usarse como sustituto de la validación directa permitida.

Pendiente de verificación de código y ejecución local:

- Ejecutar pruebas focales de preflight/CLI y revisar fallos de compatibilidad tras los cambios recientes.
- Ejecutar regresiones de `torch_train`, checkpoint legacy y DCP.
- Ejecutar corpus/tokenizer gates y verificar los hashes reales.
- Ejecutar smoke de dos pasos en CPU solo como comprobación de flujo de software, nunca como entrenamiento de producción.
- Después de corregir, ejecutar pruebas en el VPS/entorno local autorizado; reportar cada resultado real con comando, commit, salida y estado. No afirmar “todo pasa” sin evidencia.

## 15. Inventario principal de código

Directorio principal: `training/native/atomic_native/`.

| Área | Módulos principales |
|---|---|
| Configuración/modelo | `config.py`, `model.py`, `torch_model.py`, `scaling.py`, `long_context.py` |
| Tokenizer | `tokenizer.py`, `tokenizer_cli.py`, `tokenizer_v43_incremental.py`, `production_vocab.py` |
| Datos/corpus | `acquisition_pipeline.py`, `source_adapters.py`, `source_registry.py`, `source_authorization.py`, `corpus_pipeline.py`, `corpus.py`, `compact_manifest.py`, `data_contract.py`, `storage.py`, `dataset.py`, `dataset_cli.py`, `cross_split_audit.py`, `snapshot_reconcile.py` |
| Entrenamiento | `train.py`, `torch_train.py`, `torch_cli.py`, `train_cli.py`, `data_pipeline.py`, `health.py`, `resource_estimate.py` |
| Distribuido | `distributed.py`, `distributed_cli.py`, `distributed_train.py`, `dcp_experimental.py`, `rank_checkpoint.py`, `rank_checkpoint_collective.py`, `rank_checkpoint_torch.py` |
| Checkpoint/almacenamiento | `checkpoint.py`, `lineage.py`, `persistent_storage.py`, `manifest_io.py` |
| Seguridad/gates | `execution_gate.py`, `preventive_stop.py`, `training_worker.py`, `training_budget.py`, `incorporation_authorization.py`, `publication_gate.py` |
| Preflight/infraestructura | `preflight.py`, `preflight_cli.py`, `launch.py`, `providers.py`, `hardware.py`, `hardware_cli.py`, `readiness.py`, `phase12_infrastructure_readiness.py`, `phase13_launch_protocol.py`, `phase18_preparation.py`, `phase20_activation_package.py` |
| Evaluación/inferencia | `evaluate.py`, `eval_cli.py`, `inference.py`, `infer_cli.py`, `evidence.py` |
| Evolución | `evolution_engine/` (core, experiment, learning, memory, optimization, research, recovery, champion, registry, evaluation) |

Otros elementos relevantes:

- `configs/training_axyron_30b_target_v1.json`: configuración de producción objetivo.
- `configs/training_axyron_first_real_training_v1.json`: configuración histórica/referencia; no usar como sustituto del 30B.
- `docs/model-native/`: runbooks, contratos, fases y decisiones.
- `scripts/gpuai_prep/`: preparación y análisis de viabilidad GPU.ai.
- `artifacts/gpuai-prep/` y `artifacts/gpuai-prep-verify/`: evidencias y diagnósticos históricos.
- `tests/model-native/`: suite de pruebas nativa.

## 16. Documentos existentes que deben reconciliarse

Los siguientes documentos contienen decisiones/evidencias útiles, pero no deben considerarse automáticamente más actuales que la configuración y autorizaciones vigentes:

- `training/native/README.md`
- `docs/model-native/NATIVE_ENGINE.md`
- `docs/model-native/AXYRON_30B_FIRST_TRAINING_RUNBOOK.md`
- `docs/model-native/AXYRON_FSDP_SHARDED_CHECKPOINT_DESIGN.md`
- `docs/model-native/AXYRON_CHECKPOINT_GENERATION_RETENTION_DESIGN_2026-11-12.md`
- `docs/model-native/MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md`
- `docs/model-native/F27_TRAINING_EXECUTION_BOUNDARY_ASSESSMENT.md`
- `docs/model-native/phase15/`, `phase17/`, `phase18/`, `phase20/`, `phase27/`
- `artifacts/gpuai-prep/30b_technical_blockers_resolution_2026-11-17.md`
- `artifacts/gpuai-prep/30b_production_route_feasibility_2026-11-17.md`
- `artifacts/gpuai-prep/30b_distributed_viability_summary.md`

Conflictos conocidos a corregir en esos documentos: límite económico (únicamente gasto GPU total acumulado máximo de USD 25, sin límites adicionales por hora, instancia, almacenamiento o transferencia), publicación (solo almacenamiento autorizado en HF privado; no publicación pública), rutas de corpus/tokenizer (layout canónico HF), contexto (128K configurado frente a cálculos históricos de 8K), estado de DCP (experimental/validación física pendiente) y afirmaciones de autorización/ejecución.

## 17. Lista maestra de trabajo pendiente, en orden

### P0 — Integridad documental y configuración
- [ ] Reconciliar runbook, README, informes y config con las decisiones actuales.
- [ ] Corregir paths del corpus/tokenizer al layout HF canónico.
- [ ] Eliminar contradicciones sobre presupuesto, proveedor, publicación y autorizaciones.
- [ ] Separar explícitamente contexto configurado 128K de toda evidencia histórica 8K.
- [ ] Revisar todas las llamadas de preflight y CLI después de los cambios de tokenizer/manifiesto compacto.
- [ ] Verificar lineage/hash del tokenizer y del manifiesto en el preflight.

### P1 — Datos y tokenizer
- [ ] Verificar descarga/lectura de los artefactos canónicos y hashes.
- [ ] Ejecutar auditoría de registros y splits.
- [ ] Medir tokens reales de train con tokenizer existente.
- [ ] Definir packing, sampling, epochs/reutilización, truncamiento y shuffle para 10.000 pasos.
- [ ] Probar streaming sin contaminación de validation/test.

### P2 — Corrección del motor
- [ ] Corregir errores de importación, interfaces y argumentos entre módulos/CLI.
- [ ] Corregir regresiones de checkpoint legacy y DCP.
- [ ] Verificar resume equivalente (modelo, optimizer, scheduler, scaler, RNG, cursor).
- [ ] Verificar errores no finitos, interrupción y fallo parcial.
- [ ] Ejecutar pruebas focales locales y registrar evidencia reproducible.

### P3 — Distribución y memoria
- [ ] Validar arquitectura y conteo 30B.
- [ ] Validar backend de atención eficiente y contexto 128K.
- [ ] Validar FSDP FULL_SHARD + DCP sharded con CUDA/NCCL multi-GPU.
- [ ] Medir memoria por GPU, activaciones, buffers, comunicaciones y fragmentación.
- [ ] Medir throughput y estabilidad.
- [ ] Validar topología, almacenamiento compartido y multi-node solo si la ruta lo requiere.

### P4 — Persistencia y presupuesto
- [ ] Resolver persistencia durable de checkpoint reanudable ~391 GiB o más, sin asumir que disco efímero sirve.
- [ ] Probar guardado, transferencia, hash remoto y recuperación desde HF privado.
- [ ] Verificar espacio, tiempos de I/O y retención.
- [ ] Demostrar que el gasto GPU total acumulado de la ejecución de 10.000 pasos no supera USD 25; no aplicar topes adicionales por hora, instancia u otras categorías.
- [ ] Demostrar auto-stop real, fail-safe y ausencia de recursos abandonados.
- [ ] Si no se puede demostrar todo lo anterior dentro de las autorizaciones existentes, mantener NO-GO; no provisionar.

### P5 — Ejecución autorizada (solo cuando P0–P4 estén cerrados)
- [ ] Preflight final con commit/config/manifiestos/tokenizer fijados.
- [ ] Confirmar grants y autorizaciones de fuentes.
- [ ] Confirmar GPU.ai, stack, hardware, presupuesto y persistencia.
- [ ] Ejecutar los 10.000 pasos autorizados desde inicialización aleatoria.
- [ ] Guardar checkpoints y pesos en el HF privado autorizado; verificar hashes y recuperación.
- [ ] Registrar métricas, logs, linaje, coste y estado final del run.

### P6 — Actividades separadas, todavía no autorizadas
- [ ] Evaluación formal independiente.
- [ ] Promoción/aceptación del checkpoint.
- [ ] Despliegue e integración como modelo de producción.
- [ ] Publicación o distribución de pesos fuera del HF privado.

## 18. Criterio de finalización

El modelo nativo no se considerará listo para entrenamiento real hasta que P0–P4 estén cerrados con evidencia verificable y el preflight completo sea positivo. No se considerará entrenado hasta que exista un run real terminado o recuperable, con métricas, coste y linaje. No se considerará evaluado, desplegado ni publicado por el mero hecho de que existan módulos o documentación para esas funciones.

**Estado a esta actualización:** preparación de software y datos existente; primera ejecución real no realizada; pesos/checkpoints de producción inexistentes; ruta 30B GPU.ai marcada NO-GO por los bloqueos técnicos y económicos documentados.