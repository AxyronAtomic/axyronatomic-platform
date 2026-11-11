# Distributed Training Architecture

Implementación en `training/native/atomic_native/distributed_train.py`, integrada en `torch_train.py` y expuesta por `train_cli.py`.

## 1. Matriz de estado

| Capacidad | Estado real | Evidencia |
|---|---|---|
| Inicialización de process group (`nccl`/`gloo`/`mpi`) | IMPLEMENTADO | `init_process_group`, no-op con `world_size=1` |
| DDP | IMPLEMENTADO, no ejecutado multi-GPU | `wrap_model(strategy="ddp")` usa `DistributedDataParallel` |
| FSDP | IMPLEMENTADO, no ejecutado multi-GPU | `_wrap_fsdp` con `transformer_auto_wrap_policy`, mixed precision y `use_orig_params` |
| Checkpoint de estado completo | IMPLEMENTADO | `gather_full_state_dict`, `gather_full_optimizer_state_dict`; rank 0 escribe |
| Resume FSDP | **NO VERIFICADO** | El trainer lanza `NotImplementedError("fsdp_resume_not_verified")` |
| Particionado de datos | IMPLEMENTADO / PROBADO_EN_CPU | `partition_indices`; plan balanceado de ventanas y microbatches por rank con Gloo de 2 procesos |
| Primitivas tensor-parallel | IMPLEMENTADO (lineales) | `ColumnParallelLinear`, `RowParallelLinear` |
| Integración TP en atención/MLP | **NOT_IMPLEMENTED** | `tensor_parallel_plan` lo declara |
| Pipeline parallelism | **NOT_IMPLEMENTED** | `DistributedConfig(pipeline_parallel_size>1)` falla |
| DeepSpeed ZeRO | Config generada; trainer **no** integrado | `build_deepspeed_config`; `strategy="zero"` rechazado por CLI |
| Multi-nodo | **NOT_VERIFIED** | Sin hardware ni NCCL |
| Recuperación distribuida | **PROBADO_EN_CPU (DDP/Gloo, 2 procesos)** | `test_distributed_streaming.py`: plan hash persistido, checkpoint completo, `dataset_state` 2→4 ventanas y resume por ambos ranks; NCCL/multi-nodo siguen NOT_VERIFIED |

## 2. Flujo en entrenamiento

1. `train_cli` construye `DistributedConfig(enabled=world_size>1, strategy=ddp|fsdp)`.
2. `init_process_group` usa `env://` con `MASTER_ADDR`/`MASTER_PORT`; `torchrun` los aporta.
3. El modelo se crea y se envuelve antes del optimizador (`wrap_model`).
4. El process group se inicializa **antes** de resolver las fuentes de streaming; cada `StreamSourceSpec` recibe el `rank`/`world_size` reales y divide por posición de documento (`index % world_size == rank`). El fingerprint de fuente excluye rank/world. Cada rank usa un `torch.Generator` sembrado de forma distinta para batches.
5. Antes del primer forward, `plan_balanced_streams` tokeniza cada shard sin materializarlo, reúne documentos/tokens/ventanas por rank y fija el mínimo global de ventanas. Todos los ranks truncan su cola al mismo presupuesto y ejecutan exactamente los mismos microbatches. Cada rank escribe el mismo `stream-plan.json` en su `out-dir` y su SHA-256 queda en `dataset_state`.
6. La evaluación usa el mismo número de llamadas por rank, calculado a partir del mínimo global; el último batch puede ser parcial, pero ningún rank hace una llamada adicional ni se salta el `all_reduce`.
7. Al guardar: cada rank aporta estado completo; solo rank 0 escribe `.pt` y manifiesto; los demás esperan `barrier`. El `dataset_state` guarda rank/world, ventanas consumidas, ventanas balanceadas y hash del plan; el resume valida `world_size`, fingerprint de fuente y hash del plan. La carga usa el modelo sin envolver DDP.
8. Al terminar u ocurrir OOM/interrupción: checkpoint de recuperación y limpieza de process group.

### 2.1 Política ante agotamiento desigual

- La partición por documento sigue siendo determinista y disjunta; la unión de shards cubre el split completo, aunque el total no sea divisible.
- El presupuesto de entrenamiento es `min(ventanas locales de todos los ranks)`. Los ranks con más ventanas descartan únicamente la cola sobrante; no hay duplicación ni padding silencioso.
- Si `ventanas_iniciales + steps × batch_size × grad_accum_steps` excede ese mínimo, todos los ranks fallan de forma coordinada con `distributed_stream_insufficient_train_windows` **antes** de entrar en una secuencia DDP incompatible.
- Si el mínimo no alcanza ni un batch de evaluación, todos fallan con `distributed_stream_insufficient_evaluation_windows`.
- El tamaño descartado, los conteos por rank y los microbatches planificados se registran en `stream-plan.json`; no se presenta como cobertura completa del split.

## 3. Comandos reproducibles

Single GPU:

```bash
PYTHONPATH=training/native python3 -m atomic_native.train_cli \
  --profile 1B --strategy none --device cuda \
  --manifest corpus.json --tokenizer tokenizer.json --out-dir /persistent/run-1b
```

Multi-GPU FSDP:

```bash
torchrun --nproc_per_node=8 --standalone -m atomic_native.train_cli \
  --profile 7B --strategy fsdp --world-size 8 --device cuda \
  --manifest corpus.json --tokenizer tokenizer.json \
  --out-dir /persistent/run-7b --resume /persistent/run-7b/checkpoint-last.pt
```

`torchrun` debe ejecutarse con `PYTHONPATH` que incluya `training/native` o dentro de la imagen, donde ya está configurado.

## 4. Verificación requerida antes de confiar

- `torchrun --nproc_per_node=2` con dos GPUs reales y `gloo` como control.
- Igualdad de pérdida entre single-GPU y DDP con el mismo seed y datos.
- Verificar que todos los ranks ejecutan el mismo número de microbatches con documentos de longitud desigual y que un shard insuficiente falla antes de DDP.
- Comprobación de que el estado reunido en rank 0 reproduce exactamente el modelo.
- Interrupción forzada, reanudación y comparación de métricas.
- FSDP: verificar sharding real, memoria por GPU y checkpoint completo.
- NCCL: `NCCL_DEBUG=INFO` sin errores, `all_reduce` correcto.
- Multi-nodo: reloj, MTU, puertos, tolerancia a fallo de nodo.

Nada de esto se marca verificado desde CPU. `environment_summary()` lo reporta como `NOT_VERIFIED`.
