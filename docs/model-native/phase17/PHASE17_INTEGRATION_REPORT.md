# Fase 17 — Integración final de preparación, trazabilidad y control de autorizaciones

**Modo:** `PREPARATION_ONLY_NO_EXECUTION`  
**`execution_allowed=false`** (invariante en registro, gates, orquestador, recuperación, métricas, contratos y reportes)  
**Entrenamiento realizado:** 0%

## Integración verificada (sin repetir F13–F16)
- **F14 Registro de evidencias:** validación de integridad/hash, revocación/caducidad, procedencia verificable, alcance/operación, separación por operación, historial auditable conservado (aceptación/rechazo), consumo fail-closed.
- **F13 Gates de lanzamiento:** evaluación ordenada y dependencias; ningún gate PASS con requisito bloqueado/ausente/no verificado.
- **F15/F16 Orquestador:** planificación/validación únicamente, sin activación automática; exige autorizaciones independientes, presupuesto/precio real confirmado, hardware/preflight real medido y mismo contexto operativo, corpus/tokenizer autorizados/verificados, config canónica vs hash esperado.
- **Checkpoints/integridad:** manifiesto vs integridad real de archivos, compatibilidad de contexto (config/corpus/tokenizer/run), rechazo de corruptos/parciales/incompatibles/externos.
- **Recuperación:** requiere verificación real de almacenamiento/archivos íntegros y compatibles; sin reanudación ni ejecución.
- **Métricas/observabilidad:** clases de medición estrictas; `UNKNOWN/ESTIMATED/SIMULATED` no se confunden con `MEASURED`; procedencia verificable para medidas.

## Trazabilidad integral (mecanismo común)
Para cada evidencia (vista normalizada): `evidence_id`, tipo, operación autorizada, alcance exacto, emisión/vigencia, estado de revocación, procedencia verificable, `content_hash` SHA-256, contexto operativo, componente consumidor conocido, gate/etapa que puede satisfacer.  
Una evidencia válida satisface **solo** su operación/alcance/contexto autorizados; rechaza caducadas, revocadas, duplicadas, manipuladas, incompletas o incompatibles. Historial no sobrescrito.

## Matriz integral de dependencias y bloqueos
`docs/model-native/phase17/PHASE17_GATE_DEPENDENCY_MATRIX.json` relaciona por gate: evidencias obligatorias, autorizaciones independientes, dependencias previas, validadores responsables, motivos de bloqueo y condiciones exactas de PASS. Detecta contradicciones F13/F14/F15/F16. `contradictions_detected=false` en estado actual integrado.

## Fuentes y separación de datasets (protegidas, sin descargas/construcción)
- **CISA KEV:** snapshot/derivado verificados por hash (autorización/alcance condicionados según estado registrado).
- **GSM8K train:** separado; integridad verificada.
- **GSM8K test:** `1319` registros, SHA-256 `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6`, **estrictamente reservado** a evaluación final expresamente autorizada. Prohibido en entrenamiento, tokenizer, vocabulario, selección de hiperparámetros, preparación del corpus o selección de checkpoints. Sin descargas/incorporación/procesamiento/construcción en esta fase.

## Contrato de configuración canónica
`configs/training_axyron_first_real_training_v1.json` — SHA-256 esperado: `72777caa3c9ef8ee5e5c4b0ccbc4ba938a15ea8f3004a543e68ccfd07099a80e`.  
Estados distinguidos: archivo existente, estructura válida, hash coincidente esperado, **aprobada por propietario = false** (no inferible). Coincidencia de hash **no** autoriza ejecución. Archivo no modificado.

## Paquete de preparación del propietario (consolidado)
`docs/model-native/phase17/PHASE17_OWNER_PREPARATION_PACKAGE.json` identifica: decisiones pendientes, autorizaciones independientes necesarias, evidencias inexistentes, presupuesto/precio real OnlineGPU pendiente, hardware/preflight real pendiente, construcciones futuras autorizadas de corpus/tokenizer, validaciones de integridad pendientes, aprobación final independiente, restricciones de publicación/recuperación. Sin generar/solicitar/ampliar/heredar autorizaciones.

## Artefactos generados
- `training/native/atomic_native/phase17_integration.py` (módulo de integración/trazabilidad/matriz/contratos/paquete)
- `tests/model-native/test_phase17_integration.py`
- `docs/model-native/phase17/PHASE17_INTEGRATION_READINESS.json`
- `docs/model-native/phase17/PHASE17_GATE_DEPENDENCY_MATRIX.json`
- `docs/model-native/phase17/PHASE17_OWNER_PREPARATION_PACKAGE.json`
- `docs/model-native/phase17/PHASE17_TRACEABILITY_LEDGER.json`
- `docs/model-native/phase17/PHASE17_CANONICAL_CONFIG_CONTRACT.json`
- `docs/model-native/phase17/PHASE17_SOURCE_PROTECTION.json`
- `docs/model-native/phase17/PHASE17_INTEGRATION_REPORT.md`

## Estado de gates (integrado)
- PASS (evidencia/config/hashes verificados en preparación): `source_snapshots_hashes`, `canonical_config_validation`
- BLOCKED (pendientes autorizaciones/evidencias reales/builds/fecha operativa de lanzamiento): `date_verification`, `owner_execution_authorization`, `independent_acquisition_incorporation_authorization`, `budget_approved`, `hardware_onlinegpu_verified`, `real_preflight`, `authorized_corpus_build`, `splits_provenance_validation`, `authorized_tokenizer_build`, `final_launch_approval`, `start_first_real_training`

## Prohibiciones respetadas
Sin entrenamiento/inicialización real, sin modelos/pesos/checkpoints, sin corpus/tokenizer, sin descargas/incorporación de datasets, sin GPU/OnlineGPU, sin contratación/créditos/gasto, sin publicación HF, sin modificar config canónica ni `packages/aee/src/`, sin modificar/ampliar autorizaciones, sin ramas/repos nuevos, sin despliegue, no antes de 2026-12-01. `execution_allowed=false`.
