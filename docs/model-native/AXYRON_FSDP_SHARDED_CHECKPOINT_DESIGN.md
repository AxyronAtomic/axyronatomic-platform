# AXYRON — diseño de checkpoints fragmentados para FSDP

**Estado:** diseño técnico; no implementado ni validado en runtime  
**Alcance:** persistencia y recuperación de checkpoints distribuidos para el modelo nativo AXYRON  
**Objetivo:** evitar reunir el estado completo del modelo y del optimizador en la RAM de rank 0  
**Restricciones:** no habilita entrenamiento, evaluación, adquisición de GPU ni publicación de artefactos.

## 1. Hallazgo confirmado en el código actual

La ruta actual de guardado en `torch_train.py` llama a:

- `gather_full_state_dict(model)`
- `gather_full_optimizer_state_dict(model, optimizer)`

Para FSDP, ambos helpers usan configuraciones de estado completo con `offload_to_cpu=True` y `rank0_only=True`. Después, rank 0 entrega esos diccionarios a `_save_training_checkpoint_unlocked`, que construye un payload monolítico con `model_state` y `optimizer_state` y lo serializa mediante `torch.save`.

Esto evita mantener una segunda copia del archivo completo durante la verificación de lectura, pero **no evita concentrar el estado completo del modelo y del optimizador en memoria de CPU durante el guardado**. Para un modelo de 30B, esa ruta no es una estrategia de checkpoint adecuada sin una capacidad de RAM extraordinaria y explícitamente medida.

La restauración distribuida continúa protegida por `distributed_resume_not_verified`. No debe retirarse esa protección con el diseño solamente.

## 2. Decisión de arquitectura

Adoptar un almacén de generaciones fragmentadas y coordinadas, basado en las APIs públicas de `torch.distributed.checkpoint` (DCP), sujeto a una prueba de compatibilidad con la versión PyTorch fijada para el worker.

Principios obligatorios:

1. Cada rank participante escribe su parte del estado distribuido; ningún rank materializa el estado global completo.
2. El guardado y la carga son operaciones colectivas: todos los ranks deben participar en el mismo orden.
3. Los pesos y el estado del optimizador se guardan mediante una representación distribuida compatible con FSDP; no se convierten primero en diccionarios globales.
4. El protocolo conserva RNG por rank, cursor del stream/dataset, scheduler, scaler, paso global, topología y huellas de configuración/corpus/tokenizer.
5. La recuperación solo acepta generaciones completas, verificadas y compatibles con la topología solicitada.
6. Un fallo de cualquier rank invalida la generación candidata; la generación publicada anterior no se modifica.

DCP es la dirección técnica propuesta, no una dependencia ya confirmada ni una implementación existente. Antes de adoptarla deben fijarse y probarse las firmas exactas de API para la versión PyTorch del entorno objetivo.

## 3. Formato de generación propuesto

Directorio temporal único dentro del almacén del checkpoint:

```text
.checkpoint.pt.generations/
  .staging-<generation-id>/
    dcp/                    # shards y metadata escritos colectivamente
    rank-state/
      rank-00000.json       # RNG y estado local serializable
      rank-00001.json
      ...
    generation-manifest.json
```

Después de validar y sincronizar la generación, el publicador la mueve a un nombre inmutable:

```text
checkpoint.pt.<generation-id>/
  dcp/
  rank-state/
  generation-manifest.json
```

El puntero público actual debe continuar usando el mecanismo atómico ya existente, pero solo puede cambiar después de confirmar que todos los ranks terminaron, que los archivos requeridos existen y que el manifiesto final está completo. No reutilizar ni sobrescribir una generación publicada.

El esquema del manifiesto debe incluir, como mínimo:

- formato y versión del protocolo;
- generation ID y global step;
- número de ranks, estrategia, backend y topología;
- fingerprint de configuración y arquitectura;
- hashes de tokenizer, corpus y manifest del dataset;
- listado relativo de archivos, tamaño y SHA-256;
- metadatos DCP necesarios para lectura;
- lista de estados por rank y su digest;
- estado de completitud y versión del protocolo de captura;
- scheduler/scaler y presencia de RNG por rank.

