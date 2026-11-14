# Fase 19 — Verificación integral, cierre de brechas y aceptación portable

> **Actualización de trazabilidad (Fase 20):** la cifra F19 de **98.0%** se conserva como registro histórico, pero fue sustituida por la recalibración dimensional de F20: **51.0%** actual (software 36/40, datos 15/25, operatividad 0/25, autorización 0/10). Ver `docs/model-native/phase20/PHASE20_TECHNICAL_CLOSURE_REPORT.md`.

**Modo:** `PREPARATION_ONLY_NO_EXECUTION` · **`execution_allowed=false`** · **Entrenamiento real: 0%**

## 1. Defectos reales encontrados y corregidos
- **Clasificación de almacenamiento por prefijo crudo:** `classify_storage_kind` trataba `/mnt/vol2/...` como persistente por `startswith("/mnt/vol")`. Corregido con comparación por componentes (`_is_within`).
- **Volumen persistente no montado no detectado:** un directorio vacío en el filesystem raíz podía pasar como volumen válido. Añadida detección `os.path.ismount`, campo `is_mount` y bloqueo `persistent_volume_not_mounted`; `assert_persistent_volume_ready` usa `require_mount=True` por defecto.
- **Fallback silencioso de configuración:** una raíz inexistente, un `AXYRON_REPO_ROOT` vacío o conflictivo, o una variable de ruta vacía podían resolverse a otra ruta. Ahora fallan explícitamente (`ValueError`) y la detección sin marcadores falla con `repository_root_not_detected`. No se usan rutas alternativas silenciosas.
- **Contrato incompleto:** no validaba organización HF, identidad/arquitectura exactas, parámetros canónicos, CUDA, parámetros de entrenamiento, evidencia real de hardware OnlineGPU, aprobación presupuestaria, vínculo de evidencias ni límites contra la evidencia de presupuesto. Añadido y validado con datos derivados de la config canónica (sin inicializar modelo).
- **Contrato y coste:** el precio real no confirmado y el hardware/presupuesto ausentes bloquean explícitamente; un contrato válido sigue sin habilitar ejecución (`execution_allowed=false`, `authorization_inferred=false`).
- **Separación de splits:** solo detectaba solapamiento entre splits. Añadida verificación de integridad del manifiesto, duplicados intra-split y contaminación con GSM8K test en cualquier split.
- **Aislamiento GSM8K:** ahora verifica el SHA-256 del archivo real y falla cerrado si la raíz no contiene el snapshot; los usos prohibidos (train/tokenizer/vocabulario/hiperparámetros/preparación/selección de checkpoints) permanecen bloqueados.
- **Invalidación de fuentes:** extendida a cambios de revisión además de hash.
- **Readiness F18:** usa la verificación estricta de GSM8K contra la raíz real y el guard de montaje; eliminado import dinámico innecesario.

## 2. Archivos creados y modificados
- **Modificados:** `training/native/atomic_native/phase18_portability.py`, `phase18_execution_contract.py`, `phase18_preparation.py`.
- **Creado:** `tests/model-native/test_phase19_integration.py` (16 pruebas).
- **Actualizados:** `docs/model-native/phase18/PHASE18_EXECUTION_CONTRACT_TEMPLATE.json`, `PHASE18_PORTABILITY_REPORT.json`, `PHASE18_INTEGRATION_READINESS.json`, `PHASE18_PORTABLE_PREPARATION.md`, `PHASE18_INTEGRATION_REPORT.md` (nota de trazabilidad) y este informe.
- **Sin cambios:** `configs/training_axyron_first_real_training_v1.json`, `packages/aee/src/`, autorizaciones/alcances del propietario, módulos F13–F17, infraestructura y producción.

## 3. Estado de integración F13–F18
Coherente y verificado por pruebas: gates F13, registro/validadores F14, integridad/recuperación/métricas F15–F16, matriz de dependencias F17 y capa portable/contrato F18. La suite F13–F19 pasa **77 pruebas**; no se detectaron contradicciones nuevas en la matriz F17.

