# AXYRON 30B — Runbook de primer entrenamiento (preparación, NO ejecutado)

**Modelo/config objetivo:** `AxyronAtomic-v1.0-APEX-AEE` / `configs/training_axyron_30b_target_v1.json` (`axyron_30b_target_v1`)  
**Parámetros realizados (arquitectura implementada):** 29,998,454,784 (denso, sin MoE activo)  
**Estado:** PREPARACIÓN TÉCNICA. El usuario autorizó entrenamiento del modelo durante **10.000 pasos** y el uso de **todo el saldo disponible en su cuenta GPU.ai**, exclusivamente para este entrenamiento (2026-11-18). El techo de gasto será el saldo real verificado inmediatamente antes de provisionar; quedan prohibidos recargas, sobregiros, cargos externos, renovaciones y gastos fuera de este entrenamiento. Antes de iniciar debe superarse el preflight técnico y quedar configurado un límite operativo/auto-stop que impida superar el saldo disponible. Evaluación formal, despliegue y publicación de pesos siguen requiriendo autorizaciones separadas.

## 1. Doble verificación de autorización (obligatoria, antes de cualquier comando de lanzamiento)

1. La autorización de entrenamiento está registrada en la config: `execution_authorization.authorized == true` y `training_execution_blocked == false`. El plan se fija en **10.000 pasos**. Esto no omite los preflight ni los guards técnicos.
2. Alcance autorizado: (a) provisión GPU.ai y entrenamiento, con gasto acumulado máximo igual al **saldo disponible verificado de la cuenta GPU.ai al iniciar**; (b) inicio solo después de demostrar compatibilidad, viabilidad, persistencia, sharding y mecanismo de auto-stop. Evaluación formal, despliegue y publicación de pesos no están autorizados por este registro. Si el coste estimado o real amenaza superar el saldo disponible verificado, **STOP**.
3. Registrar referencia de autorización `USER_APPROVAL_2026-11-18`, fecha, operador, commit Git y hash de config/manifiestos en `runs/axyron_30b/<run_id>/run_metadata.json` antes de iniciar.
4. Prohibido: reconstruir tokenizer/corpus, modificar manifiestos/autorizaciones/fuentes, publicar pesos/checkpoints, crear ramas/repos.

## 2. Preflight (entorno y hardware) — debe pasar y quedar evidenciado

**Entorno (reproducible):**
- Python 3.12.x, `pytest` disponible, `torch` compatible con el runtime validado en el worker objetivo (no asumir), dependencias `training/native/requirements-optional.txt` y, en nodo GPU, `training/native/requirements-gpu.txt`.
- **Compatibilidad de versiones (verificada 2026-11-16 en índice PyTorch, NO en GPU.ai):** índice `https://download.pytorch.org/whl/cu128` publicó hasta `2.11.0+cu128` (2.14.1+cu128 no disponible). `requirements-gpu.txt`/`Dockerfile` fijados a `torch==2.11.0+cu128` (CUDA wheel 12.8) sobre base `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`. **Requisito bloqueante:** en la instancia GPU.ai validar instalabilidad y compatibilidad real driver NVIDIA ↔ CUDA runtime/toolkit ↔ `torch.version.cuda` ↔ NCCL ↔ BF16 antes de cualquier preflight de ejecución; si no coincide, STOP.
- `export PYTHONPATH="$PWD/training/native"` desde raíz del repo.
- Verificar: `python -c "import torch, atomic_native; print(torch.__version__, torch.cuda.is_available(), getattr(torch.version,'cuda',None))"` y backends distribuidos.

**Hardware/GPU (medir, no asumir):**
- GPUs visibles, VRAM total/libre por dispositivo, `nvidia-smi`/`torch.cuda.mem_get_info`, driver/CUDA/NCCL, RAM host, CPU, disco persistente libre.
- Interconexión (NVLink/PCIe/IB si aplica), filesystem compartido o local por nodo, latencia/anchura de banda si es multi-nodo.
- Estimación teórica 30B (bf16, AdamW fp32 master+moments 12 B/param): estados estáticos ~447 GiB (55.88 pesos + 55.88 grads + 335.26 optimizador), antes de activaciones y buffers. La estimación anterior de activaciones para 8K queda obsoleta: a contexto objetivo 128K, memoria pico, atención, buffers y viabilidad deben medirse; no extrapolar linealmente ni asumir que cabe. Requiere sharding multi-GPU real validado.
- **Métricas a medir antes de provisionar/ejecutar:** VRAM pico por rank, tokens/s, step time, overhead comunicación, tiempo checkpoint save/load, throughput I/O, estabilidad >N pasos, uso disco.

