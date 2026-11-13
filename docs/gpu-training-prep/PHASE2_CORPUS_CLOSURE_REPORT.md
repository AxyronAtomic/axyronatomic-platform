# Fase 2 — Cierre de fuentes y preparación del corpus real

**Fecha:** 2026-11-13  
**Rama:** `master` (trabajo directo)  
**Commit de partida:** `3afef9ff69d71ab91f18f0a7d77c481b407ae584`  
**Alcance:** preparación documental, procedimental y estructural. Sin entrenamiento, sin pesos/checkpoints, sin gasto, sin alquiler GPU, sin publicación, sin incorporación de fuentes no aprobadas.

## Entregables producidos

1. **Nueve paquetes individuales de decisión de fuentes (C):** `data/domain/reviews/packages/*.json` (procedencia oficial, URL original, licencia/alcance, snapshot/commit propuesto, inventario, terceros, restricciones comerciales, atribución, redistribución, riesgos legales/técnicos, recomendación y condiciones del propietario; separación aprobación legal/técnica/autorización).
2. **Matriz comparativa y priorización:** `data/domain/reviews/SOURCE_COMPARISON_MATRIX.md`, `data/domain/reviews/SOURCE_COMPARISON_MATRIX.json` (utilidad/viabilidad por ciberseguridad defensiva, ingeniería de software, razonamiento avanzado y AEE/sistemas autónomos).
3. **Procedimientos de adquisición reproducible:** `data/domain/corpus_real/procedures/*.procedure.json` (9 fuentes; pasos, snapshot/commit inmutable, hashes, inventario, detección de licencias diferentes, deduplicación, filtros de calidad y manifiestos; bloqueos explícitos para gated/derechos no resueltos).
4. **Inventarios y manifiestos preparados:** `data/domain/corpus_real/inventories/prepared_inventories_index.json`, `data/domain/corpus_real/snapshots/staged_public_snapshots.json`, `data/domain/corpus_real/manifests/prepared_candidate_manifest.json`, `data/domain/corpus_real/manifests/quality_and_dedup_design.json`.
5. **Estructura definitiva del corpus:** `data/domain/corpus_real/{cybersecurity_defensive,software_engineering,advanced_reasoning,autonomous_evolution}/{train,validation,test}` + `data/domain/corpus_real/manifests/corpus_structure_manifest.json` y `README.json` por dominio.
6. **Controles de integridad y particiones:** `data/domain/corpus_real/manifests/integrity_controls.json` (fuentes aprobadas, hashes, procedencia, dedup antes de split, sin solape/fuga, sin licencias incompatibles, tokenizer train-only, fail-closed).
7. **Integración notebook:** `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` conectado a manifiestos/controles reales, con bloqueos explícitos cuando falten aprobaciones, autorización, manifiesto verificado, tokenizer definitivo, configuración autorizada o condiciones de ejecución.
8. **Decisiones humanas requeridas:** `data/domain/reviews/owner_decisions/PHASE2_HUMAN_DECISIONS_REQUIRED.md`.

## Estado de fuentes

- **Expediente completo (9/9 C):** cisa-kev, python-docs-examples, openai-gsm8k, go-official-docs-examples, rust-book-official, pysecpatch-72k, github-codeql-query-source, cyberset-code-filtered, code-security-vulnerability-dataset.
- **Técnicamente preparables con procedimiento público/no gated (condicionadas):** cisa-kev, python-docs-examples, openai-gsm8k, go-official-docs-examples, rust-book-official, github-codeql-query-source, cyberset-code-filtered (alta complejidad).
- **Staged/hashes locales existentes (no aprobados, no incorporados):** cisa-kev, openai-gsm8k (train + eval separado), python-docs-examples.
- **Requieren autorización/acción del propietario o bloqueos especiales:** todas (0 aprobadas). `pysecpatch-72k` requiere aceptación personal de términos gated por el propietario antes de cualquier acceso/descarga. `code-security-vulnerability-dataset` bloqueada por derechos/procedencia upstream no resueltos.
- **Descartadas/excluidas D (mantenidas):** irds-codesearchnet, owasp-benchmark-java-python, securecode-cc-by-nc-sa, patchwork-cve, morefixes-cve-fix-commits.

## Estado del corpus/tokenizer/notebook

- **Corpus:** estructura y controles preparados; **0 registros aprobados incorporados**. No completo mientras existan fuentes sin resolver.
- **Tokenizer:** controles train-only/gates existentes mantenidos; tokenizer definitivo pendiente de corpus aprobado y autorización.
- **Notebook:** integrado con estructura/manifiestos/controles y bloqueos; sin ejecución.
- **Config canónica:** `configs/training_axyron_first_real_training_v1.json` sin cambios.

## Confirmación

No se creó ningún modelo de prueba, no se ejecutó entrenamiento, no se generaron checkpoints/pesos, no se gastó dinero, no se alquiló OnlineGPU, no se publicó en Hugging Face, no se usaron datos sin autorización, no se aceptaron términos gated, no se modificó `packages/aee/src/`.
