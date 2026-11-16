# Ampliación y preparación del corpus (AXYRON ATOMIC AEE 30B) — 2026-11-15

## Alcance
- Repo: `AxyronAtomic/axyronatomic-platform` (trabajo en rama actual).
- Objetivo: estado real de pipeline, fuentes autorizadas, corpus aprobado actual, gaps y acciones de seguimiento (sin entrenamiento/evaluación, sin GPU, sin publicar pesos/datasets).
- Tokenizer ByteBPE 32768: **no modificado**.

## Tokenizer (intacto)
- `data/domain/production_vocab/axyron_byte_bpe_32768.json`  
  SHA-256: `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40`
- `data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json`  
  SHA-256: `47b43f04d7c86e58e59a1c2af2a376c7d8bcd53bf90d7516496bcc2e85d1f5fa`

## Fuentes autorizadas (mantenidas)
### A) CISA KEV (CC0-1.0)
- Snapshot aprobado (repo): `data/domain/snapshots/cisa-kev-2026.11.10-candidate.jsonl`  
  SHA-256: `02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3`
- Staging: `data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl` (1779), raw `cisa_kev_source.json` registrado en manifests de staging.

### B) OpenAI GSM8K (MIT), solo TRAIN aprobado
- Snapshot aprobado (repo): `data/domain/snapshots/openai-gsm8k-main-train-740312add88f.jsonl`  
  SHA-256: `67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c`
- Staging: `gsm8k_train_candidate.jsonl` (7473).

### C) GSM8K TEST — aislamiento
- `data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl` (1319) y `data/domain/approved/axyron_domain_eval.jsonl` (1319, `source_id=openai-gsm8k`) **no forman parte** de `data/domain/approved/manifest/train|validation|test.jsonl`.  
- Splits aprobados actuales solo contienen registros `cisa-kev` y `openai-gsm8k` (TRAIN aprobado); el test de GSM8K se mantiene separado para evaluación futura.

## Corpus aprobado actual (baseline actualizado — 2026-11-15, build expandido con MITRE)
- Manifest compact: `data/domain/approved/manifest/manifest.json` (formato `atomic-compact-corpus-manifest-v2`, seed 42, ratios 0.8/0.1/0.1).  
  Verificación (`verify_compact_manifest`): **ok: True**, `manifest_sha256` interno `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb` (backup previo en `data/domain/backup_approved_20261115-175411/`).
- Splits (según manifest verificado):
  - `train.jsonl`: 19276 registros, 62,958,393 B, sha256 `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc`
  - `validation.jsonl`: 1829 registros, 9,276,820 B, sha256 `006df1356346c5832bbbb5eec9c9ecd6451bf62bcc2fc609365c63d51abef386`
  - `test.jsonl`: 1146 registros, 3,148,726 B, sha256 `af4c816eb5e578058199a9f6225c6ba5f860e66337370d62662fecb5b7fe7e14`
- Totales manifest: input/cleaned **22251** (train+val+test). Eval aislada: `data/domain/approved/axyron_domain_eval.jsonl` **1319** (GSM8K TEST, separado).
- Fuentes incluidas en este baseline (aprobadas): CISA KEV, GSM8K (train), Python docs (`python-docs-examples`), Rust Book (`rust-book-official`), Go docs (`go-official-docs-examples`), MITRE ATT&CK STIX v20.1 (`mitre-attack-stix-data`, con confirmación escrita del owner de aceptación de Terms of Use registrada en repo).
- Nota de cobertura: build marcado **PARTIAL** por `evaluation_coverage_below_minimum` en `software_engineering`/`cybersecurity_defensive` (<50) en ese run; no se añadió eval sintética (pedido del usuario). Tokenizer sigue `vocab_size: 32768`, `train_split_only: true`.

### Inconsistencia detectada (acción 3) — resuelta
- Se alineó `tokenizer.vocab_size` a **32768** en el manifest aprobado actual. Tokenizer físico sin cambios.

## Fuentes nuevas / descubrimiento (repo)
- `data/domain/sources.registry.json`, `reviews/*`, `corpus_real/*`, `staging/*` documentan candidatos pendientes y excluidos (ej.: `python-docs-examples`, `cyberset-code-filtered`, `pysecpatch-72k` gated/bloqueos, `code-security-vulnerability-dataset` sin derechos claros, `github-codeql-query-source`, `go-official-docs-examples`, `rust-book-official`, además de excluidos NC-SA/copyleft/otros conflictos).  
- Ninguna fuente nueva fue incorporada automáticamente al corpus aprobado; permanecen en PENDING/EXCLUDED según registros.

