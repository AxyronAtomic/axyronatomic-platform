# Runbook operativo — despliegue y ejecución en GPU de pago (futuro)

**Estado:** documento de preparación. No ejecutado en infraestructura de pago. No crea recursos ni incurre en gastos.

## 1. Objetivo
Permitir que, al contratar una GPU, el equipo pueda: provisionar entorno, verificar hardware/software, configurar experimento, ejecutar entrenamiento, interrumpir/reanudar, validar checkpoints y apagar recursos de forma segura y reproducible.

## 2. Principios operativos
- No hardcodear rutas/IP/puertos del VPS temporal; usar variables de entorno y rutas configurables.
- Almacenar checkpoints/manifiestos/reportes en almacenamiento persistente externo al nodo efímero (object storage/NFS gestionado) con verificación SHA-256.
- Ejecutar solo corpus con manifiesto verificado y autorización documentada.
- Registrar: commit git, hashes de manifest/tokenizer/config, comando, hardware, métricas, costes y duración.
- Definir presupuesto máximo, tiempo máximo y apagado automático/manual obligatorio.

## 3. Requisitos de hardware (según escala, estimaciones teóricas)
| Escala | Uso | Hardware orientativo | Notas |
|---|---|---|---|
| Smoke/dev | validar pipeline | 1 GPU ≥8-16 GB (T4/L4/A10) o CPU | Solo configs pequeñas; no demuestra capacidad. |
| Pequeño experimental | pérdidas/flujo | 1 GPU 24-48 GB (L4/A40/A6000/L40S) | Ajustar batch/context/grad checkpointing. |
| Medio (100M-1B+, según config) | experimentos serios | 1-8 GPUs 48-80 GB, NVLink recomendado | Requiere validación de memoria real y probablemente DDP/FSDP. |
| Grande (10B+) | investigación de escalado | multi-GPU 80 GB, sharding ZeRO/FSDP/offload | **No validado**; estimaciones FP32 AdamW muy altas. |
| 250B / 125K | objetivo futuro | clúster multi-nodo alto rendimiento | **No viable sin rediseño y mediciones**; no planificar como ejecución directa. |

## 4. Requisitos de software
- Linux x86_64, drivers NVIDIA compatibles con GPU seleccionada, CUDA toolkit/runtime compatible con rueda PyTorch elegida.
- Python 3.10+ (recomendado 3.11/3.12), `pip`/`uv`, git.
- PyTorch con build CUDA correcta (`torch` cuXXX), verificado con `python -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.version.cuda)"`.
- Dependencias nativas del repo: `training/native/requirements-optional.txt` (instalar torch CUDA adecuado **en lugar** de CPU wheel cuando corresponda).
- Opcional según estrategia: NCCL, `flash-attn` (solo si se integra y valida), herramientas de monitoreo (`nvidia-smi`, `dcgm`, Prometheus node exporter) según proveedor.

## 5. Preparación del entorno (checklist)
1. Clonar repo y checkout de commit/PR auditado (`git rev-parse HEAD`).
2. Crear entorno aislado (`python -m venv .venv` o `uv venv`) y activar.
3. Instalar PyTorch CUDA compatible y deps: `pip install -r training/native/requirements-optional.txt` (ajustando índice CUDA).
4. Verificar: `PYTHONPATH=training/native python -m atomic_native.hardware_cli` (debe mostrar CUDA, GPUs, memoria, bf16/fp16).
5. Verificar corpus: `python -m atomic_native.dataset_cli verify --manifest <manifest.json>`.
6. Preflight: `python -m atomic_native.preflight_cli --manifest ... --batch-size ... --precision bf16 --grad-checkpointing` (+ memoria real si disponible).
7. Confirmar directorio de salida en volumen persistente (`OUT_DIR`), espacio libre suficiente para checkpoints y logs.

