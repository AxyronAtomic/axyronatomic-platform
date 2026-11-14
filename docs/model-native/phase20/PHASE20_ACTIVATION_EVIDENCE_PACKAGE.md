# Fase 20 — Paquete de activación y evidencias pendientes

**Modo:** PREPARACIÓN ÚNICAMENTE · **`execution_allowed=false`** · **Entrenamiento real: 0%**

> Este paquete no contiene autorizaciones, precios ni mediciones inventadas. Cada estado se deriva del registro F14 y de sondas reales del sistema.

## Estado actual
- Evidencias presentes y válidas: **0**
- Evidencias ausentes: **15**
- Evidencias presentes pero inválidas: **0**
- Preparación global (dimensiones): **51%**
- Entrenamiento real: **0%**

## Autorizaciones independientes pendientes

### `auth_gpu_acquisition_use` — `gpu_acquisition_use`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Permitir contratar/usar una instancia GPU exclusivamente en OnlineGPU, sin iniciar entrenamiento por sí sola.
- **Responsable:** Propietario (owner) mediante decisión explícita e independiente.
- **Formato esperado:** Registro de evidencia F14 (owner_authorization) con payload y procedencia verificables.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.validate_operation_authorization, phase17_integration.can_evidence_satisfy
- **Válida cuando:** Operación exacta gpu_acquisition_use, alcance explícito y no heredado.; Autorización vigente, no revocada, revocable antes del inicio.; Presupuesto y precio real OnlineGPU confirmados antes de cualquier adquisición.
- **Bloquea mientras falta:** adquisición/uso de GPU, preflight real, entrenamiento

### `auth_source_incorporation_corpus_build` — `source_incorporation_corpus_build`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Autorizar la construcción del corpus desde los alcances ya incorporados (CISA KEV y GSM8K train), excluyendo GSM8K test.
- **Responsable:** Propietario mediante decisión explícita e independiente.
- **Formato esperado:** Registro de evidencia F14 (owner_authorization) + evidencia posterior de build ejecutado y verificado.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.validate_operation_authorization, phase14_evidence_registry.validate_corpus_tokenizer_evidence
- **Válida cuando:** Operación exacta source_incorporation_corpus_build, alcance y fecha explícitos.; GSM8K test excluido; solo train/validation autorizados.; Build posterior con manifiesto, hashes y procedencia verificables.
- **Bloquea mientras falta:** construcción del corpus, validación de splits, tokenizer, entrenamiento

### `auth_tokenizer_build` — `tokenizer_build`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Autorizar la construcción del tokenizer ByteBPE vocab 8192 exclusivamente con datos de entrenamiento.
- **Responsable:** Propietario mediante decisión explícita e independiente.
- **Formato esperado:** Registro de evidencia F14 (owner_authorization) + evidencia posterior de tokenizer ejecutado/verificado.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.validate_operation_authorization, phase14_evidence_registry.validate_corpus_tokenizer_evidence
- **Válida cuando:** Operación exacta tokenizer_build y alcance train-only.; ByteBPE con vocab_size=8192, gsm8k_test_excluded=true, sin GSM8K test.; Build posterior con hash y procedencia verificables.
- **Bloquea mientras falta:** construcción del tokenizer, entrenamiento

### `auth_training_execution` — `training_execution`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Autorizar el primer entrenamiento real desde inicialización aleatoria, no antes del 1 de diciembre de 2026.
- **Responsable:** Propietario mediante decisión explícita e independiente.
- **Formato esperado:** Registro de evidencia F14 (owner_authorization) vinculado al contrato de ejecución F18 y a todas las evidencias previas.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.validate_operation_authorization, phase18_execution_contract.validate_execution_contract, phase17_integration.can_evidence_satisfy
- **Válida cuando:** Operación exacta training_execution y fecha/ventana >= 2026-12-01.; Todos los gates previos PASS con evidencias independientes vigentes.; Contrato F18 válido, execution_allowed=false y autorización no inferida.
- **Bloquea mientras falta:** entrenamiento, checkpoints, evaluación final

