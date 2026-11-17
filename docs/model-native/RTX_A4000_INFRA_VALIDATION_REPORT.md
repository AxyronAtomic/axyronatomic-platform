# Informe de preparación y validación de infraestructura — RTX A4000 (AXYRON ATOMIC 30B)

**Fecha:** 2026-11-16  
**Repositorio:** `AxyronAtomic/axyronatomic-platform` — rama `master`, HEAD `0a7a970cf2d92c011598d0851e563eeea67c51bc` (inspeccionado).  
**Alcance:** preparación local y planificación/validación de infraestructura con RTX A4000 16 GB (GPU.ai) como etapa económica previa al entrenamiento real de **AxyronAtomic-v1.0-APEX-AEE 30B desde cero**. **La RTX A4000 no sustituye hardware final ni modifica el objetivo 30B.**  
**Restricciones respetadas:** sin gasto, sin provisión/contratación, sin entrenamiento/evaluación/publicación, sin cambios en arquitectura/corpus/tokenizer/snapshots/manifiestos/autorizaciones, sin modelos externos/Qwen/LoRA/fine-tuning, sin repos/ramas/commits nuevos, GPU.ai único proveedor.

## 1. Estado real del repositorio
- Worktree sucio con cambios preexistentes **preservados** (M: `docs/infrastructure/domain-critical-subset.manifest.json`, docs GPUAI/notebook, tests model-native, `training/native/Dockerfile`, `requirements-gpu.txt`, módulos `atomic_native/{distributed,distributed_train,evidence,launch,torch_model,torch_train,train_cli}.py`; ?? `artifacts/`, `docs/model-native/AXYRON_30B_FIRST_TRAINING_RUNBOOK.md`, tests runtime). No se realizaron commits.
- Objetivo 30B intacto: `configs/training_axyron_30b_target_v1.json` — `realized_parameters_from_implemented_architecture=29998454784`, denso decoder-only (RoPE/RMSNorm/SwiGLU/GQA, tied embeddings, ctx 8192, max 125000), `init=random`, `training_execution_blocked=true`, `execution_authorization.authorized=false`, HF destino privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- Artefactos de datos existentes/verificados localmente (sin modificar): tokenizer `data/domain/production_vocab/axyron_byte_bpe_32768.json` (sha256 `1bc2b94e…`, verify PASS), corpus/manifest `data/domain/approved/manifest/manifest.json` (sha256 corpus `9c9246b5…`, verify PASS, compacto v2), config sha256 `93b28f8e…`.

## 2. Auditoría de ofertas RTX A4000 (GPU.ai, evidencia API 2026-11-16)
Fuente: `GET https://api.gpu.ai/v1/pricing?gpu_type=rtx_a4000`, `GET /v1/gpu-types?limit=200`. **Precios/disponibilidad dinámicos; reconfirmar antes de cualquier operación con coste.**

| offering_id | 1x/2x+ | $/h config | Disp. | Región | Tier | Tipo/boot | CPU/RAM | Disco | Extra disco | CUDA/driver |
|---|---:|---:|---:|---|---|---|---:|---:|---:|---|
| `eff1909f2c07` | 1 | $0.11 | 1 | asia-pacific | community | container/instant | 4/31 GB | 100 GB conf. | $0.000315/GB-h | 12.4 / ≥550.54.14 |
| `97a39f6b851d` | 1 | $0.12 | 4 | eu-east | community | container/instant | 16/47 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `ec7b0c2f3763` | 1 | $0.12 | 1 | us-west | community | container/instant | 4/18 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| **`e772a0b475da`** | **1** | **$0.13** | **3** | **eu-west** | **secure** | **VM/no instant** | **4/21 GB** | **100 GB fijo** | **$0** | **ídem** |
| `e1803bf5530b` | 1 | $0.14 | 1 | eu-west | community | container/instant | 14/31 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `60c21403aa1f` | 2 | $0.20 | 3 | asia-pacific | community | container/instant | 8/42 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `b1dfb8e0d847` | 2 | $0.24 | 1 | eu-east | community | container/instant | 21/63 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `06d0f411ee6d` | 2 | $0.24 | 1 | us-west | community | container/instant | 9/36 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `5c520544d730` | 2 | $0.27 | 1 | eu-west | secure | VM/no instant | 8/43 GB | 100 GB fijo | $0 | ídem |
| `c0b7ac6b7328` | 4 | $0.48 | 1 | eu-east | community | container/instant | 42/126 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `5f8d3b622f9d` | 4 | $0.48 | 1 | us-west | community | container/instant | 18/72 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `0605f34fa017` | 5 | $0.60 | 1 | eu-east | community | container/instant | 64/141 GB | 100 GB conf. | $0.000315/GB-h | ídem |
| `f81a44bd3aa9` | 1 | $1.14 | 1 | ca-central | community | container/instant | 384/126 GB | 100 GB conf. | $0.000315/GB-h | ídem |