**Comandos de verificación locales/GPU.ai (rutas y CLI reales, verificados localmente en CPU donde aplica, commit `0a7a970cf2d92c011598d0851e563eeea67c51bc`, `PYTHONPATH=training/native`):**
```bash
cd /home/korzadi/axyronatomic-platform   # ajustar a raíz del checkout en host GPU.ai
export PYTHONPATH="$PWD/training/native"
export AXYRON_GPU_PROVIDER=gpuai         # solo en host GPU.ai verificado

# Diagnóstico host/distribuido (solo lectura; verificados local CPU, RC=0)
python -m atomic_native.hardware_cli
python -m atomic_native.distributed_cli
nvidia-smi -q || true
python - <<'PY'
import torch
print({'torch':torch.__version__,'cuda':getattr(torch.version,'cuda',None),'avail':torch.cuda.is_available(),'n':torch.cuda.device_count(),'bf16':(torch.cuda.is_bf16_supported() if torch.cuda.is_available() else None),'nccl':(torch.cuda.nccl.version() if torch.cuda.is_available() and torch.cuda.device_count()>0 else None)})
PY

# Integridad artefactos existentes (solo lectura; verificados local, RC=0)
sha256sum configs/training_axyron_30b_target_v1.json data/domain/production_vocab/axyron_byte_bpe_32768.json data/domain/approved/axyron_domain_corpus.jsonl
python -m atomic_native.tokenizer_cli verify --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json
python -m atomic_native.dataset_cli verify --manifest data/domain/approved/manifest/manifest.json

# Preflight de manifest (CLI real): atomic_native.preflight_cli usa flujo legacy (load_manifest/verify_manifest) y NO soporta el manifest compacto v2 actual -> falla con "unsupported_corpus_manifest" en data/domain/approved/manifest/manifest.json (verificado local). Usar dataset_cli verify para corpus compacto; para preflight de lanzamiento usar train_cli (abajo).

# train_cli 30B (CLI real verificada): --preflight/--dry-run FALLAN EN CERRADO (RC=1) por estrategia compuesta no validada ("fsdp_zero3_multi_gpu_multi_node" requiere --strategy explícita + validación hardware; no pasar --strategy sin evidencia). Esto es el comportamiento correcto/guard.
python -m atomic_native.train_cli --profile 30B --manifest data/domain/approved/manifest/manifest.json --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json --out-dir /mnt/vol/out-30b-preflight --device cpu --preflight || true
python -m atomic_native.train_cli --profile 30B --manifest data/domain/approved/manifest/manifest.json --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json --out-dir /mnt/vol/out-30b-dryrun --device cpu --dry-run || true

# Referencia de CLI/plan verificada (perfil no compuesto 1B, CPU, RC=0, genera JSON preflight+plan; en GPU.ai con CUDA/volumen/marcador/autorizaciones cambiará estado): 
python -m atomic_native.train_cli --profile 1B --manifest data/domain/approved/manifest/manifest.json --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json --out-dir /tmp/atomic-1b-prep-dryrun --device cpu --dry-run

# Persistencia/almacenamiento (solo en /mnt/vol, host GPU.ai)
df -h /mnt/vol; mount | grep /mnt/vol
python - <<'PY'
from pathlib import Path
p=Path('/mnt/vol/.axyron_write_test'); p.write_text('ok'); assert p.read_text()=='ok'; p.unlink(); print('persistent_volume_write_ok=/mnt/vol')
PY
```
Registrar salida completa. `preflight_cli --config ...` no existe en la CLI actual; no usar. No ejecutar entrenamiento real.

## 3. Verificación de datos, manifiestos y tokenizer (sin reconstruir)

- Config: `configs/training_axyron_30b_target_v1.json` (sha256 registrar).
- Tokenizer existente (no reconstruir): `data/domain/production_vocab/axyron_byte_bpe_32768.json` (`format=atomic-byte-bpe-v1`, vocab 32768) + registro `data/domain/reviews/phase11/PRODUCTION_VOCAB_ARTIFACT_32768.json`. Verificar hashes/sidecars según artefactos presentes.
- Corpus/manifiesto: `data/domain/approved/axyron_domain_corpus.jsonl`, `data/domain/approved/manifest` (`atomic-compact-corpus-manifest-v2`, streaming). Verificar integridad/hashes y conteos declarados; no modificar.
- Comprobar splits/aislamiento según política declarada en manifest/config.

## 4. Inicialización y configuración (aleatoria, desde cero)

