# FASE 11 — Preparación final del pipeline del primer entrenamiento real (AxyronAtomic-v1.0-APEX-AEE)

**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Rama:** `master`  
**Modelo:** `AxyronAtomic-v1.0-APEX-AEE` (preset `first_training_moe`)  
**Modo:** **PREPARACIÓN TÉCNICA ÚNICAMENTE — SIN EJECUCIÓN** (`execution_allowed=false`)

## 1. Evidencias preservadas (Fase 10, sin re-adquisición ni alteración)
- Commit Fase 10: `ea8acf75886f6c385d0500073a4b95229a301860`.
- Auditoría: `data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json` (CISA KEV y GSM8K **APPLIED**, refs fase9, fingerprints/snapshots/hashes preservados).
- Estado autorización: `data/domain/reviews/owner_decisions/source_authorization_status.json` → `cisa-kev` y `openai-gsm8k` `incorporation_authorized=true` (owner+snapshot true, sin hard-block). Todas las demás `incorporation_authorized=false`.

Verificaciones realizadas en esta fase (solo lectura, hashes recomputados sobre snapshots/candidatos existentes; **no descarga**): todos los archivos autorizados presentes y **hashes SHA-256 coinciden** con los validados en Fase 9/10.

## 2. Fuentes autorizadas y alcances exactos (preparación)

### CISA KEV
- Snapshot: `catalogVersion` **2026.11.10**, `dateReleased` **2026-11-10T19:03:29.8375Z**, registros **1779**. Licencia **CC0-1.0**.
- Archivos (hash verificado): raw `data/domain/staging/initial_sources_v1/cisa_kev_source.json` — `41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea`; candidate `.../cisa_kev_candidate.jsonl` — `02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3` (1779).
- Destino autorizado: `cybersecurity_defensive/{train,validation,test}`.
- Preservar: procedencia/atribución/referencias/IDs/hashes. Exclusiones: payloads y enlaces de terceros no depurados, sellos/logotipos, cualquier afirmación de endorsement CISA/DHS, fuera de alcance.
- Split previsto (preparado, no ejecutado): determinístico por grupo/hash con **seed 1779**, ratios **[0.8, 0.1, 0.1]**, deduplicación antes de split, sin solapamiento entre splits.

### OpenAI GSM8K
- Snapshot: dataset `openai/gsm8k`, config `main`, revisión **740312add88f781978c0658806c59bc2815b9866**. Licencia **MIT**.
- Archivos (hash verificado): train pool `.../gsm8k_train_candidate.jsonl` — `67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c` (**7473**); test `.../gsm8k_test_eval_candidate.jsonl` — `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6` (**1319**, eval aislada).
- Destino autorizado: train pool → `advanced_reasoning/{train,validation}` (partición interna). Test → **evaluación aislada exclusivamente**.
- **REGLA ABSOLUTA (reforzada):** los **1319** registros de test **NO** pueden usarse para entrenamiento, tokenizer, selección de vocabulario, ajuste de hiperparámetros ni decisiones de preparación del modelo. Gates/preparación los tratan como `training_allowed=false`, `tokenizer_allowed=false`, `vocab_selection_allowed=false`.
- Split previsto (preparado, no ejecutado): partición interna determinística del train pool con **seed 740312**, ratios **[0.9, 0.1]** a train/validation; test (1319) permanece aislado. Dedup antes de split, sin solapamiento/contaminación.

## 3. Pipeline preparado (sin duplicar módulos; sin ejecutar)
- Código reutilizado/completado: `training/native/atomic_native/corpus_cli.py`, `corpus.py`, `compact_manifest.py`, `tokenizer_cli.py`, `tokenizer.py`, `source_authorization.py`, `incorporation_pipeline.py`, `incorporation_transition.py`. Nuevo módulo de preparación/orquestación de verificación y artefactos: `training/native/atomic_native/phase11_pipeline_preparation.py` (lectura/verificación/planificación únicamente).
- Preparado: (1) verificación reproducible de snapshots/SHA-256, (2) validación de autorización por fuente, (3) lectura/normalización planificada, (4) preservación de procedencia por registro, (5) deduplicación determinística, (6) separación train/validation/test, (7) protección anti-contaminación (incl. GSM8K test aislado), (8) exclusión de datos no autorizados, (9) manifiesto de corpus reproducible, (10) validaciones de integridad pre-ejecución, (11) registro de errores/recuperación segura, (12) auditoría completa de transformaciones previstas.
- Comandos/rutas preparados (no ejecutados): ver `PHASE11_PIPELINE_PREPARATION_REPORT.json` / manifiesto. **Builds futuros de corpus/tokenizer marcados `BLOCKED_DO_NOT_RUN`** hasta autorización expresa de ejecución y precondiciones.

## 4. Tokenizer definitivo (preparado, no construido)
- Estado: **`PREPARED_NOT_BUILT`**. ByteBPE, **vocabulario 32768**, **train-only** exclusivamente con datos autorizados de train (CISA KEV + GSM8K train pool). **Nunca** validation/test para vocabulario (GSM8K test 1319 excluido). Preparado: hash SHA-256 del resultado, sidecar de procedencia, configuración reproducible, validación vocab/tokens especiales, compatibilidad con modelo nativo (`tokenizer_cli.py`/gates existentes). **No construido en esta fase.**

## 5. Configuración canónica del modelo (intacta)
- `configs/training_axyron_first_real_training_v1.json` **sin modificar** (SHA-256 registrado en artefactos). Preset `first_training_moe`, 12 capas, d_model 512, 8 heads/4 KV, d_ff 1024, vocab 32768, ctx 512 (máx 8192), RoPE dynamic/16, RMSNorm, SwiGLU, embeddings compartidos, 4 routed + 1 shared, top-2, init aleatoria, BF16. **No iniciado entrenamiento.**

## 6. Notebook y fuentes no autorizadas
- `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` actualizado (Fase 11): separa verificación entorno/autorizaciones, preparación corpus, validación hashes/manifiestos, construcción futura tokenizer, compatibilidad modelo, preparación futura ejecución, evaluación y publicación futura. Celdas sensibles (adquisición/incorporación/corpus/tokenizer/entrenamiento/publicación) **bloqueadas/deshabilitadas**; sin pruebas sintéticas presentadas como entrenamiento real.
- Excluidas/mantenidas sin incorporación: **Python Docs DEFER**, Rust, Go, CodeQL, PySecPatch-72K, Code Security Vulnerability Dataset, Cyberset/licencia mixta no aprobada. Sin ampliación automática, sin términos gated, sin descargas adicionales.

## 7. Estado de ejecución y bloqueos
- **`execution_allowed=false`**. No ejecutado: adquisición, incorporación, construcción de corpus, construcción de tokenizer, entrenamiento. Sin pesos/checkpoints/modelos, sin GPU/créditos, sin publicación HF, sin despliegue/modificación producción.
- Bloqueo para ejecución futura (requiere instrucción/autorización expresa independiente del propietario): autorización explícita de ejecución, corpus/manifiesto verificado construido, tokenizer definitivo construido, hardware medido/aprobado, presupuesto/gasto autorizado, ventana ≥ **2026-12-01**.
