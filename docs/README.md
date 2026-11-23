# Índice de documentación

Documentación vigente de la plataforma. El modelo nativo, su runtime, corpus, tokenizer, entrenamiento y checkpoints permanecen en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

## Estado y planificación

- [Estado y progreso](./PROJECT_PROGRESS.md)
- [Roadmap](../ROADMAP.md)
- [Plan maestro](./PRODUCTION_MASTER_PLAN.md)
- [Gates de producción](./PRODUCTION_GATES.md)
- [Arquitectura integral](../ARCHITECTURE.md)

## Plataforma

- [API](../API.md)
- [Base de datos](../DATABASE.md)
- [Testing](../TESTING.md)
- [Despliegue](../DEPLOYMENT.md)
- [Operaciones](./OPERATIONS.md)
- [Seguridad](../SECURITY.md)

## Subsistemas

- [AEE — orquestación central](./aee/AEE_CENTRAL_ORCHESTRATION_ENGINE.md)
- [AEE — arquitectura](./aee/AEE_AUTONOMOUS_EVOLUTION_ENGINE.md)
- [AEE — readiness](./aee/PRODUCTION_READINESS_AEE.md)
- [GPU Bridge](./GPU_BRIDGE.md)
- [ADRs](./architecture/)
- [Runbook de backup/restore](./infrastructure/MIGRATION_BACKUP_RESTORE_RUNBOOK.md)
- [Checklist de staging](./ops/STAGING_READINESS_CHECKLIST.md)
- [Respuesta a incidentes](./security/INCIDENT_RESPONSE.md)
- [Threat model](./security/THREAT_MODEL.md)

## Reglas documentales

- El código es la fuente de verdad de comportamiento.
- Los ADRs conservan decisiones arquitectónicas y su contexto.
- La evidencia de pruebas se conserva mientras siga siendo válida y trazable.
- Los documentos operativos deben describir el estado vigente, no planes de proveedores o presupuestos ya descartados.
- No incluir secretos, datos privados ni artefactos del modelo nativo.
