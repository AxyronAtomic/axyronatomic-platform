# Fase 18 — Cierre de brechas técnicas y preparación portable (informe)

> **Actualización de trazabilidad (Fase 20):** la cifra F18 de **98.0%** se conserva como registro histórico, pero fue sustituida por la recalibración dimensional de F20: **51.0%** actual (software 36/40, datos 15/25, operatividad 0/25, autorización 0/10). Ver `docs/model-native/phase20/PHASE20_TECHNICAL_CLOSURE_REPORT.md`. El método F18 sumaba cierres de fase y no separaba dimensiones; F20 elimina ese doble conteo.

> **Nota de trazabilidad (Fase 19):** este informe conserva los conteos y el commit de la Fase 18. La Fase 19 añadió `tests/model-native/test_phase19_integration.py`, endureció portabilidad/volumen no montado, contrato (identidad/parámetros/CUDA/evidencias hardware+presupuesto) y aislamiento GSM8K/contaminación de splits. Los conteos vigentes están en `docs/model-native/phase19/PHASE19_VERIFICATION_REPORT.md`.

**Commit base:** `7bc890b22a1f1ddab30207c0d9f0bd6ce4e64fd8` (master)  
**Modo:** `PREPARATION_ONLY_NO_EXECUTION` · **`execution_allowed=false`** · **Entrenamiento realizado: 0%**

## 1. Mejoras implementadas y archivos afectados
**Creados/modificados (F18, dentro del repo):**
- `training/native/atomic_native/phase18_portability.py` — capa portable de rutas/env (`AXYRON_*`), detección de raíz, separación temporal/persistente/artefactos, validación de volumen persistente (`/mnt/vol` configurable) fail-closed (ausente/no verificado/symlink/sin acceso/sin espacio), clasificación de almacenamiento, versiones de entorno.
- `training/native/atomic_native/phase18_execution_contract.py` — contrato reproducible de ejecución futura (plantilla/validación/fingerprint), vinculado a evidencias F14 (`EvidenceRegistry`), sin inferir autorización ni activar ejecución.
- `training/native/atomic_native/phase18_preparation.py` — consolidación: determinismo normalización/serialización/splits, separación train/val/test, aislamiento estricto GSM8K test, invalidación por cambio de fuente/hash, precondiciones de almacenamiento, preparación de coste (UNKNOWN/bloqueo si precio real no confirmado), controles de seguridad de frontera (default-deny, lock anti-doble), agregador de preparación F18.
- `tests/model-native/test_phase18_preparation.py` — pruebas unitarias/integración (fixtures temporales aislados).
- `docs/model-native/phase18/PHASE18_PORTABLE_PREPARATION.md` — documentación portable/reproducible, instalación/versiones y restricciones.
- `docs/model-native/phase18/PHASE18_PORTABILITY_REPORT.json` — reporte portable generado.
- `docs/model-native/phase18/PHASE18_EXECUTION_CONTRACT_TEMPLATE.json` — plantilla de contrato generada.
- `docs/model-native/phase18/PHASE18_INTEGRATION_READINESS.json` — evaluación F18 (preparación técnica).
- `docs/model-native/phase18/PHASE18_INTEGRATION_REPORT.md` — informe.

**No modificados:** `configs/training_axyron_first_real_training_v1.json`, `packages/aee/src/`, autorizaciones/alcances previos, módulos F13–F17 existentes (reutilizados). Sin infraestructura provisionada, sin transferencias, sin builds/descargas/GPU.