## Componentes relevantes (inspección)
- `training/native/atomic_native/corpus_pipeline.py`: plan/build con gates de autorización, resumable (SQLite), dedup exact/near, splits, aislamiento GSM8K test, logs de rechazo, manifests compactos.
- `training/native/atomic_native/source_adapters.py`: adapters `prepared_jsonl`, `cisa_kev_raw`, validación de snapshot/hash, rechazo de override de metadatos de fuente.
- `training/native/atomic_native/storage.py`: `ArtifactStorage`, escrituras atómicas, rutas seguras.
- `training/native/atomic_native/data_contract.py`: contrato tokenizer/manifest (vocab 32768 canónico).
- `training/native/atomic_native/corpus_cli.py`: review/build desde fuentes aprobadas + staging; cobertura por dominio; gating; dedup; genera manifest compact + eval separado.
- `training/native/atomic_native/source_registry.py`, `source_authorization.py`, `acquisition_pipeline.py`: gates fail-closed y verificación de hashes locales.

## Pruebas (locales, ejecutadas en esta sesión)
- `PYTHONPATH=training/native pytest -q tests/model-native/test_phase26_corpus_pipeline_readiness.py` → **5 passed**.
- `PYTHONPATH=training/native pytest -q tests/model-native/test_source_registry_gate.py tests/model-native/test_source_adapters_security.py tests/model-native/test_acquisition_pipeline.py` → **19 passed**.
- `PYTHONPATH=training/native pytest -q tests/model-native/test_corpus_report.py tests/model-native/test_source_registry_security.py tests/model-native/test_incremental_real_corpus.py` → **17 passed**.
- Nota: suite amplia `tests/model-native` puede fallar por colección si faltan dependencias opcionales (p. ej. PyTorch) en el entorno; los módulos de corpus/registry/adapters/corpus report listados arriba pasaron.

## Problemas pendientes / riesgos
- Corpus aprobado actual es pequeño y de baja diversidad (solo CISA KEV defensivo + GSM8K razonamiento matemático aprobado).
- Metadato de vocab en manifest aprobado desalineado con tokenizer 32768 (corregido en acción 3; ver sección siguiente).
- Ampliación real requiere nuevas fuentes con autorización/licencia verificadas, snapshots/hashes y aprobación formal antes de ingestión.

## Acción 2 — Plan concreto de fuentes nuevas (checklist de autorización)
Objetivo: aumentar cobertura por dominio de forma legal y trazable, **sin** incorporar nada automáticamente.

### Dominios objetivo (mínimos a cubrir mejor)
1. `cybersecurity_defensive` (además de KEV)
2. `software_engineering`
3. `advanced_reasoning` (o `reasoning` según esquema existente; mantener coherencia con `corpus_pipeline`/registry)

### Checklist obligatorio por candidata (antes de cualquier staging/incorporación)
- [ ] Nombre, propietario, URL original, versión/commit/revisión fija.
- [ ] Licencia exacta + URL de evidencia (SPDX cuando aplique); condiciones (NC/SA/copyleft/atribución) revisadas.
- [ ] Evidencia de autorización del propietario (referencia `authorization_reference` con formato válido y revisión legal/técnica registrada).
- [ ] Snapshot descargado localmente con fecha/hora (UTC), ruta en repo o política de almacenamiento documentada y **SHA-256** verificado.
- [ ] Procedencia por registro (origen, transformaciones mínimas) y `source_id` estable.
- [ ] Idioma(s), categorías, restricciones de uso, riesgos de PI (si aplica).
- [ ] Pruebas: no secretos/PII en muestras revisadas; sin ejecutables/malware; sin mezclar GSM8K TEST.
- [ ] Estado inicial: `PENDING_REVIEW` en registry; nunca pasar a aprobado sin `source_authorization_status.json` y gates en PASS.

### Candidatas “sin limitaciones” o con limitaciones asequibles (recomendadas)
Criterio: licencias permisivas claras (CC0/MIT/Apache-2.0/BSD/0BSD/Unlicense según corresponda), **sin** NC/SA/gated, descarga pública, versión fija fácil (tag/commit/snapshot con fecha), y obligaciones típicamente cumplibles (atribución/avisos cuando aplique; CC0 sin atribución obligatoria). Mantener siempre `PENDING_REVIEW` hasta aprobación formal.