Los paths del manifiesto deben ser relativos, normalizados y confinados al directorio de la generación. Rechazar traversal, symlinks inesperados, archivos no regulares y manifiestos incompletos.

## 4. Protocolo de guardado

1. Todos los ranks verifican autorización y calculan el mismo generation ID/protocolo/topología.
2. Rank 0 crea el staging directory y comunica el resultado mediante una operación colectiva; ningún rank escribe si la preparación falla.
3. Todos los ranks capturan estado local (RNG, cursor local, sampler/data generator y metadatos) y reportan errores colectivamente antes de avanzar.
4. Todos los ranks llaman a DCP para escribir el estado distribuido de modelo y optimizador en el staging directory.
5. Cada rank sincroniza los archivos locales que le correspondan y reporta inventario/errores; rank 0 no publica si falta un rank o shard.
6. El coordinador verifica metadata, paths, tamaños y hashes; construye y sincroniza el manifiesto final.
7. Todos los ranks participan en la confirmación final. Solo entonces rank 0 mueve staging a generación inmutable y actualiza el puntero público atómicamente.
8. Si ocurre cualquier error antes del cambio de puntero, se conserva intacta la generación actual. El staging incompleto queda marcado para inspección/limpieza explícita; no se borra automáticamente en esta primera versión.

No asumir que `fsync` en rank 0 sincroniza archivos creados por otros ranks o nodos. La garantía de durabilidad debe especificarse según el almacenamiento compartido o el sistema de archivos distribuido realmente usado.

## 5. Protocolo de recuperación

1. Todos los ranks leen la misma referencia de generación y verifican manifiesto, formato, hashes, topología y compatibilidad antes de mutar el modelo.
2. Validar que el número de ranks y la topología sean compatibles. El remapeo entre topologías distintas queda fuera de la primera versión.
3. Todos los ranks construyen el mismo objeto de estado y participan en la carga DCP.
4. Restaurar optimizer state mediante la API compatible con FSDP/DCP, sin materializar un optimizer state global en rank 0.
5. Restaurar scheduler, scaler, RNG y estado local de cada rank.
6. Verificar colectivamente el paso, cursor y fingerprints restaurados.
7. Reanudar solo si todos los ranks confirman éxito; ante fallo parcial, abortar el proceso distribuido y mantener el checkpoint intacto.

La restauración debe ser transaccional respecto al estado del proceso: no permitir que algunos ranks continúen el entrenamiento mientras otros fallaron al cargar.

## 6. Compatibilidad y límites

Antes de implementar:

- fijar la versión PyTorch real del worker GPU.ai;
- verificar disponibilidad y firmas de `torch.distributed.checkpoint`;
- probar FSDP state-dict APIs y DCP en una matriz mínima de versiones;
- verificar soporte del backend y del filesystem de destino;
- definir si el almacenamiento es local por nodo o compartido;
- verificar si el optimizador elegido es compatible con el camino distribuido;
- determinar cómo se almacenan y restauran RNG y cursores por rank.

No introducir fallback silencioso a `FULL_STATE_DICT`. Si DCP no está disponible o falla, abortar el guardado/restore distribuido con un error explícito.

## 7. Pruebas obligatorias antes de habilitar

- Guardado/carga DCP FSDP multiproceso en CPU con modelo pequeño, si la versión PyTorch lo soporta.
- Guardado/carga en GPU con la versión exacta del worker.
- Comprobación de equivalencia de pesos, optimizer, scheduler, scaler y RNG tras reanudación.
- Fallo simulado de un rank antes, durante y después de escribir shards.
- Shard ausente, truncado, hash incorrecto y metadata corrupta.
- Interrupción antes del manifiesto, después del manifiesto y antes/después del cambio de puntero.
- Confirmar que la generación anterior sigue siendo legible en todos los fallos pre-publicación.
- Confirmar que ningún camino llama a `gather_full_state_dict` ni `gather_full_optimizer_state_dict` en el modo DCP.
- Rechazo de topología incompatible y de manifests con paths inseguros.
- Pruebas reales multiproceso en Linux y filesystem objetivo.