## 2. Dependencias del VPS eliminadas o pendientes
- **Eliminadas en capa portable/runtime F18:** rutas configurables por parámetros/env (no hardcode `/home/korzadi`); detección de `repo_root`; volumen persistente configurable (compatible `/mnt/vol`); separación temp/persistente/artefactos; generación/validación de contratos y reportes desde cualquier raíz provista.
- **Pendientes (fuera de alcance/cambios prohibidos o datos históricos):** referencias absolutas históricas a `/home/korzadi` permanecen en documentación y registros/staging previos (trazabilidad, no ejecutables por F18). Código heredado (p.ej. provider/launch/plans previos) conserva defaults `/mnt/vol`/suposiciones de entorno; no se reescribieron en esta fase para evitar regresiones y repetición de F13–F17. Entorno real, montaje efectivo de `/mnt/vol`, hardware OnlineGPU y evidencias operativas reales siguen pendientes del propietario/entorno autorizado.

## 3. Contrato reproducible y validaciones implementadas
- **Formato:** `axyron-phase18-execution-contract-v1`; **fingerprint** SHA-256 determinista.
- **Campos validados:** identidad/versión modelo, hash config canónica (`72777caa...9980e`, sin inferir aprobación), identidad/hash corpus y tokenizer, semilla + inicialización aleatoria desde cero, arquitectura/parámetros, versiones Python/PyTorch/dependencias, proveedor/instancia/hardware (si evidencia real), contexto, directorios (temp/persistente/artefactos/runs), presupuesto/límite/precio real OnlineGPU, `owner_authorization_id` + `owner_authorization_evidence_id`, fecha/ventana (>= 2026-12-01), `linked_evidence_ids`.
- **Vinculación F14:** exige registro/evidencias válidas-vigentes-no revocadas/no incompatibles (`validate_evidence_record`, `evaluate_evidence_for_phase13`, satisfacción de operación), bloquea hash alterado/revocación/falta de vínculo; **no** concede autorización ni activa ejecución. Precio real no confirmado → coste `UNKNOWN` y adquisición bloqueada.

## 4. Estado de preparación de datos, almacenamiento y observabilidad
- **Datos (sin construir):** determinismo normalización/serialización/splits validado (helpers); separación train/val/test; ByteBPE vocab 8192 y tokenizer solo-train preservados por contrato/validadores; GSM8K test **1319** (`c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6`) estrictamente aislado (prohibido train/tokenizer/vocab/hiperparámetros/preparación/selección de checkpoints); cambio fuente/revisión/hash invalida evidencias derivadas. Sin descargas/procesamiento/corpus/tokenizer.
- **Almacenamiento:** reutiliza integridad F15/F16 (atómico, SHA-256, tamaño/existencia, manifiestos versionados, detección parciales/corruptos/symlink/traversal/rutas inseguras, compatibilidad de contexto); precondiciones de volumen persistente fail-closed (ausente/no verificado/sin espacio/inaccesible/symlink); retención configurable prevista; recuperación solo desde checkpoints íntegros+compatibles y con verificación real de almacenamiento/archivos. No se crean checkpoints/pesos.
- **Observabilidad/costes:** métricas con clases `MEASURED|ESTIMATED|SIMULATED|UNKNOWN` (esquema F15); coste preparado con parada segura/límites y `UNKNOWN`+bloqueo de adquisición si precio real OnlineGPU no confirmado. Sin consultas a APIs/contratación/créditos.

## 5. Pruebas ejecutadas y resultados
Ejecutadas exclusivamente validaciones estáticas/unitarias/de integración (fixtures temporales aislados, sin entrenamiento/ops externas):
- `PYTHONPATH=training/native python3 -m pytest tests/model-native/test_phase18_preparation.py -q` → **11 passed in 0.31s**
- Suite de regresión integrada F13–F18: `PYTHONPATH=training/native python3 -m pytest tests/model-native/test_phase13_launch_protocol.py tests/model-native/test_phase14_evidence_registry.py tests/model-native/test_phase15_checkpoint_integrity.py tests/model-native/test_phase15_recovery_protocol.py tests/model-native/test_phase15_metrics.py tests/model-native/test_phase15_training_orchestrator.py tests/model-native/test_phase16_checkpoint_hardening.py tests/model-native/test_phase16_metrics_hardening.py tests/model-native/test_phase16_orchestrator_evidence_hardening.py tests/model-native/test_phase16_recovery_hardening.py tests/model-native/test_phase17_integration.py tests/model-native/test_phase18_preparation.py -q` → **61 passed in 0.99s**

