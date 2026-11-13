# GPU Training Runbook — OnlineGPU

Este runbook prepara la primera ejecución del modelo nativo **AXYRON ATOMIC — Autonomous Evolution Engine** en OnlineGPU. No ejecuta compras, crea instancias ni inicia entrenamiento automáticamente.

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

**No iniciar entrenamiento antes del 2026-12-01 ni mientras la aprobación formal del corpus sea 0%.** Se conserva la ventana de autorización vigente. Un preflight PASS no concede derechos sobre los datos ni autoriza gasto/ejecución.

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

## 2. OnlineGPU: instancia y almacenamiento

Documentación oficial:
- https://onlinegpu.io/docs/quickstart
- https://onlinegpu.io/docs/api
- https://onlinegpu.io/gpus/rtx-a4000

La RTX A4000 de 16 GB es solo una candidata provisional para el perfil `first_training_moe`; el ajuste de memoria no está confirmado hasta medir la instancia exacta. Tarifas y disponibilidad se confirman en la consola antes de cualquier compra. Los precios y la disponibilidad deben confirmarse en la consola antes de lanzar. La plataforma publica un saldo prepago mínimo de $30; los volúmenes persistentes tienen coste adicional. No comprar saldo ni crear instancia hasta tener presupuesto máximo aprobado.

La API REST solo funciona cuando OnlineGPU habilita el acceso para la cuenta; una API key por sí sola no garantiza habilitación. Para el primer entrenamiento usar el flujo de consola + SSH, sin automatización API.

Al provisionar, elegir:
- 1 GPU inicialmente, salvo que el preflight justifique otra configuración.
- Región disponible más cercana al almacenamiento de origen.
- Plantilla PyTorch compatible o imagen propia validada.
- Volumen persistente montado en `/mnt/vol`.
- **On-demand para la primera ejecución controlada**, de acuerdo con la decisión de capacidad vigente. Spot queda para fases posteriores, después de validar checkpoint/reanudación ante su aviso de reclaim de 2 minutos.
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

Preparar corpus, manifiesto y tokenizer en el VPS sin GPU; transferir exclusivamente esos artefactos autorizados y la configuración a OnlineGPU. Guardar tokenizer, datos y checkpoints en el volumen persistente. Verificar SHA-256 después de transferir; no enviar claves ni tokens junto con los artefactos.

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

La primera etapa será el perfil `first_training_moe`, no el perfil denso `small_model` ni un salto directo a 7B. El perfil vigente es un MoE nativo pequeño de 108,040,704 parámetros totales, vocabulario 8192 y contexto 512; se usa para el primer ciclo real con corpus aprobado. No se debe presentar como el modelo final ni como evidencia de calidad/convergencia. Hasta el 2026-12-01 solo se prepara el entorno y los artefactos; no se inicia entrenamiento. El CLI valida el marcador OnlineGPU, CUDA y soporte BF16 real, y que el directorio de salida/checkpoints esté dentro del volumen persistente. En OnlineGPU el tokenizer preparado en CPU es obligatorio: el preflight bloquea si falta o si su vocabulario no coincide exactamente con 8192; no se construye en la GPU. También comprueba el registro de autorizaciones contra cada fila de los tres splits. El esquema aprobado exige `status=APPROVED`, `training_use_allowed=true`, `commercial_use_allowed=true`, `rights_review_status=CLEARED`, referencia de autorización coincidente, evidencia HTTPS de licencia y fuente, hash/fecha de snapshot, atribución, restricciones de redistribución, revisor y evidencia de aprobación; GPL-2.0/GPL-3.0 requieren además revisión copyleft despejada y CC BY-NC/SA exigen revisión comercial o de redistribución explícita. La ejecución real exige además `--authorization-reference`, `--confirm-training-window` (>= 2026-12-01), `--budget-approved-usd`, `--gpu-hourly-cost` y `--max-wall-clock-seconds`; el CLI escribe `run_metadata.json` y bloquea ejecuciones concurrentes con `.training-run.lock`.

```bash
export AXYRON_GPU_PROVIDER=onlinegpu
export AXYRON_PERSISTENT_VOLUME=/mnt/vol
PYTHONPATH=training/native python3 -m atomic_native.train_cli \
  --profile first_training_moe \
  --provider onlinegpu \
  --source-registry data/domain/sources.registry.json \
  --manifest /mnt/vol/axyron-first-training/corpus/manifest.json \
  --tokenizer /mnt/vol/axyron-first-training/tokenizer/tokenizer.json \
  --out-dir /mnt/vol/axyron-first-training/runs/first-real-run \
  --device cuda --preflight
```

Interpretación:
- `PASS`: precondiciones técnicas verificadas; no implica aprobación legal ni autorización de ejecución.
- `BLOCKED`: falta un requisito obligatorio (incluida la aprobación formal de las fuentes o la configuración OnlineGPU); corregir antes de continuar.
- `FAIL`: condición inválida, como CUDA, memoria o tokenizer incompatible; no ejecutar.
- El perfil de 250B permanece bloqueado. No saltar escalas sin evidencia.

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

- Transferir checkpoints y evidencia fuera de OnlineGPU.
- Verificar SHA-256 de cada artefacto transferido.
- Registrar minutos facturados, tarifa efectiva y coste de almacenamiento.
- Detener la instancia al terminar. La instancia detenida no consume cómputo, pero el volumen persistente sigue facturándose mientras exista.
- No eliminar volúmenes ni publicar pesos sin autorización expresa.

## 8. Escalado

Escalar únicamente tras revisar calidad, memoria, throughput, checkpoint/reanudación y coste de la ejecución anterior. La RTX A4000 de 16 GB es un candidato para el perfil pequeño; no se presume que soporte entrenamiento completo de modelos de 7B o superiores. Seleccionar más VRAM o varias GPU solo con cálculo de memoria y prueba verificable.
