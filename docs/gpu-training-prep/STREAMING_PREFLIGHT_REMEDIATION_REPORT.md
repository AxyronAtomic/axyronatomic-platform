# Streaming, tokenizer y preflight — informe de remediación

**Fecha:** 2026-11-11  
**Rama:** `fix/gpu-preflight-streaming-remediation` (desde `master` `3907b32`; sin merge)  
**Alcance:** cerrar bloqueadores de software para un primer experimento pequeño reproducible en una GPU. **No se alquiló GPU, no se entrenó un modelo representativo, no se publicaron pesos y no se construyó la imagen Docker.**

## 1. Veredicto

- **Streaming de entrenamiento:** IMPLEMENTADO y PROBADO_EN_CPU. El trainer ya no crea un tensor con todo el corpus; consume ventanas desde `train.jsonl`/`validation.jsonl` verificados por SHA-256.
- **Tokenizador:** IMPLEMENTADO y PROBADO_EN_CPU. Aprendizaje BPE incremental, contrato explícito de tokens especiales opcional y métricas de cobertura/fertilidad. El tokenizer de producción de 65.536 **no** se entrenó: falta corpus autorizado.
- **Preflight:** IMPLEMENTADO y PROBADO_EN_CPU. Los bloqueadores son obligatorios; se eliminó el bypass `--allow-preflight-blockers`.
- **Checkpoints de streaming:** IMPLEMENTADO y PROBADO_EN_CPU. El checkpoint guarda `dataset_state` (huella de fuente, split, ventanas consumidas, tokenizer/manifest hash, rank/mundo); el resume rechaza estado ausente o inconsistente.
- **GPU real, VRAM, BF16/FP16, NCCL, 125K y 250B:** siguen **NOT_VERIFIABLE** en este host sin CUDA.

## 2. Antes → después

| Área | Antes | Después | Evidencia |
|---|---|---|---|
| Corpus en trainer | `train_texts`/`validation_texts` + `encode_texts` a un tensor completo | Ventanas deterministas desde JSONL; una ventana materializada por vez | `StreamingTokenWindows`, `StreamBatchIterator`; test que prohíbe `encode_texts` |
| Splits | Riesgo de cargar todo el manifiesto en memoria | Preferencia por `splits.meta.json` + SHA-256 por archivo; fallback inline auditado | `resolve_stream_source`; test de aislamiento train/validation |
| Resume | Solo step/optimizer/RNG | Además `dataset_state` con ventanas consumidas y huella de fuente | Tests de resume exacto, estado ausente, huella corrupta, archivo alterado |
| Tokenizer | Recalcular pares en cada merge, O(vocab × corpus) | Conteos/posiciones incrementales y heap; `encode` con heap y ranks | 40 corpus aleatorios comparados contra el algoritmo previo; roundtrip UTF-8 |
| Tokens especiales | No existía contrato | BOS/EOS/PAD opcionales, persistidos y hasheados; sin especiales se conserva el hash histórico | `test_production_bpe.py` |
| Preflight | `--allow-preflight-blockers` podía continuar tras FAIL/BLOCKED | FAIL/BLOCKED siempre detienen; `cuda` exige `real_gpu_execution` verificable | `test_preflight_gates.py` |
| Gitleaks | 3 falsos positivos históricos | 3 fingerprints exactos añadidos; escaneo completo sin hallazgos | 780 commits, 0 findings |
| Docker | Pin 2.15.0 y base CUDA 12.9.1 sin validar build | Validación estática de base, Python y pin; build/GPU siguen no verificados | `test_gpu_dependency_validation.py` |

## 3. Contrato de streaming

- Fuente: `splits.meta.json` del directorio del manifiesto, con `manifest_sha256` y `sha256` por split.
- Orden: archivo, sin shuffle, para que el resume sea exacto.
- Sharding: índice de documento `% world_size == rank`; los workers se combinan con el rank distribuido.
- Separación: solo se resuelven `train` y `validation`; `test` nunca se pasa al trainer.
- Filtro: `quality_reason`; dedup near-dup desactivada por defecto para mantener memoria acotada y determinismo.
- Checkpoint: `dataset_state.format = atomic-stream-dataset-state-v1`.
- Horizonte de scheduler: `scheduler_total_steps` permite reanudar con el mismo horizonte que el run interrumpido.

