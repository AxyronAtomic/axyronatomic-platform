# Training Acceptance Criteria

Criterios medibles y evidencia exigida. Ningún criterio se satisface por diseño, estimación o simulación. `PASS` de pre-flight no equivale a aceptación.

## 1. Criterios por etapa

### CPU / infraestructura (actual)
- [x] Suite nativa CPU histórica de la misión V4.1: 337 tests OK en CI `43091924262` (commit `cac3a9814822602830273a192e83b1f509591933`).
- [ ] Suite ampliada a 338 tests: CI pendiente de runner (`43095399661` y ejecuciones posteriores en cola); no marcar PASS hasta obtener conclusión `success`.
- [x] Presets con conteo exacto y desviación < 5%.
- [x] Pre-flight distingue PASS/BLOCKED/FAIL.
- [x] KV cache equivale al forward completo (delta < `1e-4`).
- [x] Pipeline de datos: filtrado, dedup, packing, registro y manifiestos verificables.
- [x] Sin secretos en el diff; sin cambios en ramas oficiales.

### Smoke en GPU (pendiente, requiere hardware)
- [ ] Arranque en CUDA sin errores; hardware y versiones registradas.
- [ ] Forward/backward con pérdida finita durante ≥ 20 pasos.
- [ ] Checkpoint escrito, releído y verificado por SHA.
- [ ] Resume reproduce el paso siguiente con la misma pérdida (± tolerancia declarada).
- [ ] Sin OOM en la configuración declarada.

### Small model (pendiente)
- [ ] Pérdida de validación desciende de forma sostenida.
- [ ] Train y validation no divergen de forma inexplicable.
- [ ] Throughput y VRAM medidos y registrados.
- [ ] Interrupción y reanudación probadas.
- [ ] Evaluación en test reservado, sin contaminación.

### Distribuido (pendiente)
- [ ] DDP multi-GPU con pérdida equivalente a single-GPU bajo el mismo seed/datos.
- [ ] FSDP: sharding real, estado completo reunido y checkpoint correcto.
- [ ] NCCL estable; `all_reduce` correcto.
- [ ] Recuperación tras fallo de un proceso.
- [ ] Multi-nodo: comunicación y reanudación probadas.
- [ ] TP/PP solo si están implementados y probados; hoy no lo están.

### Contexto largo (pendiente)
- [ ] Entrenamiento progresivo 8K → 16K → 32K → 64K → 125K.
- [ ] Pérdida por tramos de posición estable.
- [ ] Passkey retrieval y coherencia medidos en test reservado.
- [ ] Memoria y throughput medidos a cada longitud.
- [ ] Comparación con línea base sin extensión.

### 250B (bloqueado)
- [ ] Todos los criterios distribuidos y de contexto largo.
- [ ] FSDP + TP + PP multi-nodo verificados.
- [ ] Memoria y throughput medidos a escala.
- [ ] Corpus de producción auditado y tokenizer de 65.536.
- [ ] Presupuesto aprobado y autorización del operador.
- [ ] Evidencia firmada/hasheada sin datos faltantes.

## 2. Evidencia mínima por ejecución

JSON con: SHA de código, timestamp UTC, host/hardware, versiones (Python, PyTorch, CUDA, NCCL), configuración, hash de corpus/tokenizer/manifiesto, precisión, batch/accum/contexto, parámetros, métricas (loss, grad norm, tokens/s), VRAM pico (medida), duración, coste real, checkpoints y hashes, estado de verificación.

## 3. Reglas de clasificación

| Etiqueta | Significado |
|---|---|
| IMPLEMENTADO | Código existe |
| PROBADO_EN_CPU | Ejecutado en CPU en este host |
| PROBADO_EN_GPU | Ejecutado en GPU física con evidencia |
| NO_VERIFICABLE | No puede probarse desde el entorno actual |
| PENDIENTE | No implementado o no ejecutado |

Prohibido: marcar GPU desde CPU, presentar estimaciones como medidas, usar el checkpoint smoke como modelo entrenado, afirmar 250B/125K sin evidencia.

## 4. Criterio de release

Un release de pesos exige: entrenamiento completado, evaluación independiente, revisión de seguridad y licencias, autorización del propietario y repositorio privado verificado. Nada de esto está satisfecho.
