# FASE 14 — Registro central de evidencias operativas (preparación, sin ejecución)

**Proyecto:** AXYRON ATOMIC — `AxyronAtomic-v1.0-APEX-AEE`  
**Repositorio:** `AxyronAtomic/axyronatomic-platform` | **Rama:** `master` | **Commit base:** `a83fdd53efb0272f49c69f10ba13be47d9afc536`  
**Modo:** PREPARACIÓN — **`execution_allowed=false`**. No inicia entrenamiento ni operaciones reservadas/autorizadas por el propietario.

## 1. Propósito
Sistema centralizado para documentar, validar y presentar evidencias operativas previas al lanzamiento real, reutilizando módulos/artefactos/hashes/snapshots/autorizaciones y gates existentes (F10–F13) sin repetir auditorías completas.

Implementación: `training/native/atomic_native/phase14_evidence_registry.py`  
Pruebas: `tests/model-native/test_phase14_evidence_registry.py`  
Integración (fail-closed, opcional): `training/native/atomic_native/phase13_launch_protocol.py` (los 13 gates existentes siguen funcionando).

## 2. Registro centralizado (qué captura)
Cada evidencia registra procedencia verificable, hash (cuando corresponde), fecha/estado y:
- Autorizaciones explícitas del propietario: identificador, fecha emisión/vencimiento, operación autorizada, alcance exacto, vigencia/revocación.
- Aprobación de gasto por ejecución y verificación de fondos disponibles; identidad del único proveedor GPU autorizado (GPU.ai). No existe un límite acumulado fijo.
- Evidencia de hardware real y resultados de preflight real (mediciones/procedencia/fecha).
- Integridad de corpus y tokenizer (manifiestos/validadores preparados, sin construir).
- Aprobación final de lanzamiento y autorización independiente de publicación.

**No** genera autorizaciones ficticias ni convierte aprobaciones técnicas en autorizaciones del propietario. **No** activa operaciones automáticamente.

## 3. Validadores (fail-closed)
- **Presupuesto:** `max_budget_authorized` y `spend_limit` por ejecución, moneda, coste estimado documentado, **precio real confirmado por GPU.ai**, fondos disponibles verificados, ausencia de cargos recurrentes no autorizados, compatibilidad y aprobación del propietario. No existe tope acumulado fijo. Falta precio real, fondos verificados o aprobación por ejecución ⇒ **BLOCKED**. Sin consultas/pagos/depósitos/contratación durante esta fase.
- **Hardware/preflight real:** GPU exacta, VRAM, CUDA/versión, BF16, PyTorch/versiones, RAM, almacenamiento `/mnt/vol` y espacio (corpus/tokenizer/checkpoints/recuperación), conectividad, resultado preflight, fecha/procedencia. Clases estrictas: `MEASURED|PROVIDER_CONFIRMED|ESTIMATED|SIMULATED|UNKNOWN`. **SIMULATED/ESTIMATED/UNKNOWN no satisfacen gates de medición real.** Sin solicitar GPU, ejecutar instancias ni consumir créditos.
- **Corpus/tokenizer (preparación):** CISA KEV snapshot/hashes/licencia/autorización preservados; GSM8K train alcance autorizado; **GSM8K test (1319, `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6`) completamente aislado** (prohibido para entrenamiento/tokenizer/vocabulario/hiperparámetros/preparación/selección de checkpoints; solo evaluación final expresamente autorizada). ByteBPE vocab canónico **8192**, train-only autorizado, splits sin contaminación, duplicados/hashes/procedencia/trazabilidad. **No** descargar/incorporar/transformar/construir en esta fase.
- **Autorizaciones:** explícitas, independientes, revocables, con alcance; rechaza heredadas, incompletas, caducadas o revocadas. No completar/firmar/registrar en nombre del propietario.
- **Integridad:** hashes incompatibles rechazados; verificación config canónica (`configs/training_axyron_first_real_training_v1.json`) intacta.

## 4. Integración con Fase 13
`evaluate_launch_gates(..., context={"evidence_registry": <registry|dict>})` añade bloqueos (presupuesto/hardware/preflight/hashes/autorizaciones/corpus-tokenizer/GSM8K) solo cuando aplica; **no** modifica semántica base de los 13 gates, **no** hereda permisos y **no** habilita ejecución. `execution_allowed` permanece `false`.

## 5. Artefactos Fase 14
- `docs/model-native/phase14/PHASE14_EVIDENCE_REGISTRY.md` (este)
- `docs/model-native/phase14/PHASE14_EVIDENCE_SCHEMA.json`
- `docs/model-native/phase14/PHASE14_OWNER_APPROVAL_PACKAGE.md` / `.json`
- `docs/model-native/phase14/PHASE14_READINESS_REPORT.md` / `.json`
- `training/native/atomic_native/phase14_evidence_registry.py`
- `tests/model-native/test_phase14_evidence_registry.py`

## 6. Restricciones respetadas
No entrenamiento/modelos alternativos/demos/checkpoints/pesos; no descarga/construcción corpus/tokenizer en esta fase; no se provisionó GPU.ai ni se consumieron créditos; no publicación HF/despliegue; sin cambios a `configs/training_axyron_first_real_training_v1.json`, `packages/aee/src/`, autorizaciones/alcances previos; GSM8K test aislado; sin ejecución sin autorización expresa e independiente del propietario. El gasto GPU está autorizado hasta los fondos realmente disponibles, sin límite acumulado fijo; las aprobaciones de entrenamiento, evaluación y publicación siguen separadas.
