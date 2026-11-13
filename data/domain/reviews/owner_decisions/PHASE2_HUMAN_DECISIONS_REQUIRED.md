# Decisiones humanas requeridas — Fase 2 corpus real

Generado: 2026-11-13. **Aprobadas: 0. Corpus completo: NO.**

## Decisiones globales (propietario/legal/técnico)

1. **Autorización del propietario (obligatoria):** emitir referencia explícita por cada fuente aprobada y para cualquier incorporación/corpus/tokenizer definitivo/ejecución sensible.
2. **Aprobación legal:** validar licencia, alcance exacto, snapshot/commit, terceros, uso comercial, atribución, redistribución y riesgos para cada fuente concreta.
3. **Aprobación técnica:** validar inventario, hashes, calidad, deduplicación, aislamiento train/validation/test, ausencia de fugas y compatibilidad con pipeline.
4. **Aprobación de manifiesto/corpus:** solo tras fuentes aprobadas + manifiesto verificado + tokenizer train-only definitivo.
5. **Aprobación de ejecución:** configuración autorizada, ventana/condiciones y presupuesto/hardware si aplica (sin ejecución en esta fase).

## Por fuente candidata C

### cisa-kev
- Estado: **CANDIDATE_NOT_APPROVED** (CC0_LICENSE_EVIDENCE_FOUND_SNAPSHOT_AND_OWNER_AUTHORIZATION_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Defensive vulnerability metadata only; does not replace secure-code examples or expert-authored mitigations.; Acquire only official JSON snapshot with exact timestamp/SHA-256 and preserve CVE/source references.; Requires owner authorization reference and final snapshot review before corpus use.

### python-docs-examples
- Estado: **CANDIDATE_NOT_APPROVED** (SCOPE_LIMITED_LICENSE_EVIDENCE_FOUND_HUMAN_APPROVAL_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Only documentation examples and recipes within the documented dual-license scope.; Do not assume all files in CPython share this license; inspect per-file notices and incorporated software.; Requires immutable commit pin, file inventory, notice capture and owner authorization reference before corpus use.

### openai-gsm8k
- Estado: **CANDIDATE_NOT_APPROVED** (MIT_LICENSE_EVIDENCE_FOUND_HUMAN_APPROVAL_AND_SPLIT_PLAN_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Narrow grade-school mathematics coverage; only a small reasoning baseline, not a complete advanced-reasoning corpus.; Keep benchmark evaluation records separate from training records to prevent contamination.; Requires immutable revision pin, split plan, license file capture and owner authorization reference before corpus use.

### go-official-docs-examples
- Estado: **CANDIDATE_NOT_APPROVED** (OFFICIAL_LICENSE_SCOPE_IDENTIFIED_FILE_LEVEL_INVENTORY_AND_HUMAN_APPROVAL_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Use only official first-party material with clear scope.; Exclude images, third-party examples, external links, vendored dependencies, and files with separate notices unless independently cleared.; Do not infer that the whole website or every repository asset has the same license.; Requires immutable snapshot/commit pin, file-level inventory, and owner authorization reference before corpus use.

### rust-book-official
- Estado: **CANDIDATE_NOT_APPROVED** (DUAL_LICENSE_EVIDENCE_FOUND_FILE_LEVEL_AND_THIRD_PARTY_REVIEW_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Repository declares Apache-2.0 or MIT; retain applicable license and attribution notices.; Exclude third-party logos, images, embedded excerpts, and separately licensed material unless individually cleared.; Do not generalize repository-level licensing to external links or third-party dependencies.; Requires immutable commit pin, file-level/third-party inventory, and owner authorization reference before corpus use.

### pysecpatch-72k
- Estado: **CANDIDATE_NOT_APPROVED** (LICENSE_DECLARED_APACHE_2_0_BUT_GATED_ACCESS_AND_LICENSE_FILE_REVIEW_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Gated dataset: owner must personally review and accept Hugging Face access conditions before any file access or acquisition.; Apache-2.0 is declared by the dataset card; retain the exact LICENSE file and verify it at the pinned revision before any use.; Never use Stage A/B test or holdout splits for training; keep family-disjoint evaluation partitions intact.; Review generated-content quality, CWE correctness, secure patch validity, privacy, and any embedded third-party references.

### github-codeql-query-source
- Estado: **CANDIDATE_NOT_APPROVED** (MIT_LICENSE_VERIFIED_AT_PINNED_REVISION_PARTIAL_TRUNCATED_TREE_INVENTORY_REVIEW_ONLY_HUMAN_APPROVAL_PENDING).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Repository README states code in this repository is MIT; CodeQL CLI/engine is hosted separately and licensed separately.; Limit initial scope to first-party query/library source files with verified coverage.; Exclude vendored code, third-party examples, docs and generated artifacts until individually reviewed.; The 2026-11-13 recursive Git tree response was truncated; the current inventory is partial and must not be treated as a complete file count or authorization.

### cyberset-code-filtered
- Estado: **CANDIDATE_NOT_APPROVED** (MIXED_LICENSES_CONFIG_AND_ROW_LEVEL_FILTER_REQUIRED_NONCOMMERCIAL_EXCLUDED_GPL_SEPARATE_COPYLEFT_REVIEW).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Do not ingest aggregate dataset or aggregate net_flow config blindly; filter by exact config and row-level source_license.; Exclude NF-UQ-NIDS-v2 and all non-commercial/research-only material from the proprietary/commercial corpus unless separate written permission is obtained.; Rows with no/unknown license may contain only IDs/hashes/labels; do not acquire restricted underlying code. For code rows, require exact upstream repo and per-file license clearance.; MIT, Apache-2.0, CC BY 4.0, and public-domain candidates require exact upstream rights verification and preservation of notices.

### code-security-vulnerability-dataset
- Estado: **CANDIDATE_NOT_APPROVED** (BLOCKED_PENDING_UPSTREAM_LICENSE_AND_PROVENANCE_REVIEW).
- Decisión requerida: aprobar o rechazar incorporación; si aprueba, fijar snapshot/commit inmutable, alcance de archivos, obligaciones (atribución/redistribución) y referencia de autorización.
- Condiciones clave: Dataset card reports 175,419 samples and train/validation/test splits, with source tiers including BigVul and enriched BigVul/PrimeVul.; Do not treat the dataset-level Apache-2.0 label as proof that all upstream code is relicensed or cleared.; No acquisition until per-source and per-record rights are resolved and exact files are hashed.; Audit label quality, duplicates, language distribution, vulnerable/fixed pairing, and test leakage independently.

## Fuentes excluidas (D)

- `irds-codesearchnet`: mantener excluida salvo nueva evidencia y revisiones legal/técnica + autorización owner.

- `owasp-benchmark-java-python`: mantener excluida salvo nueva evidencia y revisiones legal/técnica + autorización owner.

- `securecode-cc-by-nc-sa`: mantener excluida salvo nueva evidencia y revisiones legal/técnica + autorización owner.

- `patchwork-cve`: mantener excluida salvo nueva evidencia y revisiones legal/técnica + autorización owner.

- `morefixes-cve-fix-commits`: mantener excluida salvo nueva evidencia y revisiones legal/técnica + autorización owner.

