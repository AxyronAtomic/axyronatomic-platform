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
| Particionado de datos | IMPLEMENTADO | `partition_indices` |
| Primitivas tensor-parallel | IMPLEMENTADO (lineales) | `ColumnParallelLinear`, `RowParallelLinear` |
| Integración TP en atención/MLP | **NOT_IMPLEMENTED** | `tensor_parallel_plan` lo declara |
| Pipeline parallelism | **NOT_IMPLEMENTED** | `DistributedConfig(pipeline_parallel_size>1)` falla |
| DeepSpeed ZeRO | Config generada; trainer **no** integrado | `build_deepspeed_config`; `strategy="zero"` rechazado por CLI |
| Multi-nodo | **NOT_VERIFIED** | Sin hardware ni NCCL |
| Recuperación distribuida | **PROBADO_EN_CPU (DDP/Gloo, 2 procesos)** | `test_distributed_streaming.py`: checkpoint completo, `dataset_state` 2→4 ventanas y resume por ambos ranks; NCCL/multi-nodo siguen NOT_VERIFIED |

## 2. Flujo en entrenamiento

1. `train_cli` construye `DistributedConfig(enabled=world_size>1, strategy=ddp|fsdp)`.
2. `init_process_group` usa `env://` con `MASTER_ADDR`/`MASTER_PORT`; `torchrun` los aporta.
3. El modelo se crea y se envuelve antes del optimizador (`wrap_model`).
4. El process group se inicializa **antes** de resolver las fuentes de streaming; cada `StreamSourceSpec` recibe el `rank`/`world_size` reales y divide por posición de documento (`index % world_size == rank`). El fingerprint de fuente excluye rank/world. Cada rank usa un `torch.Generator` sembrado de forma distinta para batches.
5. Evaluación reduce pérdida media con `all_reduce`.
6. Al guardar: cada rank aporta estado completo; solo rank 0 escribe `.pt` y manifiesto; los demás esperan `barrier`. El `dataset_state` guarda rank/world y el resume valida el `world_size` actual; la carga usa el modelo sin envolver DDP.
7. Al terminar u ocurrir OOM/interrupción: checkpoint de recuperación y limpieza de process group.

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
- Comprobación de que el estado reunido en rank 0 reproduce exactamente el modelo.
- Interrupción forzada, reanudación y comparación de métricas.
- FSDP: verificar sharding real, memoria por GPU y checkpoint completo.
- NCCL: `NCCL_DEBUG=INFO` sin errores, `all_reduce` correcto.
- Multi-nodo: reloj, MTU, puertos, tolerancia a fallo de nodo.

Nada de esto se marca verificado desde CPU. `environment_summary()` lo reporta como `NOT_VERIFIED`.
