# Esquema JSONL uniforme y adaptadores — Corpus ampliación (2026-11-15)

## Objetivo
Incorporar material técnico autorizado desde snapshots locales (tar.gz) a registros JSONL normalizados para el pipeline `corpus_cli`/`corpus_pipeline`, **sin** entrenar, **sin** evaluar, **sin** cambiar el tokenizer y **sin** publicar artefactos.

## Esquema JSONL uniforme (por registro)
Cada línea es un objeto JSON con al menos:
- `id` (string): identificador estable, prefijo por fuente, ej. `py-doc:<relpath>:chunk:<n>`, `rust-book:<chapter>:chunk:<n>`, `go-doc:<relpath>:chunk:<n>`, `mitre-stix:<type>:<id>:section:<name>`.
- `text` (string): contenido semántico (documentación completa o fragmento coherente), con saltos de línea preservados cuando aplique.
- `source` (string): nombre humano (p. ej. “Python Docs (CPython)”, “The Rust Programming Language”, “Go Documentation”, “MITRE ATT&CK STIX”).
- `source_id` (string): `python-docs-examples`, `rust-book-official`, `go-official-docs-examples`, `mitre-attack-stix-data`.
- `license` (string): licencia efectiva declarada para el material incluido (ver notas por fuente).
- `provenance` (string): URL/ruta dentro del repo + commit/tag + archivo + sección/chunk.
- `authorization` (string): referencia de aprobación (ej. `owner-approval:2026-11-15:<source_id>`).
- `domain` (string): `software_engineering` o `cybersecurity_defensive`.
- `group_id` (string): agrupa capítulos/archivos/objetos STIX para dedup/splits coherentes.
- `source_version` (string): commit SHA o tag (ej. `369d8bc…`, `trpl-v0.3.0@4717cec…`, `v20.1@f59b03e…`).
- `snapshot_sha256` (string): SHA-256 del tar.gz fuente en `data/domain/snapshots/`.
- Campos opcionales recomendados: `lang` (`en`), `kind` (`rst`, `md`, `code_example`, `stix_object`, `stix_relationship`, `prose`), `extra` (objeto pequeño con metadatos específicos: `stix_type`, `stix_id`, `mitre_url`, etc.).

## Convenciones de chunking (para no truncar semántica)
- Objetivo: chunks razonables (~2–8 KB texto) respetando límites de sección/capítulo/objeto STIX; **no** cortar dentro de bloques de código críticos si es evitable.
- Cada chunk conserva referencia a su origen (`provenance`) y `group_id`.

## Fuentes

### 1) python-docs-examples (software_engineering)
- Snapshot: `data/domain/snapshots/python-cpython-Doc-369d8bc-2026-11-15.tar.gz` (sha256 `05a543064eadcabf064c251e06f857833e7fc1a4715109b9160c36bbc78ab422`), commit `369d8bc4f6fe1f751de2512523a1acb95491a5eb`, árbol `Doc/`.
- Licencia declarada: `PSF-2.0 OR 0BSD` (alcance Doc; **verificación por archivo** pendiente en extracción: excluir terceros/fuera de alcance si aparecen).
- Contenido: documentación RST, tutoriales, guías, referencias API y ejemplos de código embebidos (preservar texto completo de archivos incluidos).
- Adaptador: extraer archivos de texto bajo `Doc/` (`.rst`, `.txt`, `.md` si existiera) y opcionalmente ejemplos `.py` referenciados como bloques; generar un registro por archivo o por sección lógica grande (documentar elección en el script).

### 2) rust-book-official (software_engineering)
- Snapshot: `data/domain/snapshots/rust-book-trpl-v0.3.0-2026-11-15.tar.gz` (sha256 `44a52966c61e069d4832e220fbdc30ca4b360d249636a78175e36434d18ea2f4`), tag `trpl-v0.3.0` @ `4717cec4ba387b4925cff394d71e3d95fb36476b`.
- Licencia: `MIT OR Apache-2.0` (conservar `LICENSE-*`, `COPYRIGHT`; excluir assets/terceros no cubiertos en la selección).
- Contenido: libro completo (capítulos/`src/*.md`, sumario), conceptos, explicaciones, ejercicios y ejemplos Rust (` ```rust ``` ` en markdown) preservados como texto.
- Adaptador: recorrer `src/**/*.md` (y `SUMMARY.md` si se desea contexto) generando registros por archivo/capítulo con metadatos de ruta.

