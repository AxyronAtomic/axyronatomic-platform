# FASE 14 — Paquete de aprobación del propietario (independiente, explícito, revocable)

Generado: 2026-11-13T22:59:55+00:00 (plantillas; **no** completado, firmado ni registrado por el propietario).
- `execution_allowed`: **false**. `approvals_recorded`: **false**.
- Cada operación requiere aprobación independiente, explícita y revocable, limitada a su alcance. **No heredar** autorizaciones entre operaciones. No convertir aprobaciones técnicas en autorización del propietario.

## Solicitudes de aprobación (pendientes de decisión del propietario)
### 1. Adquisición y utilización de GPU (GPU.ai exclusivamente; gasto hasta fondos disponibles, sin tope acumulado fijo)
- Operación: `gpu_acquisition_use`
- Estado: **PENDING_OWNER_DECISION**
- Alcance (plantilla): Contratar/usar instancia GPU, sin ejecución automática de entrenamiento; sujeto a presupuesto/precio real confirmados.
- Independiente: True | Revocable: True | Heredable: False
- Campos requeridos si el propietario aprueba: authorization_id, issued_at, expires_at_optional, scope_exact, reference, revocation_or_validity

### 2. Incorporación de fuentes y construcción del corpus
- Operación: `source_incorporation_corpus_build`
- Estado: **PENDING_OWNER_DECISION**
- Alcance (plantilla): Construcción autorizada del corpus desde alcances ya autorizados para incorporación (CISA KEV, GSM8K train); GSM8K test aislado.
- Independiente: True | Revocable: True | Heredable: False
- Campos requeridos si el propietario aprueba: authorization_id, issued_at, expires_at_optional, scope_exact, reference, revocation_or_validity

### 3. Construcción del tokenizer
- Operación: `tokenizer_build`
- Estado: **PENDING_OWNER_DECISION**
- Alcance (plantilla): ByteBPE vocab 8192 exclusivamente con datos de entrenamiento autorizados; sin GSM8K test.
- Independiente: True | Revocable: True | Heredable: False
- Campos requeridos si el propietario aprueba: authorization_id, issued_at, expires_at_optional, scope_exact, reference, revocation_or_validity

### 4. Ejecución del entrenamiento real
- Operación: `training_execution`
- Estado: **PENDING_OWNER_DECISION**
- Alcance (plantilla): Primer entrenamiento real desde inicialización aleatoria, arquitectura canónica, no antes de 2026-12-01, con gates/preflight/hardware real verificados.
- Independiente: True | Revocable: True | Heredable: False
- Campos requeridos si el propietario aprueba: authorization_id, issued_at, expires_at_optional, scope_exact, reference, revocation_or_validity

### 5. Evaluación final
- Operación: `final_evaluation`
- Estado: **PENDING_OWNER_DECISION**
- Alcance (plantilla): Evaluación final autorizada; GSM8K test (1319) utilizable solo aquí si se autoriza explícitamente.
- Independiente: True | Revocable: True | Heredable: False
- Campos requeridos si el propietario aprueba: authorization_id, issued_at, expires_at_optional, scope_exact, reference, revocation_or_validity

### 6. Publicación en Hugging Face
- Operación: `huggingface_publication`
- Estado: **PENDING_OWNER_DECISION**
- Alcance (plantilla): Publicación futura solo en AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE con comprobaciones privacidad/integridad/licencia; autorización independiente.
- Independiente: True | Revocable: True | Heredable: False
- Campos requeridos si el propietario aprueba: authorization_id, issued_at, expires_at_optional, scope_exact, reference, revocation_or_validity

## Condiciones
- GPU.ai es el único proveedor GPU permitido. No existe un límite acumulado fijo de gasto; verificar fondos disponibles y cargos reales antes de provisionar. GSM8K test (1319) aislado, solo evaluación final expresamente autorizada.
- Publicación futura solo en `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` con autorización independiente y comprobaciones de privacidad/integridad/licencia.
- Registrar aprobación/rechazo únicamente mediante evidencia explícita del propietario cuando corresponda; no se activa ninguna operación automáticamente.