### `auth_final_evaluation` — `final_evaluation`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Autorizar el uso del GSM8K test (1319) únicamente para la evaluación final explícita.
- **Responsable:** Propietario mediante decisión explícita e independiente.
- **Formato esperado:** Registro de evidencia F14 (owner_authorization) con alcance exacto de evaluación final.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.validate_operation_authorization, phase13_launch_protocol.check_gsm8k_test_isolation
- **Válida cuando:** Operación exacta final_evaluation y alcance limitado al test aislado.; Uso prohibido para entrenamiento, tokenizer, vocabulario, hiperparámetros o selección de checkpoints.
- **Bloquea mientras falta:** evaluación final, publicación

### `auth_huggingface_publication` — `huggingface_publication`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Autorizar, si aplica, la publicación futura en AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.
- **Responsable:** Propietario mediante decisión explícita, independiente y separada.
- **Formato esperado:** Registro de evidencia F14 (publication_authorization) o owner_authorization con alcance de publicación.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.validate_operation_authorization
- **Válida cuando:** Autorización separada de entrenamiento/evaluación, vigente y no heredada.; Destino exacto y artefactos autorizados; sin publicación automática.
- **Bloquea mientras falta:** publicación de pesos/datos/checkpoints, despliegue

## Evidencias operativas pendientes

### `op_budget_approved`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Aprobar el presupuesto máximo, la moneda y el límite de gasto antes de adquirir/usar GPU.
- **Responsable:** Propietario (aprobación) con coste documentado y referencia de precio OnlineGPU.
- **Formato esperado:** Evidencia budget_approval F14 con importe, moneda, límite, coste estimado/documentado y referencia de precio del proveedor.
- **Validación:** phase14_evidence_registry.validate_budget_evidence, phase18_preparation.compute_cost_state, phase18_execution_contract.validate_execution_contract
- **Válida cuando:** Presupuesto y límite numéricos válidos, con límite <= presupuesto máximo.; Coste documentado dentro del límite y sin cargos recurrentes no autorizados.; No se exige pago ni depósito en F20.
- **Bloquea mientras falta:** adquisición/uso de GPU, entrenamiento

### `op_real_onlinegpu_price`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Confirmar el precio real y verificable de OnlineGPU, no una estimación simulada.
- **Responsable:** Proveedor OnlineGPU / propietario con referencia de precio observada.
- **Formato esperado:** Evidencia budget_approval F14 con confirmación explícita, referencia de precio del proveedor y fecha de observación.
- **Validación:** phase14_evidence_registry.validate_budget_evidence, phase20_activation_package._validate_price_evidence, phase18_preparation.compute_cost_state
- **Válida cuando:** Precio real confirmado por OnlineGPU con referencia y fecha verificables.; Coste numérico compatible con el presupuesto y el límite aprobados.; No se inventan precios ni se consulta la cuenta por este paquete.
- **Bloquea mientras falta:** adquisición/uso de GPU, entrenamiento

### `op_hardware_onlinegpu_identity`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Identificar el hardware real disponible en OnlineGPU y sus capacidades mínimas.
- **Responsable:** Proveedor OnlineGPU / propietario con evidencia de la instancia real.
- **Formato esperado:** Evidencia hardware_evidence F14 con clase MEASURED o PROVIDER_CONFIRMED y referencia de instancia.
- **Validación:** phase14_evidence_registry.validate_hardware_evidence(require_real_measurement=True), phase13_launch_protocol.evaluate_launch_gates
- **Válida cuando:** Proveedor exclusivo OnlineGPU y hardware real medido/confirmado.; Capacidades CUDA/BF16/VRAM/RAM/almacenamiento presentes y compatibles.
- **Bloquea mientras falta:** preflight real, entrenamiento

### `op_real_preflight`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Demostrar con medición real que CUDA, BF16, VRAM, RAM y almacenamiento cumplen el contrato.
- **Responsable:** Proveedor OnlineGPU / operador autorizado.
- **Formato esperado:** Evidencia preflight_real F14 con resultados reales y contexto operativo idéntico al hardware.
- **Validación:** phase14_evidence_registry.validate_hardware_evidence(require_real_measurement=True), phase13_launch_protocol.evaluate_launch_gates
- **Válida cuando:** Medición real (no simulada) de todos los campos requeridos.; Contexto operativo compatible con la evidencia de hardware y el contrato F18.
- **Bloquea mientras falta:** entrenamiento