### 3) go-official-docs-examples (software_engineering)
- Snapshot: `data/domain/snapshots/go-doc-df41f44-2026-11-15.tar.gz` (sha256 `fa19cd7437e5797b7b0b1e25997cdfacda7788675b4dead5b406eb193f76ce8d`), commit `df41f44f4c0065df14397a8513e8a627cb6beb48`, subárbol `doc/`.
- Licencia: `CC-BY-4.0` (prosa) **y** `BSD-style` (código oficial) según `go.dev/copyright` — **separación/validación por ruta** pendiente; en esta etapa se registra la licencia combinada declarada y se documenta la obligación de atribución CC-BY para prosa y avisos BSD para código en metadatos/procedencia.
- Contenido: documentación oficial bajo `doc/` (html/md/txt según exista), tutoriales, conceptos y ejemplos Go preservados.
- Adaptador: extraer archivos de texto dentro de `doc/`; registrar `kind` cuando sea obvio (`.go` ejemplo vs `.md`/`.html` texto) y mantener procedencia completa.

### 4) mitre-attack-stix-data (cybersecurity_defensive)
- Snapshot: `data/domain/snapshots/mitre-attack-stix-v20.1-2026-11-15.tar.gz` (sha256 `d90b67ce8f9a9e862b39c44e107e2712d292b9caa7ee4afba547ad4b7b25cf79`), tag `v20.1`, commit `f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7`.
- **Términos de uso (MITRE ATT&CK)**: el material se distribuye bajo los **Terms of Use de MITRE ATT&CK** (ver https://attack.mitre.org/resources/terms-of-use/). En términos prácticos para este corpus: **conservar atribución a MITRE ATT&CK** en procedencia/metadatos, **no implicar respaldo** por MITRE, y respetar restricciones adicionales que indique el texto vigente (revisar antes de redistribución pública). Este repositorio no otorga por sí mismo una licencia OSS genérica como MIT/Apache salvo indicación explícita en el repo; por eso la licencia registrada es `MITRE ATT&CK Terms of Use (pending/recorded review)`. Cualquier uso fuera de este entorno de preparación debe confirmar cumplimiento de los términos actuales.
- Contenido objetivo (JSONL): objetos STIX del bundle (tácticas, técnicas, sub-técnicas, procedimientos/`attack-pattern` relacionados, mitigaciones, grupos, software, matrices/plataformas según aparezcan), incluyendo `name`, `description`, `external_references` (con URLs MITRE), `kill_chain_phases`, `x_mitre_*`, identificadores (`id`, `stix-id`), y **relaciones** (`relationship` objects) con contexto (`relationship_type`, `source_ref`, `target_ref`, descripción si existe). Cada registro debe preservar el JSON relevante serializado de forma legible en `text` (o texto estructurado) y metadatos en campos opcionales.
- Adaptador: parsear archivos STIX JSON en el snapshot (bundles); emitir:
  - un registro por objeto principal con texto = resumen legible + `description` + campos clave + `external_references` + `x_mitre_*` relevantes;
  - opcionalmente registros de `relationship` con texto descriptivo (“X relates_to Y via …” + campos);
  - `group_id` = `stix-type` o por dominio/táctica cuando sea claro.

## Integración con el pipeline existente
- Los JSONL generados se validan con `atomic_native.source_adapters.adapt_prepared_jsonl` (o un nuevo adapter que lea estos JSONL ya normalizados) y se registran en `sources.registry.json` / `source_authorization_status.json` con `snapshot_sha256` del **tar.gz** original y `authorization` de owner.
- **No** modificar `data/domain/production_vocab/axyron_byte_bpe_32768.json` ni hashes del tokenizer.
- **No** incluir GSM8K TEST en ningún output de estas fuentes.

## Verificación mínima antes de build
- JSONL parseable línea a línea, sin campos obligatorios vacíos.
- `snapshot_sha256` coincide con `data/domain/snapshots/*.tar.gz`.
- Muestreo manual de licencias/atribuciones en registros (`MITRE` incluye referencia a Terms of Use en texto/procedencia).