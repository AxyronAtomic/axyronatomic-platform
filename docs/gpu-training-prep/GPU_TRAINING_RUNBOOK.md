# GPU Training Runbook

Este runbook asume autorización de gasto, corpus aprobado, tokenizer y acceso al proveedor. Nada aquí se ejecuta automáticamente desde el repositorio.

## 0. Antes de empezar

- [ ] Rama oficial actualizada; no se entrena desde `main`/`master` sin autorización.
- [ ] Corpus con licencia, procedencia y autorización auditadas; manifiesto verificado.
- [ ] Tokenizer compatible con el vocabulario del preset.
- [ ] Presupuesto aprobado y tarifa real por GPU/hora anotada.
- [ ] Almacenamiento persistente montado y con espacio suficiente.
- [ ] Secretos en el gestor del proveedor, nunca en el repo.

## 0A. Primera etapa AXYRON V1 — Colab T4 gratuito (preflight solamente)

La primera configuración dedicada es `configs/training_axyron_first_training_v1_t4.json`. Usa el fixture sintético versionado, FP16 y T4 CUDA. Su autorización de ejecución permanece desactivada y `budget_approved=false`.

Desde la raíz del repositorio, validar sin crear archivos ni iniciar entrenamiento:

```bash
PYTHONPATH=training/native python3 -m atomic_native.first_training \\
  --config configs/training_axyron_first_training_v1_t4.json \\
  --preflight --device cuda
```

Este comando solo verifica el fixture, su autorización declarada, la configuración, PyTorch/CUDA y el destino de salida. Un resultado PASS no autoriza entrenamiento. El entrenamiento requiere una aprobación separada, una referencia de ventana autorizada en el archivo de configuración y las confirmaciones explícitas del runner. No ejecutar `--execute` durante preparación.

**Política de coste:** no alquilar ni activar RTX A4000 durante esta fase. Solo se reconsiderará después de que una corrida autorizada en T4 demuestre una limitación concreta que justifique el coste y el propietario apruebe un presupuesto máximo.

---

## 1. Verificar el manifiesto

```bash
PYTHONPATH=training/native python3 -m atomic_native.dataset_cli verify \
  --manifest /workspace/persistent/corpus.json
```

Debe pasar sin contaminación y con train/validation no vacíos.

## 2. Pre-flight

```bash
PYTHONPATH=training/native python3 -m atomic_native.train_cli \
  --profile 7B --manifest /workspace/persistent/corpus.json \
  --tokenizer /workspace/persistent/tokenizer.json \
  --out-dir /workspace/persistent/run-7b --strategy fsdp --preflight
```

- `PASS`: precondiciones comprobadas; no implica calidad.
- `BLOCKED`: falta un requisito obligatorio (datos, tokenizer, preset bloqueado).
- `FAIL`: condición inválida (precisión sin CUDA, tokenizer incompatible, memoria insuficiente).

Corregir antes de continuar. **No existe flag para omitir bloqueadores**: FAIL/BLOCKED detienen el proceso. `250B` permanece bloqueado incluso con un reporte PASS.

El entrenamiento usa streaming por defecto. El flujo recomendado es generar el corpus con `dataset_cli ingest --manifest-format compact`, que produce `manifest.json` v2 sin textos y JSONL con SHA-256/conteos. `train_from_manifest` exige tokenizer preentrenado en este flujo y no vuelve a cargar el manifiesto legacy. `--no-streaming` queda reservado para fixtures pequeños auditados. Para reanudar un run interrumpido, usar el mismo `--scheduler-total-steps` que el run original; un horizonte distinto se rechaza.

## 3. Smoke obligatorio

```bash
PYTHONPATH=training/native python3 -m atomic_native.train_cli \
  --profile smoke_test --manifest corpus.json --tokenizer tokenizer.json \
  --out-dir /workspace/persistent/smoke --device cuda --precision fp32 \
  --steps 20 --batch-size 2
```

Comprobar: pérdida finita, checkpoint, resume, tokenizer, sin OOM.

## 4. Small model (primera señal real)

```bash
torchrun --nproc_per_node=1 --standalone -m atomic_native.train_cli \
  --profile small_model --strategy none --device cuda \
  --manifest corpus.json --tokenizer tokenizer.json \
  --out-dir /workspace/persistent/small
```

Ejecutar al menos un intervalo de validación y un checkpoint. Comparar pérdida train/validation.

## 5. Escala

Subir en orden: 1B → 3B → 7B → 14B → 32B → 70B → 120B. No saltar. Para cada salto:

1. pre-flight con memoria estimada;
2. arranque con `--max-wall-clock-seconds` para limitar coste;
3. medir VRAM real, tokens/s, pérdida;
4. guardar checkpoint y verificar SHA;
5. probar reanudación;
6. registrar evidencia.

`250B` no se lanza; solo dry-run hasta cumplir los criterios.

## 6. Monitorización

- Pérdida finita y sin picos sostenidos; `health.py` aborta ante NaN/Inf o gradiente explosivo.
- Grad norm, learning rate, tokens/s, tiempo restante, coste estimado si hay tarifa.
- Memoria reservada/asignada; OOM genera `checkpoint-oom.pt` y aborta.
- Estancamiento y colapso detectados por `detect_training_collapse`.

## 7. Interrupción y reanudación

- Interrupción manual o de tiempo: `checkpoint-interrupt.pt`.
- Reanudar con `--resume <ruta>`; el trainer valida config, tokenizer, corpus, RNG, linaje y `dataset_state` (ventanas consumidas y huella de la fuente).
- FSDP resume no está verificado: el trainer lo rechaza explícitamente.
- Nunca sobrescribir un checkpoint histórico; usar nuevo directorio o nombre versionado.

## 8. Cierre

- Transferir checkpoints y evidencia fuera del proveedor.
- Verificar SHA-256 tras la transferencia.
- Detener/terminar el pod.
- Registrar coste real y compararlo con la estimación.
- Actualizar `GPU_TRAINING_BLOCKERS.md` y la evidencia; no marcar GPU como probado sin datos.

## 9. Fallos comunes

| Síntoma | Causa probable | Acción |
|---|---|---|
| `preflight_failed` | Manifiesto/tokenizer/precisión | Corregir el check indicado |
| `nccl_requires_cuda` | Backend NCCL sin GPU | Usar `gloo` en CPU o GPU real |
| `master_addr_and_port_required` | `torchrun` no inició el grupo | Usar `torchrun`, no `python` |
| `fsdp_resume_not_verified` | Resume FSDP | Reanudar solo DDP; documentar |
| OOM | Activación/atención | Reducir micro-batch, aumentar acumulación, revisar kernel |
| Pérdida no finita | LR/estabilidad | Restaurar checkpoint, reducir LR, revisar datos |
