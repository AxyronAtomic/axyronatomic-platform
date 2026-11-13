# FASE 13 — Protocolo de lanzamiento del primer entrenamiento real (preparación)

Generado: 2026-11-13T22:48:07+00:00
**Modo:** PREPARACIÓN ÚNICAMENTE — SIN EJECUCIÓN (`execution_allowed=false`). Sin entrenamiento, sin operaciones pagadas, sin corpus/tokenizer/descargas, sin pesos/checkpoints, sin publicación.

## 1. Estado de partida (reutilizado)
- phase10: `data/domain/reviews/owner_decisions/phase10/PHASE10_TRANSITION_AUDIT.json`
- phase11: `data/domain/reviews/phase11/PHASE11_PIPELINE_PREPARATION_REPORT.json`
- phase12: `docs/model-native/phase12/PHASE12_READINESS_REPORT.json`
- canonical_config: `configs/training_axyron_first_real_training_v1.json`
- notebook: `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb`
- source_authorization: `data/domain/reviews/owner_decisions/source_authorization_status.json`
- Verificación preparación Fase 11: `True` (evidencias reutilizadas, sin repetir auditorías completas).

## 2. Gates ordenados de prelaunch (fail-closed)
1. **date_verification** — No antes del 1 de diciembre de 2026.
2. **owner_execution_authorization** — Autorización expresa del propietario para ejecutar.
3. **independent_acquisition_incorporation_authorization** — Verificación independiente de autorización de adquisición/incorporación.
4. **budget_approved** — Verificación de presupuesto aprobado.
5. **hardware_onlinegpu_verified** — Verificación del hardware OnlineGPU.
6. **real_preflight** — Preflight real de CUDA, BF16, VRAM, RAM y almacenamiento.
7. **source_snapshots_hashes** — Verificación de snapshots y hashes de las fuentes.
8. **authorized_corpus_build** — Construcción autorizada del corpus.
9. **splits_provenance_validation** — Validación de splits y procedencia.
10. **authorized_tokenizer_build** — Construcción del tokenizer ByteBPE 8192 exclusivamente con train.
11. **canonical_config_validation** — Validación de configuración canónica.
12. **final_launch_approval** — Aprobación final del lanzamiento.
13. **start_first_real_training** — Inicio del primer entrenamiento real.

Cada gate falla cerrado; ninguna fase posterior comienza si falta una condición. `execution_allowed` permanece `false` hasta verificaciones/autorizaciones independientes completas.

## 3. Autorización y control (explícito, sin herencia)
- Decisión expresa del propietario por operación (adquisición, incorporación, corpus, tokenizer, entrenamiento; publicación independiente) con fecha, alcance, operación y referencia.
- Ninguna autorización se hereda automáticamente; sin valores por defecto habilitantes. Revocable antes del inicio; auditoría de transiciones (`PHASE13_LAUNCH_GATES.json`).

## 4. Aislamiento GSM8K test (1319)
- `data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl` (sha256 `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6`, 1319 registros) reservado **exclusivamente** para evaluación final autorizada. Prohibido en entrenamiento, tokenizer, selección de vocabulario, hiperparámetros, decisiones de preparación y selección de checkpoints (verificaciones fail-closed).

## 5. Procedimiento de primer entrenamiento real (preparado, no ejecutado)
- Inicialización aleatoria desde cero, arquitectura canónica intacta (`configs/training_axyron_first_real_training_v1.json`), BF16 obligatorio, optimización/supervisión MoE, métricas, gradient checkpointing, recuperación segura, checkpoints de producción únicamente, evaluación independiente, integridad/procedencia. Sin pesos externos/Qwen/LoRA/destilación/terceros; sin entrenamientos preliminares.

## 6. Publicación futura (no ejecutada)
- Destino exclusivo: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. Sin pesos/datos publicados. Requiere autorización independiente y comprobaciones de privacidad, integridad y licencia.

## 7. Restricciones vigentes
- `execution_allowed=false`. No descarga/incorporación/corpus/tokenizer/GPU/créditos/entrenamiento/pesos/checkpoints/publicación/despliegue. Sin cambios en `packages/aee/src/`, config canónica ni alcances F8–11. Fecha mínima 2026-12-01 para entrenamiento, sujeto a autorización expresa.