## 4. Contrato de tokenizer

- Formato persistido: `atomic-byte-bpe-v1` (compatible con artefactos previos).
- Sin `special_tokens`, el hash y los ids no cambian.
- Con especiales, se reservan IDs después del vocabulario byte+BPE; `encode` nunca los emite salvo `encode_with_special`.
- `decode(..., skip_special_tokens=True)` los omite; por defecto se muestran como `<|bos|>`, `<|eos|>`, `<|pad|>`.
- `stats(texts)` reporta documentos, tokens, bytes UTF-8, tokens/byte y roundtrip exacto.
- Entrenar con objetivo 65.536 es posible; **alcanzarlo y validarlo requiere el corpus autorizado**, no un fixture pequeño.

## 5. Preflight y seguridad

- No existe flag de bypass de bloqueadores.
- `FAIL` y `BLOCKED` detienen antes de importar/crear el trainer de datos.
- En un host sin CUDA, `real_gpu_execution=NOT_VERIFIABLE` no bloquea un smoke CPU, pero sí bloquea `--device cuda`.
- `250B` sigue bloqueado incluso si el reporte de preflight fuese `PASS`.

## 6. Pruebas ejecutadas

```bash
mods=$(ls tests/model-native/test_*.py | sed 's#/#.#g; s#\.py$##' | tr '\n' ' ')
PYTHONPATH=training/native /tmp/ax-venv/bin/python3 -m unittest $mods
```

Resultado: **290 tests, OK** (Python 3.12.3, `torch 2.15.0+cpu`, `cuda_available=false`).

Nuevas suites:

- `test_streaming_training.py`: memoria acotada, determinismo, resume exacto, aislamiento, estado ausente/huella corrupta/archivo alterado.
- `test_production_bpe.py`: determinismo incremental, roundtrip multilingüe/código, especiales, persistencia, objetivo 65.536.
- `test_preflight_gates.py`: sin bypass, FAIL/BLOCKED, CUDA no verificable, lock 250B, streaming on/off.
- `test_gpu_dependency_validation.py`: base CUDA/Python/pin y límites GPU explícitos.

Gitleaks:

```bash
gitleaks detect --source . --redact --no-banner \
  --report-format json --report-path /tmp/gitleaks-after.json --exit-code 0
```

Resultado: **780 commits escaneados, 0 hallazgos**, tras añadir solo los 3 fingerprints históricos del SHA-256 del tokenizer.

## 7. Límites que permanecen abiertos

1. Sin GPU: kernels, VRAM pico, BF16/FP16 reales, NCCL/multi-GPU, recuperación distribuida y 125K no están verificados.
2. Sin corpus autorizado: no se entrenó ni validó el tokenizer de 65.536 ni un modelo representativo.
3. `torch==2.15.0` resuelve desde PyPI, pero el índice `cu128` consultado no ofrece 2.15.0 (su máximo observado fue 2.11.0+cu128). El build Docker y la rueda CUDA efectiva no están verificados; no se declara la imagen construida.
4. FSDP resume sigue `NotImplementedError`; TP no está integrado; PP no implementado.
5. La anomalía temporal histórica sigue sin resolver y no se reescribió.
6. El único checkpoint existente es el smoke CPU; no es un modelo entrenado ni representa 250B/125K.

## 8. Criterio para el primer experimento en GPU

Antes de gastar: corpus autorizado + tokenizer compatible, preflight `PASS`, smoke de 20 pasos en una GPU con loss finita, checkpoint íntegro, resume de una interrupción y evidencia con hardware/versiones/hashes. Cualquier resultado de calidad o escala exige ejecuciones posteriores.
