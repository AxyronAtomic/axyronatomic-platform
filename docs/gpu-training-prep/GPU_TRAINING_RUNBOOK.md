# GPU Training Runbook — GPU.ai

Este runbook prepara la primera ejecución del modelo nativo **AxyronAtomic-v1.0-APEX-AEE** en GPU.ai. No ejecuta compras, crea instancias ni inicia entrenamiento automáticamente.

## 0. Bloqueos obligatorios antes de gastar o entrenar

- [ ] Código actualizado desde la rama oficial `master`; conservar `main` sincronizada.
- [ ] Corpus con licencias, procedencia, hashes y autorización de uso comercial revisados.
- [ ] Registros de fuentes aprobados y manifiesto final sin fuentes pendientes/prohibidas.
- [ ] Tokenizer entrenado con el corpus autorizado y vocabulario compatible con la configuración.
- [ ] Separación train/validation/test verificada y sin contaminación.
- [ ] Perfil y tamaño inicial confirmados por preflight sobre el hardware real.
- [ ] Presupuesto máximo de cómputo y almacenamiento aprobado expresamente.
- [ ] Volumen persistente disponible y destino de checkpoints probado.
- [ ] Secretos guardados fuera del repositorio.

**La fecha mínima configurada por el propietario es 2026-11-14. La fecha por sí sola no autoriza entrenamiento: siguen siendo obligatorias las autorizaciones independientes de fuentes, ejecución y presupuesto.** Se conserva la ventana de autorización vigente. Un preflight PASS no concede derechos sobre los datos ni autoriza gasto/ejecución.

## 1. Preparación en el entorno de desarrollo

Preparar en el VPS solo los artefactos no dependientes de GPU: corpus filtrado y aprobado, manifiesto compacto, tokenizer, configuración, hashes, evaluación y documentación. El VPS es temporal; mantener rutas y formatos portables.

Auditar fuentes sin aprobar nada:

```bash
PYTHONPATH=training/native python3 -m atomic_native.corpus_cli review \
  --registry data/domain/sources.registry.json \
  --staging-dir data/domain/staging \
  --out data/domain/reviews/source_review_latest.json
```

Construir corpus (falla cerrado si no hay fuentes `APPROVED`):

```bash
PYTHONPATH=training/native python3 -m atomic_native.corpus_cli build \
  --registry data/domain/sources.registry.json \
  --staging-dir data/domain/staging \
  --out-dir data/domain/approved
```

Verificar el manifiesto y construir el tokenizer solo desde train:

```bash
PYTHONPATH=training/native python3 -m atomic_native.dataset_cli verify \
  --manifest data/domain/approved/manifest/manifest.json
PYTHONPATH=training/native python3 -m atomic_native.tokenizer_cli build \
  --manifest data/domain/approved/manifest/manifest.json \
  --source-registry data/domain/sources.registry.json \
  --vocab-size 8192 \
  --out data/domain/approved/tokenizer/tokenizer.json
PYTHONPATH=training/native python3 -m atomic_native.tokenizer_cli verify \
  --tokenizer data/domain/approved/tokenizer/tokenizer.json
```

El builder rechaza validation/test, exige sidecar de procedencia y falla si el vocabulario entrenado no alcanza exactamente 8192. No convertir candidatos sin aprobar en datos de entrenamiento.

## 2. GPU.ai: instancia y almacenamiento

Documentación oficial:
- https://gpuai.io/docs/quickstart
- https://gpuai.io/docs/api
- https://gpuai.io/gpus/rtx-a4000

No se ha seleccionado una GPU concreta. Catálogo, VRAM, disponibilidad, tarifas, mínimos de depósito, almacenamiento persistente y facturación de GPU.ai están pendientes de verificación. No comprar saldo ni crear instancia hasta tener presupuesto máximo aprobado.

No asumir que GPU.ai ofrece API, SSH o consola con las capacidades requeridas. El método operativo se definirá únicamente después de verificar la documentación oficial y el acceso de la cuenta.

Al provisionar, elegir:
- 1 GPU inicialmente, salvo que el preflight justifique otra configuración.
- Región disponible más cercana al almacenamiento de origen.
- Plantilla PyTorch compatible o imagen propia validada.
- Volumen persistente montado en `/mnt/vol`.
- La modalidad de ejecución (on-demand, spot u otra) queda pendiente de verificar en GPU.ai; no asumir condiciones de interrupción o facturación.
- NVMe local únicamente como scratch: se borra al terminar la instancia.