## 8. Plan de implementación por etapas

- **S1 — compatibilidad:** identificar versión PyTorch objetivo y probar APIs DCP/FSDP sin modificar el camino de producción.
- **S2 — writer experimental (parcial):** `training/native/atomic_native/dcp_experimental.py` escribe staging DCP (`torch.distributed.checkpoint.save`) con metadatos base; requiere proceso distribuido inicializado (experimental, no integrado en entrenamiento).
- **S3 — integridad/publicación (parcial, experimental):** rank0 escribe `dcp_experimental_manifest.json` con SHA-256 por archivo y `fsync`; publicación atómica opcional a `publish_dir/<generation_id>`. Pruebas `test_dcp_experimental_s3.py` verifican manifest/hashes. Pendiente: fallos simulados, corrupción de shards, interrupciones y limpieza de staging.
- **S4 — reader (parcial, experimental):** `verify_dcp_experimental_dir` valida manifest, paths seguros, tamaños y SHA-256; `load_dcp_experimental_dir` verifica y llama `torch.distributed.checkpoint.load` (colectivo). Prueba gloo 1 proceso (`test_dcp_experimental_s4.py`) cubre save→verificación→load básico. Pendiente: topología estricta, restore transaccional completo (optim/scheduler/extra), pruebas multi-rank reales.

- **S5 — integración (decisión actual):** **no integrado** en `torch_train`/`save_training_checkpoint`. Camino de producción: checkpoint monolítico por generaciones con `FULL_STATE_DICT`/gather (no escalable a 30B). DCP experimental solo en `atomic_native.dcp_experimental`; activación futura requiere flag explícito y save/load colectivos validados. Legacy monolítico se conserva hasta ruta sharded validada end-to-end.

- **S6 — validación (parcial):** pruebas gloo 1 proceso para writer/reader experimental OK. **Pendiente:** pruebas multiproceso gloo/NCCL multi-rank estables en el entorno objetivo, fallos/interrupciones simuladas, corrupción de shards y medición de RAM host por rank (CPU/GPU worker real).
- **S4 — reader:** recuperación DCP, estado por rank, verificación de topología y restauración transaccional.
- **S5 — integración:** seleccionar explícitamente el formato sharded; mantener el formato monolítico legacy solo para lectura/compatibilidad según política.
- **S6 — validación:** pruebas CPU/GPU multiproceso, interrupciones y medición de RAM host por rank.

## 9. Estado y decisión (actualizado)

**S1 (evidencia local, venv actual):** `torch==2.15.0+cpu` (Python 3.12). `torch.distributed.checkpoint` importable (`HAS_DCP=1`) con APIs (`save/load/state_dict_saver/load_state_dict`, etc.). FSDP state-dict APIs importables. **Pendiente obligatorio antes de habilitar:** versión PyTorch/CUDA/NCCL real del worker GPU.ai, pruebas multiproceso reales y política de filesystem (local por nodo vs compartido).

**No implementado (producción):** writer DCP, reader DCP, manifiesto de shards DCP, publicación distribuida transaccional y recuperación FSDP distribuida integrada al entrenamiento. El guardado FSDP actual usa `FULL_STATE_DICT`+gather a rank0 (no escalable a 30B).

**Implementado previamente:** helpers de estado completo FSDP, publicación monolítica por generaciones, manifiesto/hash, snapshots por rank y guardas de recuperación distribuida.

**Decisión:** mantener `distributed_resume_not_verified`. Próximo paso de código: **S2** (writer experimental en staging, fuera del camino estable) y luego S3–S4 con pruebas.