## 6. Configuración de entrenamiento
- Usar manifiesto verificado (`atomic-corpus-manifest-v1`); nunca pasar split test a entrenamiento.
- Parámetros mínimos a registrar: `model_name`, config (layers/width/heads/ff/context/vocab/dropout), seed, init=random, steps, batch, grad_accum, lr, scheduler, warmup, precision, grad_checkpointing, eval/checkpoint intervals, hashes (manifest/tokenizer/config/corpus).
- Comandos base:
  - Preflight: `PYTHONPATH=training/native python -m atomic_native.preflight_cli --manifest ...`
  - Entrenamiento: `PYTHONPATH=training/native python -m atomic_native.torch_cli --manifest ... --out-dir $OUT_DIR --device cuda --precision bf16 --grad-checkpointing ...`
  - Reanudar: añadir `--resume $OUT_DIR/checkpoint-last.pt` (o checkpoint específico verificado).
  - Inferencia: `python -m atomic_native.infer_cli --checkpoint ... --tokenizer ... --prompt ...`
  - Evaluación: `python -m atomic_native.eval_cli --checkpoint ... --tokenizer ... --manifest ... --out ...`

## 7. Almacenamiento de checkpoints
- Guardar en volumen persistente y sincronizar periódicamente a object storage (S3-compatible/GCS/etc.) fuera del ciclo de vida del nodo.
- Conservar `checkpoint-last.pt`, `checkpoint-last.pt.manifest.json`, tokenizer, lineage, logs, eval reports y manifiestos de corpus usados.
- Verificar integridad tras copia (`sha256sum`/verificación de manifest) antes de borrar local.
- **No eliminar checkpoints anteriores** durante experimentos críticos; usar retención rotativa solo con política explícita.
- Probar restauración: descargar copia, ejecutar `read/verify` e inferencia/eval de humo.

## 8. Recuperación e interrupciones
- Usar `checkpoint_interval` y conservar `checkpoint-interrupt.pt` si se habilita guardado en interrupción.
- Ante fallo: verificar integridad del último checkpoint/manifest, restaurar desde almacenamiento si el disco local es efímero, reanudar con mismos manifest/tokenizer/config críticos.
- Documentar motivo de interrupción, step alcanzado y hash de checkpoint reanudado.

## 9. Supervisión y métricas
- Entrenamiento: loss train/val, grad norm, LR, step time, throughput (tokens/s), uso VRAM/RAM/CPU/GPU util.
- Sistema: temperatura, throttling, errores ECC/NCCL, espacio en disco, estado de sync de artefactos.
- Alertas recomendadas: OOM, loss NaN/Inf, ausencia de checkpoints nuevos, disco >85%, coste/presupuesto excedido, tiempo máximo.

## 10. Procedimiento de apagado seguro
1. Detener nuevas ejecuciones y esperar flush de checkpoint/logs (o forzar checkpoint seguro si el flujo lo permite).
2. Verificar último checkpoint + manifest + hash en almacenamiento persistente.
3. Sincronizar logs, reportes de evaluación y metadatos de experimento.
4. Confirmar que no hay procesos de entrenamiento activos (`nvidia-smi`, `ps`).
5. **Apagar/eliminar** instancia GPU para detener facturación.
6. Registrar hora de apagado, coste estimado/real y artefactos producidos.

## 11. Capa de configuración por proveedor (portable)
- Mantener configuración neutra del motor y superponer perfiles de proveedor por variables/archivos: tipo de instancia, imagen/base, CUDA, montaje de almacenamiento, secretos vía gestor, comandos de arranque y política de apagado.
- Las plantillas de proveedores alternativos fueron retiradas. La única ruta vigente es OnlineGPU; no hay credenciales en el repositorio.
- No acoplar código del trainer a un solo proveedor; el gpu-bridge/adapters deben tratarse como integración sujeta a validación real.

## 12. Seguridad y cumplimiento
- No imprimir secretos/tokens/`.env`; usar secret manager del proveedor o inyección efímera.
- Restringir red/SSH, mínimo privilegio, discos cifrados cuando sea posible.
- Solo datos autorizados; conservar evidencia de procedencia/licencia/autorización.
- No publicar pesos/checkpoints sin auditoría y aprobación explícita.