Conectar por SSH y verificar antes de transferir datos:

```bash
nvidia-smi
python - <<'PY'
import torch
print("torch", torch.__version__)
print("cuda", torch.cuda.is_available())
if torch.cuda.is_available():
    print("gpu", torch.cuda.get_device_name(0))
    print("vram_gib", torch.cuda.get_device_properties(0).total_memory / 1024**3)
PY
df -h /mnt/vol
```

No seguir si CUDA, VRAM, PyTorch o volumen no coinciden con el perfil aprobado.

## 3. Transferencia e integridad

Preparar corpus, manifiesto y tokenizer en el VPS sin GPU; transferir exclusivamente esos artefactos autorizados y la configuración a GPU.ai. Guardar tokenizer, datos y checkpoints en el volumen persistente. Verificar SHA-256 después de transferir; no enviar claves ni tokens junto con los artefactos.

Estructura sugerida en el volumen:

```text
/mnt/vol/axyron-first-training/
  corpus/
  tokenizer/
  config/
  runs/
  checkpoints/
  evidence/
```

## 4. Preflight en la GPU real

La primera etapa será el perfil `first_training_moe`, no el perfil denso `small_model` ni un salto directo a 7B. El perfil vigente es un MoE nativo pequeño de 108,040,704 parámetros totales, vocabulario 8192 y contexto 512; se usa para el primer ciclo real con corpus aprobado. No se debe presentar como el modelo final ni como evidencia de calidad/convergencia. La fecha mínima configurada por el propietario es 2026-11-14; no sustituye las autorizaciones independientes ni la verificación del entorno. El CLI valida el marcador GPU.ai, CUDA y soporte BF16 real, y que el directorio de salida/checkpoints esté dentro del volumen persistente. El preflight no demuestra por sí solo que el proveedor haya sido verificado ni autoriza gasto. En GPU.ai el tokenizer preparado en CPU es obligatorio: el preflight bloquea si falta o si su vocabulario no coincide exactamente con 8192; no se construye en la GPU. También comprueba el registro de autorizaciones contra cada fila de los tres splits. El esquema aprobado exige `status=APPROVED`, `training_use_allowed=true`, `commercial_use_allowed=true`, `rights_review_status=CLEARED`, referencia de autorización coincidente, evidencia HTTPS de licencia y fuente, hash/fecha de snapshot, atribución, restricciones de redistribución, revisor y evidencia de aprobación; GPL-2.0/GPL-3.0 requieren además revisión copyleft despejada y CC BY-NC/SA exigen revisión comercial o de redistribución explícita. La ejecución real exige además `--authorization-reference`, `--confirm-training-window` (>= 2026-11-14), `--budget-approved-usd`, `--gpu-hourly-cost` y `--max-wall-clock-seconds`; el CLI escribe `run_metadata.json` y bloquea ejecuciones concurrentes con `.training-run.lock`. En el contenedor oficial, la invocación de entrenamiento debe pasar por `atomic_native.training_worker` con grant Ed25519.

```bash
export AXYRON_GPU_PROVIDER=gpuai
export AXYRON_PERSISTENT_VOLUME=/mnt/vol
PYTHONPATH=training/native python3 -m atomic_native.train_cli \
  --profile first_training_moe \
  --provider gpuai \
  --source-registry data/domain/sources.registry.json \
  --manifest /mnt/vol/axyron-first-training/corpus/manifest.json \
  --tokenizer /mnt/vol/axyron-first-training/tokenizer/tokenizer.json \
  --out-dir /mnt/vol/axyron-first-training/runs/first-real-run \
  --device cuda --preflight
```

Interpretación:
- `PASS`: precondiciones técnicas verificadas; no implica aprobación legal ni autorización de ejecución.
- `BLOCKED`: falta un requisito obligatorio (incluida la aprobación formal de las fuentes o la configuración GPU.ai); corregir antes de continuar.
- `FAIL`: condición inválida, como CUDA, memoria o tokenizer incompatible; no ejecutar.
- El perfil de 250B permanece bloqueado. No saltar escalas sin evidencia.

### 4.1 Boundary del worker firmado