Facturación (docs): por segundo desde SSH-ready, sin redondeo/mínimos de cómputo, red normal sin cargos sorpresa; disco extra según oferta. **Recomendación:** `e772a0b475da` (1×, secure, $0.13/h, fijo, disp. 3) para validación single-GPU; `5c520544d730` (2× secure, $0.27/h) si se autoriza NCCL multi-GPU. Detalle: `docs/model-native/RTX_A4000_GPUAI_OFFER_AUDIT.md`.

## 3. Compatibilidad GPU.ai / stack (preparación local revisada)
- **Runtime/proveedor:** `train_cli`/`launch` exigen `--provider gpuai`, marcador `AXYRON_GPU_PROVIDER=gpuai`, CUDA visible y salida en volumen persistente para preflight GPU.ai; guards fail-closed para estrategias 30B compuestas no validadas (RC=1 en 30B preflight/dry-run sin estrategia/evidencia).
- **PyTorch/CUDA:** preparación local alineada a `torch==2.11.0+cu128` (wheel CUDA 12.8, índice verificado 2026-11-16) en `requirements-gpu.txt`/`Dockerfile` (base `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`); ofertas RTX A4000 observadas declaran **CUDA 12.4 / driver_min 550.54.14** — **compatibilidad real a validar en instancia** (posible ajuste de entorno de ejecución, sin cambiar artefactos aprobados).
- **BF16:** soporte CUDA/GPU dependiente de dispositivo/driver; en CPU local `bfloat16` tensor/op básicos OK (`torch 2.15.0+cpu`), pero **no prueba BF16 en RTX A4000**.
- **DCP/FSDP/distribuido:** código integra DDP/FSDP wrapping, TP/PP y rutas DCP experimentales/parciales (tests CPU/Gloo en suite histórica); FSDP legacy full-gather no escalable, multi-GPU CUDA/NCCL y DCP/FSDP 30B **no verificados**. RTX A4000: solo smoke infra proporcional.

## 4. Pruebas ejecutadas localmente (CPU, sin GPU, sin coste) y resultados

| Prueba | Comando/resumen | Resultado |
|---|---|---|
| Diagnóstico hardware | `python -m atomic_native.hardware_cli` | PASS (CPU, cuda_available false) |
| Diagnóstico distribuido | `python -m atomic_native.distributed_cli` | PASS (single_process, backends gloo) |
| Integridad tokenizer | `python -m atomic_native.tokenizer_cli verify --tokenizer data/domain/production_vocab/axyron_byte_bpe_32768.json` | **PASS** (32768, sidecar ok) |
| Integridad manifest/corpus | `python -m atomic_native.dataset_cli verify --manifest data/domain/approved/manifest/manifest.json` | **PASS** (compacto v2, counts 19276/1829/1146) |
| BF16 en CPU (smoke) | tensores/ops bfloat16 en CPU | PASS (tensor/op finitos) — **no equivalente a GPU BF16** |
| Arquitectura AXYRON proporcional + init aleatorio (no 30B, sin pesos externos) | `AtomicModelConfig` pequeño (vocab 1024, ctx 128, 2 capas, d_model 128, init random, seed 42) + forward/backward | **PASS** (`params=924544, init=random, loss_finite=true, grad_ok=true`) |
| Checkpoint pequeño save/load + hash | `torch.save/load` lineal + sha256 + round-trip state_dict | **PASS** (`ckpt_roundtrip=true`, hash registrado en ejecución) |
| Guard 30B preflight/dry-run | `train_cli --profile 30B ... --preflight/--dry-run` | **RC=1 esperado (fail-closed)** por estrategia compuesta no validada |

Suite `tests/model-native` (evidencia previa, preservada en `artifacts/gpuai-prep-logs/`): 741 passed, 3 skipped, 927 subtests, 0 failed (chunked).

## 5. Resultados de memoria y BF16
- **Local (CPU):** BF16 tensor/op soportados funcionalmente en CPU para smoke; sin medición VRAM GPU (no disponible).
- **RTX A4000 (esperado/por validar con autorización):** 16 GB VRAM total; BF16 soportado por arquitectura Ampere en general, pero **debe medirse** (`is_bf16_supported`, kernels, estabilidad). Memoria útil dependerá de drivers/imagen/contexto; pruebas acotadas a modelos pequeños/checkpoints pequeños.
- **30B:** ~447 GiB estático teóricos + activaciones/buffers → **inviable en 16 GB** (y en single-GPU); no se intentará cargar 30B completo.

## 6. Resultados de checkpoints
- **Local:** checkpoint pequeño PyTorch round-trip verificado (hash + carga de state_dict correcta). DCP distribuido a escala y rutas FSDP sharded reales **no validadas** en GPU.
- **Plan RTX A4000 (pendiente autorización/gasto):** smoke save/load/resume y DCP pequeño (modelo toy) con verificación de integridad/hashes y, si oferta ≥2×, prueba NCCL mínima asociada.