| Prioridad | Dominio sugerido | Candidata | Licencia (evidencia) | Limitaciones “asequibles” para ti | Qué debes hacer (mínimo) |
|-----------|------------------|-----------|----------------------|-----------------------------------|---------------------------|
| P1 | software_engineering | **Python docs (ejemplos/recetas)** (`python-docs-examples`) | PSF-2.0 y 0BSD en alcance documentado (ver `sources.registry.json`) | Revisar **por archivo** alcance y avisos de terceros; pin de commit CPython. No usar archivos fuera del alcance dual. | Fijar commit CPython, inventariar archivos incluidos, conservar avisos/notices, snapshot + SHA-256, crear entrada PENDING con evidencia y luego solicitar aprobación. |
| P1 | software_engineering | **The Rust Programming Language (book) — fuentes oficiales** (`rust-book-official`) | MIT OR Apache-2.0 (repo oficial) | Conservar `LICENSE-*` y `COPYRIGHT`; excluir logos/imágenes/terceros no cubiertos. | Pin commit, inventario de archivos/texto, snapshots hasheados, notas de atribución en procedencia. |
| P1 | software_engineering | **Go official docs/examples** (`go-official-docs-examples`) | CC-BY-4.0 (prosa) + BSD-style (código) según `go.dev/copyright` | Atribuir CC-BY donde aplique (prosa); conservar avisos BSD en código; excluir terceros. | Pin snapshot/commit, separar prosa vs código en procedencia, conservar avisos, hashes. |
| P2 | cybersecurity_defensive | **CISA KEV** (ya aprobado) | CC0-1.0 | Solo metadatos oficiales; no usar sellos/endorsement; no mezclar payloads de terceros. | Ya cubierto (mantener). |
| P2 | cybersecurity_defensive | **MITRE ATT&CK STIX (oficial)** (nueva candidata a evaluar) | Términos de uso MITRE para ATT&CK (revisar texto actual); a menudo permiten uso con atribución/condiciones — **verificar antes** | Suele requerir **atribución** y cumplir términos (no implicar respaldo). No asumir CC0/MIT sin leer. | Obtener URL/versión STIX fija, guardar snapshot + SHA-256, documentar términos y atribución obligatoria en registry; si términos son aceptables para tu uso, proponer como PENDING con evidencia. |
| P3 | advanced_reasoning / reasoning | **GSM8K** (ya aprobado solo TRAIN) | MIT | Mantener aviso MIT y cita; **nunca** usar TEST en train/tokenizer. | Ya cubierto. |
| P3 | advanced_reasoning | Otros datasets de razonamiento solo si: licencia MIT/Apache-2.0/CC-BY clara, sin NC/SA, sin test de evaluación que debas proteger mezclado, y fuente estable | Variable | Evitar benchmarks cuya política prohíba uso en entrenamiento de ciertos modelos (revisar card). | Mismo checklist: pin, evidencia, snapshot+SHA-256, PENDING. |

**Excluir de entrada (evitar fricción):** cualquier cosa con **NC**, **SA** obligatorio para redistribución del corpus resultante incompatible con tu política, **gated** sin capacidad de aceptar términos tú mismo, o licencias “mixed” sin filtrado por fila/archivo verificable (ej. casos ya marcados en registry como excluidos/bloqueados).

### Candidatas a evaluar (prioridad sugerida, sujeto a revisión legal)
(Ver tabla anterior: priorizar P1 oficiales con licencias claras y obligaciones de atribución/avisos fáciles de cumplir.)

### Salida esperada tras evaluación
- Para cada candidata: entrada en registry como `CANDIDATE_NOT_APPROVED` o `EXCLUDED` con razón, o promoción a `APPROVED` solo con evidencias completas y `source_authorization_status` actualizado.
- Informe de cobertura por dominio (reales, post-ingestión autorizada): registros, tokens estimados, licencias, splits train/val/test.

## Acción 3 — Alineación de metadatos del manifest aprobado (ejecutada)
Se actualizó `data/domain/approved/manifest/manifest.json` para que `tokenizer` refleje el tokenizer canónico:
- `train_split_only: true`
- `vocab_size: 32768`

**Nota:** No se cambiaron splits, hashes de split, textos, ni el tokenizer físico. Se regeneró `manifest_sha256` del manifest compacto según su esquema (hash del cuerpo sin `manifest_sha256`).

### Verificación posterior (ejemplo)
- `manifest.json`: `tokenizer.vocab_size == 32768`, `manifest_sha256` recalculado y verificado por `atomic_native.compact_manifest.verify_compact_manifest` (OK en ejecución local).

## Próximos pasos sugeridos
1. Si se desea, añadir una prueba de regresión que falle si el manifest aprobado apunta a `vocab_size != 32768` cuando se use el tokenizer de producción.
2. Ejecutar un barrido de cobertura por dominio sobre `manifest/train.jsonl`, `validation.jsonl`, `test.jsonl` y exportar JSON de métricas (registros/tokens aproximados por fuente/dominio).
3. Iniciar ciclo de autorización para 1–2 candidatas P1 (con PR/registro y snapshots hasheados) antes de cualquier `corpus_pipeline` de build real.