### `op_persistent_volume_mount`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Verificar que /mnt/vol existe, está montado como volumen persistente y es accesible.
- **Responsable:** Operador del host autorizado.
- **Formato esperado:** Informe JSON de sonda del sistema: path, exists, is_dir, is_mount, is_symlink, free_bytes, verified, measured_at, provenance.
- **Validación:** phase18_portability.check_persistent_volume(require_mount=True), phase18_portability.assert_persistent_volume_ready(require_mount=True)
- **Válida cuando:** El path es un punto de montaje real, no un directorio vacío ni un symlink.; Espacio libre suficiente y acceso lectura/escritura/ejecución.
- **Bloquea mientras falta:** selección/creación de directorios de ejecución, checkpoints, entrenamiento

### `op_persistent_storage_integrity`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Verificar integridad y disponibilidad del almacenamiento persistente para checkpoints y recuperación.
- **Responsable:** Operador del host autorizado.
- **Formato esperado:** Informe de sonda de almacenamiento + manifiesto de integridad/checksums con procedencia.
- **Validación:** phase18_portability.check_persistent_volume, phase15_checkpoint_integrity.validate_checkpoint_manifest, phase15_recovery_protocol.plan_recovery
- **Válida cuando:** Volumen montado, escribible y con espacio suficiente.; Checksums/manifiesto verificables para recuperación futura.
- **Bloquea mientras falta:** checkpoints, recuperación, entrenamiento

### `op_corpus_build_verified`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Demostrar que el corpus autorizado fue construido y verificado con splits/procedencia válidos.
- **Responsable:** Operador autorizado tras la autorización independiente de corpus.
- **Formato esperado:** Evidencia corpus_integrity F14 con evidence_stage=executed_build_verified, hashes y procedencia.
- **Validación:** phase14_evidence_registry.validate_corpus_tokenizer_evidence, phase18_preparation.validate_split_separation, phase18_preparation.verify_storage_preconditions
- **Válida cuando:** Build ejecutado y verificado bajo autorización vigente.; Sin GSM8K test, sin solapamiento/duplicados y con hashes verificables.
- **Bloquea mientras falta:** tokenizer, entrenamiento

### `op_tokenizer_build_verified`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Demostrar que el tokenizer ByteBPE 8192 fue construido solo con train y verificado.
- **Responsable:** Operador autorizado tras la autorización independiente de tokenizer.
- **Formato esperado:** Evidencia tokenizer_integrity F14 con evidence_stage=executed_build_verified, hash y procedencia.
- **Validación:** phase14_evidence_registry.validate_corpus_tokenizer_evidence, phase13_launch_protocol.check_gsm8k_test_isolation
- **Válida cuando:** ByteBPE vocab 8192 exclusivamente train-only.; Sin GSM8K test y con hash/procedencia verificables.
- **Bloquea mientras falta:** entrenamiento

### `op_final_launch_approval`
- **Estado actual:** **MISSING**
- **Evidencia válida:** —
- **Propósito:** Aprobar el lanzamiento final dentro de la ventana permitida, después de verificar todos los gates.
- **Responsable:** Propietario mediante aprobación final independiente.
- **Formato esperado:** Evidencia final_launch_approval F14 con decisión explícita, alcance, fecha y vigencia.
- **Validación:** phase14_evidence_registry.validate_evidence_record, phase14_evidence_registry.validate_owner_authorization_evidence, phase13_launch_protocol.evaluate_launch_gates
- **Válida cuando:** Todos los gates previos PASS y ventana >= 2026-12-01.; Aprobación independiente, vigente y no inferida del hash/config.
- **Bloquea mientras falta:** inicio de entrenamiento, evaluación final, publicación

## Condiciones de ejecución
- Fecha mínima: **2026-12-01**.
- Proveedor permitido: **OnlineGPU** exclusivamente.
- Config canónica: `72777caa3c9ef8ee5e5c4b0ccbc4ba938a15ea8f3004a543e68ccfd07099a80e`.
- GSM8K test aislado: `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6` (1319 registros).
- Todas las autorizaciones son independientes, explícitas, vigentes, no revocadas y no heredadas.
- La aprobación final y el inicio del entrenamiento requieren autorización separada.

**`execution_allowed=false`** — ninguna ruta de este paquete inicia entrenamiento, construye datos, contacta OnlineGPU ni publica artefactos.