El contenedor oficial intercepta la invocación `python3 -m atomic_native.train_cli` y la pasa por `atomic_native.training_worker`. Requiere estas variables, suministradas por el operador del host:

- `ATOMIC_TRAINING_GRANT`: envelope firmado por el propietario.
- `ATOMIC_TRAINING_PUBLIC_KEY`: clave pública Ed25519 provisionada fuera del repositorio.
- `ATOMIC_TRAINING_MANIFEST`, `ATOMIC_TRAINING_PROFILE`, `ATOMIC_TRAINING_PROVIDER`.
- `ATOMIC_TRAINING_AUTHORIZATION_REFERENCE`, `ATOMIC_TRAINING_BUDGET_USD`, `ATOMIC_TRAINING_GPU_HOURLY_COST`, `ATOMIC_TRAINING_MAX_WALL_SECONDS`.

El grant `axyron-training-worker-grant-v1` liga timestamps con zona horaria, referencia de autorización, proveedor GPU.ai, SHA-256 del manifiesto y tokenizer, hash de configuración/plan de entrenamiento efectivos, IDs exactos de fuentes y límites de presupuesto/coste/tiempo. La firma se calcula sobre JSON canónico. La clave privada no se guarda en GitHub ni en la imagen.

El manifiesto, su directorio de corpus, el grant y la clave pública deben estar montados root-owned y read-only. Los checkpoints/salidas se montan por separado con permisos de escritura limitados al usuario `atomic`. El código de `/opt/atomic` es root-owned y read-only en la imagen. **No ejecutar entrenamiento en un contenedor que no cumpla esas condiciones.**

El perfil Compose de referencia está en `training/native/docker/compose.training-worker.yml`; exige mounts read-only para corpus/tokenizer/grant/clave/registro/estado de autorización, rootfs read-only, UID 10001, sin capabilities, sin red y un mount separado de salida. El wrapper de entrada es una protección del camino soportado, no una frontera suficiente contra un operador privilegiado o una ejecución fuera del contenedor controlado. La identidad/servicio del host, los mounts y la revalidación antes de optimizer/checkpoint todavía requieren integración y validación. No crear grants ni claves como parte de la preparación ordinaria.

## 5. Primera ejecución real

Solo después de aprobación del corpus, preflight completo, presupuesto autorizado y confirmación explícita de inicio:

1. Ejecutar el perfil real `first_training_moe` con límites de tiempo y pasos aprobados.
2. Guardar checkpoints periódicos en `/mnt/vol`.
3. Registrar pérdida train/validation, grad norm, LR, tokens/s, VRAM pico, duración y coste real.
4. Ejecutar evaluación separada; no usar el conjunto test para ajustar hiperparámetros.
5. Verificar que los pesos cambiaron, que los tensores/logits son finitos y que el checkpoint puede reanudarse.
6. No aceptar un smoke, demo o modelo reducido como sustituto de esta ejecución.

## 6. Interrupción, checkpoint y reanudación

- Antes de usar Spot, comprobar que el proceso detecta el aviso de reclaim de 2 minutos y escribe un checkpoint recuperable.
- Mantener checkpoints en `/mnt/vol`, nunca solo en NVMe efímero.
- Reanudar desde el último checkpoint íntegro y verificar hashes antes de cargarlo.
- No sobrescribir checkpoints históricos; usar directorios versionados.
- Si el mecanismo de aviso/reanudación no está validado, detener la preparación Spot y no iniciar el entrenamiento.

## 7. Cierre y control de coste

- Transferir checkpoints y evidencia fuera de GPU.ai.
- Verificar SHA-256 de cada artefacto transferido.
- Registrar minutos facturados, tarifa efectiva y coste de almacenamiento.
- Detener la instancia al terminar. La instancia detenida no consume cómputo, pero el volumen persistente sigue facturándose mientras exista.
- No eliminar volúmenes ni publicar pesos sin autorización expresa.

## 8. Escalado

Escalar únicamente tras revisar calidad, memoria, throughput, checkpoint/reanudación y coste de la ejecución anterior. La GPU concreta y su VRAM deben seleccionarse tras verificar el catálogo GPU.ai y medir la memoria requerida; no se presume capacidad para modelos de 7B o superiores. Seleccionar más VRAM o varias GPU solo con cálculo de memoria y prueba verificable.
