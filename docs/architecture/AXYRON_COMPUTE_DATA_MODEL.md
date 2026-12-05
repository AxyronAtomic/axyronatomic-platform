# AXYRON COMPUTE — Modelo de datos objetivo

**Estado:** propuesta lógica para revisión; no es un esquema SQL ni una migración ejecutada.  
**Ámbito:** AXYRON ATOMIC Platform.

Este documento describe entidades y relaciones necesarias. Los nombres son identificadores conceptuales; antes de crear migraciones se deben contrastar con los esquemas PostgreSQL y SQLite actuales, las convenciones Drizzle y los mecanismos de auditoría existentes.

## Entidades principales

| Entidad | Propósito | Campos/controles conceptuales |
|---|---|---|
| compute_nodes | Registro de nodos | id, owner_id, node_class, status, trust_tier, created_at, revoked_at |
| compute_node_devices | Identidad de instalación/dispositivo | node_id, public_key_id, credential_version, expires_at, revoked_at, last_seen_at |
| compute_node_consents | Evidencia de consentimiento | owner_id, node_id, policy_version, scopes, accepted_at, withdrawn_at |
| compute_node_capabilities | Perfil de hardware/runtime | node_id, gpu_vendor/model, vram_bytes, cpu, ram_bytes, os, drivers, runtime_versions, observed_at |
| compute_node_policies | Límites locales reportados y aceptados | node_id, gpu_limit, temperature_limit, schedule, bandwidth_limit, policy_version |
| compute_node_heartbeats | Disponibilidad y salud | node_id, session_id, observed_at, load, health, agent_version |
| compute_models | Catálogo de modelos | model_id, version, artifact_hash, size_bytes, license_id, runtime, capabilities, context_limit, status |
| compute_model_approvals | Evidencia de revisión | model_id, reviewer_id, license_evidence, commercial_use_allowed, reviewed_at, decision |
| compute_jobs | Cola aislada de inferencia distribuida | job_id, owner_id, model_id/version, state, priority, request_hash, idempotency_key, lease_token, expires_at |
| compute_job_attempts | Intentos y asignaciones | job_id, node_id, attempt_no, assigned_at, started_at, ended_at, outcome, measured_usage |
| compute_usage_reservations | Reserva de cuota Free | owner_id, job_id, policy_snapshot, reserved_units, state, idempotency_key |
| compute_usage_receipts | Consumo liquidado | job_id, model_id, input/output units, weighted_units, measured_at, verifier |
| compute_quota_policies | Políticas por plan/modelo | plan_id, model_id, daily_limit, monthly_limit, concurrency_limit, per_minute_limit, effective_at |
| compute_quota_buckets | Contadores por ventana | owner_id, plan_id, model_id, window_start/end, used, reserved, policy_version |
| compute_credit_accounts | Cuenta de recompensas | owner_id, available, pending, version |
| compute_credit_entries | Ledger append-only de recompensas | account_id, event_id, amount, state, reason, job_id, idempotency_key, created_at |
| compute_trust_events | Evidencia de confianza/abuso | node_id, event_type, severity, evidence_ref, created_at |
| compute_admin_audit | Auditoría administrativa | actor_id, action, target_type/id, reason, redacted_diff, created_at |

## Invariantes de integridad

1. Las credenciales de dispositivo son revocables y versionadas; el secreto privado permanece en el dispositivo.
2. El consentimiento vigente debe existir antes de activar el nodo y puede retirarse sin intervención del administrador.
3. Un nodo revocado no puede aceptar nuevas asignaciones ni renovar leases.
4. Un modelo solo es elegible si su versión exacta está aprobada y el hash del artefacto coincide.
5. Cada job tiene una clave de idempotencia única dentro del ámbito de usuario y una política de reintento acotada.
6. Los leases usan tokens de fencing para impedir que un worker antiguo liquide un intento reemplazado.
7. Una reserva se liquida, libera o queda en reconciliación; nunca puede asentarse dos veces.
8. Los buckets no permiten que used + reserved exceda el límite vigente.
9. Los créditos de cómputo se contabilizan en un ledger separado, con eventos idempotentes y trazables.
10. Las recompensas no se emiten por uptime aislado ni por métricas autodeclaradas sin validación.
11. Los eventos de auditoría no contienen prompts, claves, tokens de acceso ni secretos.
12. La política de retención de prompts/resultados se minimiza y debe ser explícita por clase de confianza.

## Índices y restricciones a diseñar

- Unicidad de identidad de dispositivo y de claves idempotentes dentro del ámbito correcto.
- Índices para nodos elegibles por estado, clase, confianza y último heartbeat.
- Índices para jobs por estado, prioridad, expiración y modelo.
- Unicidad de intento activo por job y fencing token monotónico.
- Índices de reservas por usuario/ventana/estado y de ledger por cuenta/fecha.
- Restricciones CHECK para estados, cantidades no negativas y rangos temporales válidos.
- Claves foráneas y borrado lógico/revocación para preservar auditoría.

## Separación de dominios

- `compute_jobs` no reemplaza ni comparte la cola heredada `gpu_jobs`.
- `compute_credit_entries` no reemplaza ni escribe en el ledger comercial NanoGPT.
- Las cuotas Free son consumo de servicio, no créditos monetarios.
- BYOK conserva su propio aislamiento de credenciales y no obtiene permiso para usar nodos compartidos.
- La identidad de usuario/planes se integra mediante referencias a entidades existentes, sin duplicar usuarios o suscripciones.

## Antes de migrar

Se debe producir un mapeo de nombres contra los esquemas reales, definir compatibilidad PostgreSQL/SQLite, orden de migraciones, índices concurrentes, estrategia de backfill, retención y rollback. Ninguna tabla de esta propuesta existe por el solo hecho de estar documentada.