## 4. Resultado de las pruebas (cantidades exactas)
- `tests/model-native/test_phase19_integration.py`: **16 passed**.
- Integración F13–F19 (`test_phase13…test_phase19`): **77 passed**.
- Barrido más amplio sin módulos que requieren PyTorch: **366 passed, 6 failed**. Los 6 fallos son preexistentes y ajenos a F19 (expectativas históricas de F4–F6 sobre autorización de incorporación ya aplicada en F10, y una prueba de memoria compacta). La suite completa no colecciona en este entorno por falta de PyTorch opcional (`ModuleNotFoundError: torch`); CI lo instala por separado.

## 5. Portabilidad y dependencias del VPS
- **Runtime F18/F19:** sin rutas `/home/korzadi` hardcodeadas; rutas resueltas por `AXYRON_*`/parámetros y detección de raíz. El único literal `/home/korzadi` restante en código es el patrón de detección de no-portabilidad.
- **Documentación/snapshots:** conservan la raíz de generación como trazabilidad; no son configuración ejecutable ni dependencia funcional.
- **Pendiente real:** montaje/verificación de `/mnt/vol` en el host autorizado y hardware OnlineGPU real. No se montó ni modificó ningún volumen.

## 6. Reproducibilidad y fingerprints
- Fingerprint SHA-256 determinista: estable ante reordenación de claves y campos no semánticos; cambia ante corpus/tokenizer, evidencias, hardware, presupuesto, coste o rutas de almacenamiento.
- Hash canónico sin cambios: `72777caa3c9ef8ee5e5c4b0ccbc4ba938a15ea8f3004a543e68ccfd07099a80e`.
- Contrato integra identidad exacta, organización `AxyronAtomic`, arquitectura/parámetros (108.040.704 totales / 70.291.968 activos), semilla, contexto 512, versiones y parámetros de entrenamiento canónicos.

## 7. Aislamiento de GSM8K test
- Archivo real verificado: `data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl`, **1319** registros, SHA-256 `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6`.
- Prohibido para entrenamiento, tokenizer, vocabulario, hiperparámetros, decisiones de preparación y selección de checkpoints; solo evaluación final autorizada. La contaminación de cualquier split se bloquea.

## 8. Brechas operativas pendientes de intervención/autorización
- Autorizaciones independientes del propietario por operación (GPU, corpus, tokenizer, entrenamiento, evaluación final y publicación si aplica).
- Presupuesto máximo/límite y precio real OnlineGPU confirmado (coste permanece `UNKNOWN`).
- Evidencia real de hardware/preflight OnlineGPU (MEASURED/PROVIDER_CONFIRMED).
- Montaje/verificación de `/mnt/vol` con espacio suficiente.
- Corpus y tokenizer ByteBPE 8192 train-only construidos y verificados bajo autorización futura.
- Aprobación final independiente y ventana de ejecución >= 2026-12-01.

## 9. Porcentaje de preparación técnica
**Actual F20 (recalibrado): 51.0%** de preparación para lanzamiento autorizado. Dimensiones disjuntas: software **36/40**, datos **15/25**, operatividad **0/25**, autorización **0/10**. Software+datos = **78.46%**. Entrenamiento real **0%**; `execution_allowed=false`.

**Histórico F19: 98.0%** de preparación técnica/documentada verificable. Método anterior: base integrada demostrable F10–F17 **96.0** + cinco cierres F18 ya verificados **0.4 × 5 = 2.0**. Se conserva como registro, pero no es la métrica vigente porque sumaba cierres de fase y no separaba dimensiones.

## 10. Porcentaje de entrenamiento real
**0%**. No se inicializó el modelo, no se construyó corpus/tokenizer, no se generaron pesos/checkpoints y no se contactó OnlineGPU.

## 11. Confirmación de ejecución
**`execution_allowed=false`** en contrato, gates, readiness, recuperación, costes y módulos de preparación. Ningún camino probado habilita entrenamiento sin todos los gates y autorizaciones.

## 12. Commit y sincronización
SHA de cierre F19 y estado de `master`, `main`, `origin/master` y `origin/main` se registran en la confirmación final de la fase (push normal, fast-forward seguro de `main`, sin force push).
