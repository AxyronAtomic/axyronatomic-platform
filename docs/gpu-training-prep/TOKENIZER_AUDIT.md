# Tokenizer Audit

Módulo auditado: `training/native/atomic_native/tokenizer.py` (`ByteBPETokenizer`).
Fecha: misma que la evidencia CPU de `master-infra-cpu`. Estado: **auditoría de código y CPU**, sin tokenizer de producción.

## 1. Hallazgos

| Aspecto | Resultado | Evidencia |
|---|---|---|
| Tipo | Byte-level BPE determinista, propio | `ByteBPETokenizer.train` |
| Dependencia externa | Ninguna; no carga tokenizers de terceros | Sin imports de `transformers`/`sentencepiece` |
| Origen de entrenamiento | Solo textos autorizados del split train en el flujo oficial | `train_from_manifest` |
| Rango de vocabulario | 256 a 1.000.000; mínimo byte-level | Validación en `train` |
| Determinismo | Empates resueltos por `(-frecuencia, par)` | `min(counts.items(), key=...)` |
| Hash de artefacto | `save` escribe `tokenizer_hash`; `load` lo verifica | `tokenizer_hash_mismatch` |
| Roundtrip | `decode(encode(text))` recupera UTF-8 (reemplazo si es inválido) | Tests de tokenizer |
| Tokens especiales | No hay BOS/EOS/PAD formales; el pipeline acepta separador de documento | `pack_documents(separator_token_id=...)` |
| Dropout/normalización | Sin BPE dropout; normalización en la capa de corpus | `normalize_text` |

## 2. Compatibilidad con presets

Los presets de producción declaran `vocab_size=65.536`. El entrenador solo alcanza ese tamaño si el corpus tiene suficientes pares con frecuencia ≥ 2. Un corpus pequeño se detiene antes y el pre-flight falla por desajuste de vocabulario. Por eso `train_cli --tokenizer` exige un tokenizer ya entrenado que coincida exactamente con el vocabulario del preset.

## 3. Riesgos

- **Vocabulario no garantizado:** no se fuerza el tamaño objetivo; se debe verificar `len(tokenizer) == config.vocab_size`.
- **Calidad no medida:** no hay evaluación de compresión, fertilidad ni cobertura multilingüe/código.
- **Sin tokens especiales:** el modelo no tiene EOS/PAD formales; la generación y el packing dependen de convenciones externas.
- **Decodificación tolerante:** bytes inválidos se sustituyen, lo que puede ocultar corrupción; el hash del tokenizer protege la integridad del artefacto, no la del texto.
- **Licencias:** el tokenizer hereda las restricciones del corpus; no se puede publicar sin revisar derechos.

## 4. Requisitos antes de producción

1. Corpus autorizado y auditado.
2. Entrenar tokenizer solo con train; reservar validation/test.
3. Verificar `len(tokenizer) == 65.536` o ajustar el preset de forma explícita.
4. Medir fertilidad y cobertura en dominios objetivo (software, ciberseguridad defensiva, razonamiento).
5. Versionar tokenizer + hash junto al manifiesto de datos.
6. Repetir la auditoría si cambia el corpus o el algoritmo.

## 5. Conclusión

El tokenizer es determinista, verificable por hash y adecuado para el flujo nativo. **No existe tokenizer de producción**; afirmar lo contrario sería incorrecto. Los tests actuales cubren entrenamiento, roundtrip, hash y rechazo de desajustes, no calidad lingüística.

## Memoria de entrenamiento BPE (actualización 2026-11-11)

- El algoritmo incremental mantiene tokens en `array('i')`/`bytearray`, pero conserva un índice de posiciones por par; **sin límite la memoria es O(tokens del corpus)**.
- `ByteBPETokenizer.train(..., max_tokens=N)` limita explícitamente el corpus y acota la memoria al límite elegido, no al tamaño total del archivo.
- Mediciones CPU con `tracemalloc`: con `max_tokens=20.000`, corpus de 20k/80k/320k tokens dieron el mismo pico (~12,25 MB); sin límite, 5k/10k/20k tokens dieron ~3,04/6,11/12,25 MB (crecimiento lineal).
- El objetivo de 65.536 merges sigue sin validar con corpus real. Aceptar el parámetro no equivale a haberlo alcanzado ni a demostrar calidad o fertilidad.