- `init=random`, `seed=42` (config 30B). Arquitectura densa decoder-only (RoPE/RMSNorm/SwiGLU/GQA, tied embeddings), bf16, grad_checkpointing=true, contexto de entrenamiento objetivo 128K.
- Sin pesos base/preentrenados/adaptadores externos. Verificar lineage esperado en checkpoints.

## 5. Configuración distribuida (solo estrategias soportadas/validadas)

- Estrategia de planificación en config/preset: `fsdp_zero3_multi_gpu_multi_node` (objetivo 30B). **No equivale a runtime validado.**
- **Alineación runtime/config (corregida):** `launch.build_train_command`/`train_cli` fallan en cerrado para perfiles con planificación compuesta/multi-nodo (`multi_node`/`tensor_parallel`/`pipeline_parallel`) si no se pasa estrategia explícita tras validación hardware; no se infiere ejecución válida de cadenas `zero3/tensor/pipeline/multi_node`. Solo planes bloqueados/dry (`DRY_PLAN_ONLY`, p.ej. 250B) pueden generarse sin afirmar runtime validado. `fsdp` simple no se acepta como equivalente validado de ZeRO-3 sharded para esos perfiles compuestos. `preflight` añade `distributed_runtime_validation=NOT_VERIFIABLE` cuando aplica.
- **Evidencia real:** TP/PP/DCP con paths CPU/Gloo probados en tests de esta sesión; FSDP existe pero save/load legacy/full-state concentran/gather estado en rank0 (no escalable/seguro para 30B). ZeRO requiere DeepSpeed (`--strategy zero`) y no está validado aquí; PP requiere DCP y tiene límites de composición. TP/PP/FSDP/ZeRO y combinaciones DP/TP/PP/FSDP/ZeRO/DCP **no demostradas end-to-end** en CUDA/NCCL/multi-nodo. **No lanzar 30B sin evidencia hardware de sharding real, checkpoints escalables y recuperación.**
- Guards runtime (`distributed_train.py`/`torch_train.py`): mantener fail-closed ante combinaciones no soportadas/no verificadas (p.ej. FSDP+TP, PP compuesto con TP/DP según guards, ZeRO+TP/PP, PP sin DCP, etc.). Documentar `world_size`, ranks, backend `nccl`, master addr/port, y evidencia medida antes de cualquier corrida.

## 6. Checkpoints, almacenamiento y recuperación

- Backend distribuido: DCP/sharded es la dirección para TP/PP y escala, pero la integración DCP experimental no es camino de producción escalable 30B validado end-to-end en este repo/entorno; FSDP legacy/full-state gather concentra modelo/optimizador en rank0 y **no es apto para 30B**. No asumir que un checkpoint FSDP sea sharded escalable.
- **Contenido de checkpoint de reanudación (según `torch_train`):** `model_state`, `optimizer_state`, scheduler/LR, grad scaler si aplica, `step`/métricas, config/hash/tokenizer-corpus refs/manifest hashes, `dataset_state`/cursores de stream cuando aplica, RNG/snapshots por rank (bundle), metadatos de lineage/topología y artefactos auxiliares según backend. **Gradientes no se persisten** en checkpoints convencionales entre pasos (se recomputan); mid-step no evidenciado.
- **Tamaño estimado teórico (BF16 params/grads, AdamW fp32 master+exp_avg+exp_avg_sq = 12 B/param, 29,998,454,784 params):** pesos 55.88 GiB, gradientes 55.88 GiB, optimizador 335.26 GiB, estático W+G+O 447.01 GiB; reanudación convencional (W+O, sin gradientes) ~391.14 GiB + metadata/RNG/scheduler/cursores; pesos-only ~55.88 GiB. Activaciones/buffers/comm dependen de sharding real (no medidos; estimación previa ~35–71 GiB adicionales fuera de estático, total runtime teórico ~482–517 GiB sin medición). Planificar almacenamiento persistente con holgura para N snapshots, rotación y espacio temporal (varios TB).
- Frecuencia: `checkpoint_interval=1000` (config). Verificar integridad/hash tras escritura y consistencia de punteros/generaciones/manifiestos según backend.
- Recuperación: solo con topología/config compatibles verificadas y guards superados; validar resume/consistencia de hashes/estado. Probar recovery drill en hardware GPU real antes de corrida larga.


## 7. Monitoreo, logging y métricas