## 7. Compatibilidad demostrada con RTX A4000
- **Demostrada (preparación documental/técnica):** oferta 1× secure identificada (`e772a0b475da`, $0.13/h, 16 GB, VM, CUDA 12.4 declarado) y plan de pruebas proporcional compatible con 16 GB; comandos y criterios definidos.
- **No demostrada (requiere ejecución real en GPU autorizada):** detección efectiva de RTX A4000 en host, driver/CUDA runtime real, BF16 CUDA real, kernels CUDA, NCCL (1× N/A), estabilidad/VRAM medida, checkpoints en ese entorno.

## 8. Limitaciones identificadas (RTX A4000 y estado actual)
- 16 GB insuficientes para 30B; no valida FSDP/ZeRO-3/TP/PP/DCP/NCCL a escala 30B ni 125K contexto.
- Ofertas observadas: mayoría community; secure 1× con 100 GB fijo (suficiente para smoke, no para checkpoints 30B). Topología/interconexión multi-GPU no expuesta por API.
- Divergencia potencial stack imagen oferta (CUDA 12.4) vs pin local (cu128/12.8): requiere verificación en runtime, sin cambios en artefactos aprobados.
- 30B strategy compuesta sigue fail-closed sin evidencia hardware/distribuida.

## 9. Requisitos pendientes para 30B (hardware real)
- Flota multi-GPU con VRAM agregada y por-rank suficiente para ~447 GiB estáticos + activaciones (estimación teórica; medir).
- Interconexión rápida (NVLink/NVSwitch preferente; IB en multi-nodo) verificada y NCCL estable.
- Estrategia distribuida válida end-to-end (FSDP sharded/DCP escalable u otra demostrada) — `fsdp_zero3_multi_gpu_multi_node` hoy planificación no validada.
- Almacenamiento persistente de alto rendimiento (multi-TB, retención garantizada) para checkpoints DCP/snapshots/rotación.
- Validación en hardware: CUDA/BF16/NCCL, fwd/bwd/opt step, save/load/resume, interrupción/recuperación, throughput/VRAM/estabilidad, 125K contexto.
- Compatibilidad final de versiones torch/CUDA/NCCL/driver confirmada en clúster objetivo.

## 10. Coste estimado y consumo real
- **Estimado (RTX A4000, `e772a0b475da`):** $0.13/h × 1.25 h máx (0.75 h + 0.5 h contingencia) = **$0.17 máx**; disco extra $0; total **≤ $0.20** planificado, **<< $25 USD**. NCCL 2× secure (`5c520544d730`) $0.27/h × 1.25 h = **$0.34 máx**.
- **Consumo real:** **$0.00** (no hubo autorización de gasto, no se creó/ejecutó instancia).

## 11. Bloqueos pendientes
- Autorización explícita y ejecución real en GPU para validar CUDA/BF16/NCCL/kernels/checkpoints en host.
- Confirmación en tiempo real de `offering_id`/precio/disponibilidad y (si aplica) topología/interconexión/persistencia.
- Evidencia distribuida 30B y hardware adecuado no disponible/validado.
- Autorizaciones de entrenamiento/evaluación/publicación/gasto siguen bloqueadas.

## 12. Próximos pasos para el entrenamiento real
1. Obtener autorización explícita por operación para sesión RTX A4000 (mostrar comando, tarifa, duración, coste máx ≤$25) y ejecutar plan `RTX_A4000_INFRA_VALIDATION_PLAN.md`; recolectar logs/hashes.
2. Con evidencia, cerrar brechas de stack (CUDA 12.4 vs pin) y validar NCCL/DCP toy si se usa oferta ≥2×.
3. Identificar/verificar oferta multi-GPU capaz de 30B (VRAM, interconexión, disco persistente, precio total config, compatibilidad) con evidencia de `/v1/pricing`/`offering_id`.
4. Validar estrategia distribuida real (FSDP sharded/DCP) en hardware representativo antes de cualquier lanzamiento 30B.
5. Solo con autorizaciones independientes y evidencia: proceder a pre-entrenamiento controlado (no autorizado actualmente).

## 13. Porcentaje de preparación respaldado por pruebas
- **Preparación local verificable (CPU):** diagnósticos, integridad tokenizer/manifest/corpus, smoke arquitectura proporcional+init random, BF16 CPU op, checkpoint pequeño round-trip, guards 30B fail-closed, suite model-native chunked previa (741/744 pass, 3 skip, 0 fail) — **evidencia sólida local**.
- **Validación real en GPU:** **0%** (sin ejecución).
- **Preparación distribuida 30B demostrada:** **0%** (parcial en código/tests CPU, no en hardware objetivo).
- **Estimación global de preparación (conservadora, respaldada): ~84% local / 0% GPU real / 0% entrenamiento.**

## 14. Separación de estados (obligatoria)
- **Preparación local completada:** **Sí (parcial-avanzada, respaldada por pruebas CPU y documentación).**
- **Validación real en GPU completada:** **No.**
- **Preparación distribuida completada:** **No (no demostrada end-to-end en hardware).**
- **Entrenamiento real autorizado:** **No** (`training_execution_blocked=true`, `execution_authorization.authorized=false`).
- **Entrenamiento real ejecutado:** **No.**
