# Fase 18 — Cierre de brechas técnicas y preparación portable (sin ejecución)

**Modo:** preparación/verificación estática. **`execution_allowed=false`**. **Entrenamiento realizado: 0%.**

## 1. Preparación portable y reproducible
- **Capa centralizada:** `training/native/atomic_native/phase18_portability.py` resuelve rutas por parámetros/env (`AXYRON_REPO_ROOT`, `AXYRON_CONFIG_DIR`, `AXYRON_DATA_DIR`, `AXYRON_TEMP_DIR`, `AXYRON_ARTIFACT_DIR`, `AXYRON_PERSISTENT_VOLUME`, `AXYRON_PERSISTENT_DATA_DIR`, `AXYRON_PERSISTENT_ARTIFACT_DIR`, `AXYRON_PERSISTENT_RUNS_DIR`, `AXYRON_LOGS_DIR`, `AXYRON_METRICS_DIR`) con detección de raíz del repo (no dependencia fija de `/home/korzadi`).
- **Separación:** temporal (`temp_dir`), persistente (`/mnt/vol` configurable), artefactos/logs/métricas.
- **Volumen persistente:** `check_persistent_volume` / `assert_persistent_volume_ready` (fail-closed) exigen existencia/directorio/acceso, detección de punto de montaje (`persistent_volume_not_mounted`) y espacio mínimo cuando aplica; ausencia, no verificado, no montado, symlink o espacio insuficiente bloquea operaciones que lo requieran. `assert_persistent_volume_ready(..., require_mount=True)` es el guard estricto por defecto para escrituras persistentes. Compatible con `/mnt/vol` futuro (configurable). Sin provisionamiento ni transferencias.
- **Errores de configuración:** `AXYRON_REPO_ROOT` inexistente/no-directorio, conflicto entre raíz explícita y entorno, o variables de ruta vacías fallan de forma explícita (`ValueError`); no se sustituyen por rutas alternativas silenciosas. La detección automática sin marcadores de repositorio falla con `repository_root_not_detected`.
- **Dependencias VPS:** la capa runtime de F18 no usa rutas hardcodeadas a `/home/korzadi`; referencias absolutas históricas permanecen en docs/datos de staging previos (trazabilidad), no en el contrato portable de ejecución.

## 2. Contrato de ejecución reproducible
- **Módulo:** `training/native/atomic_native/phase18_execution_contract.py` (`CONTRACT_FORMAT=axyron-phase18-execution-contract-v1`).
- **Registra/valida:** identidad/versión/organización exactas del modelo, hash y ruta de config canónica (esperado `72777caa...9980e`), parámetros de arquitectura y conteo exacto (108.040.704 totales / 70.291.968 activos) derivados de la config canónica, parámetros de entrenamiento, identidad/hash corpus y tokenizer, semilla e inicialización aleatoria desde cero, versiones Python/PyTorch/CUDA/dependencias, proveedor/instancia/hardware (evidencia real), contexto, directorios separados, presupuesto/límite/precio real, evidencias `owner_authorization`/`hardware_evidence`/`budget_approval` y fecha/ventana autorizada (>= 2026-12-01).
- **Vinculación F14:** requiere `linked_evidence_ids` y registro/evidencias válidas, vigentes y no revocadas (`EvidenceRegistry` + validadores F14/F17); no infiere autorización desde contrato/hash; `execution_allowed=false`, sin activación.

## 3. Preparación del pipeline de datos (sin build)
- **Módulo:** `training/native/atomic_native/phase18_preparation.py` reutiliza `corpus/build_manifest/verify_manifest/normalize_text` y definiciones autorizadas F11/F13.
- **Validadores:** determinismo de normalización/serialización/splits (mismo input+seed → mismo hash), separación train/validation/test, detección de duplicados intra-split y contaminación cruzada, aislamiento estricto GSM8K test (`1319`, sha256 `c142276...`, verificación del archivo real), cambio de fuente/revisión/hash invalida evidencias derivadas.
- **Invariantes:** ByteBPE vocab 8192, tokenizer entrenable solo con train (validación/test excluidos), sin descargas/procesamiento/generación de corpus o tokenizer.

## 4. Contrato de almacenamiento y artefactos
- Reutiliza/verifica primitivas existentes: escritura atómica, SHA-256, tamaño/existencia, manifiestos versionados, detección de parciales/corrupción/symlink/traversal/rutas inseguras (`phase15_checkpoint_integrity`), retención configurable prevista, verificación de volumen persistente, almacenamiento lleno/inaccesible bloqueante, recuperación solo desde checkpoints íntegros y compatibles (`phase15_recovery_protocol`). No crea checkpoints/pesos/archivos de modelo.

## 5. Observabilidad y costes
- **Métricas:** esquema F15 (`MEASURED|ESTIMATED|SIMULATED|UNKNOWN`) para loss train/val, LR, tokens/s, tiempo/paso, RAM/VRAM, almacenamiento, gradientes no finitos, balance/utilización de expertos, interrupciones/recuperaciones (plantillas/validación, sin medidas fabricadas).
- **Coste:** `compute_cost_state` fail-closed; si precio real OnlineGPU no confirmado → `UNKNOWN` y adquisición bloqueada; límites de presupuesto/stop-safe preparados. Sin consultas a APIs, sin contratación GPU, sin créditos.

## 6. Seguridad de ejecución
- Denegación por defecto, autorización independiente por operación, vigencia/revocación verificables antes de operación futura, separación planificación/validación/ejecución, secretos fuera del repo, registro auditable, prevención de doble ejecución (lock/estado), bloqueo ante contratos/hashes/contextos incompatibles. Ningún módulo de preparación activa entrenamiento. `execution_allowed=false`.

## 7. Instalación reproducible y versiones compatibles (preparación)
- **Python:** 3.12.x (entorno probado en CI/validación local del repo; ver `python3 --version`).
- **Dependencias nativas:** `training/native/requirements-optional.txt` (numpy, torch CPU por defecto en CI) y `training/native/requirements-gpu.txt` (CUDA/cu128, solo referencia para host autorizado futuro; no instalada/usada aquí). Sin GPU/torch CUDA requerido en esta fase.
- **Ejecución portable (validación/tests):** desde raíz del repo: `PYTHONPATH=training/native python3 -m pytest ...` con rutas resueltas por env/capa portable; sin dependencia fija de `/home/korzadi`.
- **Versiones registrables en contrato:** Python/PyTorch/numpy detectadas en runtime (`environment_versions`).

## Restricciones respetadas
Sin entrenamiento/inicialización real, sin modelos/pesos/checkpoints, sin corpus/tokenizer construidos, sin descargas/incorporación, sin GPU/OnlineGPU, sin contratación/créditos/gastos, sin publicación HF, sin cambios en `configs/training_axyron_first_real_training_v1.json` ni `packages/aee/src/`, sin ampliar/modificar autorizaciones, sin despliegue, sin nuevas ramas/repos, no antes de 2026-12-01, inicialización futura solo aleatoria desde cero (sin externos/LoRA/pesos preexistentes).