- Registrar: loss, grad norm, LR, throughput (tokens/s, samples/s), step time, VRAM pico, uso CPU/RAM/disco, errores NCCL/OOM, eventos de checkpoint.
- Logs estructurados por rank y agregado; conservar `run_metadata`, stdout/stderr, métricas de sistema.
- Alertas/criterios: divergencia (NaN/Inf), caídas de throughput, OOM, stalls, fallos de comunicación/checkpoint.

## 8. Criterios de interrupción y apagado seguro

- **Interrumpir inmediatamente si:** pérdida no finita persistente, OOM recurrente, corrupción/checksum de checkpoint, desincronización de ranks, violación de autorización/presupuesto, o fallo de almacenamiento.
- **Procedimiento:** detener emisión de nuevos pasos, drenar collectives si es seguro, guardar checkpoint consistente solo si el estado es válido, sincronizar y verificar manifiesto/hash, cerrar procesos, desmontar con flush de disco, registrar causa y último step válido.
- Nunca dejar entrenamiento desatendido sin política de auto-stop y retención segura.

## 9. Protección de secretos y artefactos

- No imprimir tokens/credenciales en logs/comandos; usar variables de entorno/secret stores con permisos mínimos.
- Restringir acceso a `runs/`, checkpoints y datos; repo HF destino **privado** (`AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`) y sin publicación sin autorización.
- Verificar que no se commiteen secretos (`.env`/keys) y que backups sigan controles de acceso.

## 10. Bloqueos abiertos (impiden ejecución)

1. **Estrategia distribuida 30B no validada:** `fsdp_zero3_multi_gpu_multi_node` es planificación; FSDP/ZeRO/TP/PP y combinaciones no demostradas end-to-end en CUDA/NCCL/multi-nodo; rutas de checkpoint FSDP no escalables (full gather/rank0) y DCP sharded no productivo/validado a escala.
2. **Hardware/entorno:** sin GPUs CUDA/NCCL verificadas/provisionadas, sin DeepSpeed runtime validado; 128K contexto, throughput, VRAM pico, estabilidad y save/load/resume reales no medidos.
3. **Gobernanza/presupuesto:** autorización de provisión y entrenamiento registrada con tope igual al saldo disponible de la cuenta GPU.ai; evaluación formal, despliegue y publicación permanecen sin autorización. El saldo disponible puede resultar insuficiente incluso para una validación representativa de 30B. No provisionar hasta consultar el saldo real y comprobar que el proveedor permite limitar gasto y detener automáticamente antes de excederlo. No añadir fondos, habilitar sobregiro, método de pago externo ni renovación automática.
4. **Evidencia de suite (local, CPU, 2026-11-16, commit `0a7a970cf2d92c011598d0851e563eeea67c51bc`, `/tmp/venv-torch`, `PYTHONPATH=training/native`):** 744 tests recolectados; cobertura completa ejecutada por tramos con logs persistentes en `artifacts/gpuai-prep-logs/` (`pytest-chunk-*.log`, `pytest-model-native-chunked-summary-20261116.txt`) — **741 passed, 3 skipped, 927 subtests, 0 failed, EXIT=0 por tramo**. Ejecuciones monolíticas se estancaron tras ~62% en este entorno aunque el proceso seguía vivo (`pytest-model-native-full-*.log`, run2/run3); no hay regresión funcional observada, pero el entorno no produjo un resumen final único. **No equivale a validación GPU/CUDA/NCCL/distribuida real.**



**Fin — runbook preparatorio. La autorización de entrenamiento y uso del saldo disponible existe, pero no ejecutar hasta que todos los preflight técnicos, el saldo verificable y el control de gasto/auto-stop estén demostrados.**


## Anexo — actualización del objetivo de contexto (2026-11-18)

- El objetivo del modelo se fija en **128.000 tokens**. `context_length`, `max_context_length` y `training_context_tokens` de la configuración se alinean a 128.000; `rope_scaling_factor` se ajusta a 15.625 respecto a la base 8.192.
- No reducir el contexto a 8K/32K/64K para abaratar la ejecución. El contexto de 128K es requisito de diseño.
- Esta actualización es de configuración/diseño, no evidencia de que 128K ya funcione en GPU. Antes de entrenar hay que validar kernels de atención compatibles, memoria pico por rank, throughput y checkpoint/reanudación a 128K.
- El plan queda actualizado a **10.000 pasos** y acumulación 64. Si cada microbatch contiene una secuencia completa de 128.000 tokens, el volumen teórico sería 81.920.000.000 tokens (81,92B); el volumen real depende de longitudes efectivas y disponibilidad del corpus. Los pasos no son todavía una medición de throughput ni una garantía de coste.
