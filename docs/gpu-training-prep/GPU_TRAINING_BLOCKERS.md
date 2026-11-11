# GPU Training Blockers

Estado a la fecha de la evidencia. Un bloqueador solo se cierra con evidencia, no con código.

## 1. Bloqueadores de hardware y ejecución

| ID | Bloqueador | Estado | Evidencia actual | Desbloqueo |
|---|---|---|---|---|
| H1 | Sin GPU/CUDA en el host | BLOCKED | `torch.cuda.is_available()=false`, `nvidia-smi` ausente | Host GPU o alquiler autorizado |
| H2 | Multi-GPU/NCCL no ejecutado | NOT_VERIFIABLE | `environment_summary` reporta `NOT_VERIFIED` | Ejecución real con ≥2 GPUs |
| H3 | Multi-nodo no implementado/probado | NOT_VERIFIABLE | Sin infraestructura | Cluster y pruebas de red/recuperación |
| H4 | Throughput/VRAM reales desconocidos | NOT_VERIFIABLE | Solo estimaciones estáticas | Medición en GPU |
| H5 | Imagen Docker no construida | NOT_VERIFIED | Dockerfile presente | Build y ejecución en proveedor |

## 2. Bloqueadores de datos

| ID | Bloqueador | Estado | Desbloqueo |
|---|---|---|---|
| D1 | Sin corpus de producción autorizado | BLOCKED | Corpus con licencia/procedencia/autorización auditadas |
| D2 | Sin tokenizer de 65.536 entrenado/validado | BLOCKED | El algoritmo incremental ya lo soporta; falta entrenarlo sobre el corpus aprobado |
| D3 | Dedup near-dup acotada | LIMITACIÓN | MinHash/LSH externo; en streaming se hace en preparación, no en el trainer |
| D4 | Sin evaluación de calidad de datos | PENDIENTE | Muestreo y revisión humana |

## 3. Bloqueadores de arquitectura

| ID | Bloqueador | Estado | Desbloqueo |
|---|---|---|---|
| A1 | Capacidad 125K no demostrada | NOT_VERIFIABLE | Modelo entrenado + benchmark |
| A2 | Integración TP en atención/MLP | NOT_IMPLEMENTED | Implementar y probar |
| A3 | Pipeline parallelism | NOT_IMPLEMENTED | Implementar y probar |
| A4 | DeepSpeed integrado en trainer | NOT_IMPLEMENTED | Integrar o retirar del plan |
| A5 | Resume FSDP | NOT_VERIFIED | Probar con FSDP real |
| A6 | `growth.py` no soporta arquitectura v2 | LIMITACIÓN | Adaptar o restringir |

## 4. Bloqueadores de organización

| ID | Bloqueador | Estado | Desbloqueo |
|---|---|---|---|
| O1 | Sin presupuesto/coste aprobado | BLOCKED | Autorización y tarifa real |
| O2 | HF sin autenticación | BLOCKED | Token con permisos, fuera de logs |
| O3 | Sin autorización de publicación | BLOCKED | Aprobación del propietario |
| O4 | Sin evaluación independiente | PENDIENTE | Benchmark externo/held-out |

## 5. Bloqueadores de evidencia

| ID | Bloqueador | Estado | Desbloqueo |
|---|---|---|---|
| E1 | Anomalía temporal histórica sin resolver | UNRESOLVED | Rastrear origen; no reescribir historia |
| E2 | Sin evidencia GPU | BLOCKED | Ejecución y registro |
| E3 | Checkpoint smoke no representativo | LIMITACIÓN | No usarlo como modelo entrenado |

## 6. Estado de remediación de software (2026-11-11)

| ID | Bloqueador | Estado tras el ciclo | Nota |
|---|---|---|---|
| S1 | Corpus completo en memoria/tensor | CERRADO_EN_CPU | Manifiesto compacto sin textos + verificación JSONL progresiva; una ventana por vez |
| S2 | Resume sin posición de datos | CERRADO_EN_CPU | `dataset_state` obligatorio, horizonte de scheduler persistido y resume DDP/Gloo probado |
| S3 | Tokenizer O(vocab × corpus) | CERRADO_EN_CPU | BPE incremental; objetivo 65.536 soportado por algoritmo |
| S4 | Bypass de preflight | CERRADO_EN_CPU | Flag eliminado; FAIL/BLOCKED detienen |
| S5 | Falsos positivos gitleaks | CERRADO | 3 fingerprints exactos; 0 hallazgos en 783 commits previos; CI audita el commit correctivo |
| S6 | Docker/GPU sin validar | ABIERTO | Imagen no construida; rueda CUDA efectiva no verificada |
| S7 | Agotamiento desigual de streams por rank | CERRADO_EN_CPU | Plan previo con mínimo global, truncado de cola explícito, mismo número de microbatches y fallo coordinado antes de DDP; probado con Gloo de 2 procesos |

Cerrar S1–S5 y S7 no cierra ningún bloqueador de GPU/datos de las secciones anteriores.

## 7. Regla de desbloqueo

Cada fila se cierra solo con artefacto verificable: log, hash, medición, checkpoint, informe. Un cambio de código no cierra un bloqueador de hardware. `250B` permanece bloqueado hasta cerrar H2–H4, D1–D2, A1–A5, O1–O4 y E2.