**Cobertura F18:** ejecución desde distintas raíces (parametrizada), ausencia de dependencia VPS hardcodeada en capa portable, volumen persistente ausente/lleno o no verificado (symlink) bloquea, reproducibilidad de manifiestos/fingerprint de contrato, cambios de hash/procedencia invalidan, separación train/val/test y exclusión GSM8K test, contratos incompletos/incompatibles, archivos parciales/corruptos y recuperación sin verificación bloqueados, presupuesto desconocido/excedido bloquea, autorizaciones revocadas/hash alterado rechazados, doble activación bloqueada, intento sin autorización y sin activación automática (`execution_allowed=false`).

## 6. Gates que continúan bloqueados y motivos
(Integrado F17/F13, `contradictions_detected=false`)
- **PASS:** `source_snapshots_hashes`, `canonical_config_validation`.
- **BLOCKED:** `date_verification` (fecha/ventana verificada >=2026-12-01 pendiente); `owner_execution_authorization` (autorización expresa independiente pendiente); `independent_acquisition_incorporation_authorization` (autorizaciones de operación verificadas pendientes); `budget_approved` (presupuesto/límite y precio real OnlineGPU no confirmados); `hardware_onlinegpu_verified` (evidencia real MEASURED/PROVIDER_CONFIRMED pendiente); `real_preflight` (preflight real medido pendiente); `authorized_corpus_build` (no construido; autorización/ejecución futura verificada pendiente); `splits_provenance_validation` (depende de build autorizado); `authorized_tokenizer_build` (ByteBPE 8192 train-only no construido; pendiente); `final_launch_approval` (aprobación final independiente y gates previos pendientes); `start_first_real_training` (cumplimiento total + autorización/start externo; sin ejecución). Persistencia `/mnt/vol` no verificada en entorno actual (bloqueo operativo esperado hasta montaje/medición autorizada).

## 7. Porcentaje de preparación técnica actualizado (sin doble conteo)
- **Actual F20 (recalibrado): 51.0%** de preparación para lanzamiento autorizado: software **36/40**, datos **15/25**, operatividad **0/25**, autorización **0/10**. Software+datos = **78.46%**. Entrenamiento real **0%**; `execution_allowed=false`.
- **Histórico F18: 98.0%** (preparación técnica/documentada verificable; **no** autorización ni entrenamiento). Se conserva como registro, pero **no es la métrica vigente**: sumaba cierres de fase y no separaba software/datos/operatividad/autorización.
- **Cálculo histórico:** base integrada demostrable F10–F17 **96.0** (sin recuento) + cierres F18 demostrables: portabilidad/rutas-separación almacenamiento **+0.4**, contrato reproducible y vínculo F14 **+0.4**, determinismo/procedencia pipeline y aislamiento GSM8K **+0.4**, integridad/guardas de almacenamiento-persistencia **+0.4**, observabilidad/costes/seguridad de frontera **+0.4** = **98.0**. **Pendiente (2.0):** autorizaciones/decisiones independientes del propietario + presupuesto/precio real OnlineGPU + hardware/preflight real medido (**1.2**) y corpus/tokenizer autorizados-construidos-verificados + aprobación final independiente (**0.8**). No se duplica funcionalidad previa.

## 8. Entrenamiento realizado
**0%**.

## 9. Confirmación
**`execution_allowed=false`** (contratos/validadores/gates/reportes/módulos de preparación; sin activación automática).

## 10. Commit y sincronización de ramas
- **Commit:** `a2340b786f38b246212dce8b7937dd6ca998425d` — `Phase 18: portable preparation, reproducible execution contract, and hardened pre-execution controls (no execution)`
- **Push:** `origin/master` y `origin/main` (fast-forward seguro `main`), sin force push. **Árbol de trabajo:** limpio (a confirmar al cierre).
