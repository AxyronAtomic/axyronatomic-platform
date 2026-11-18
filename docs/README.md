# Documentación vigente

Este directorio contiene la documentación operativa y técnica que debe mantenerse alineada con el código actual. Los informes de ejecución puntuales, snapshots de progreso y diseños sustituidos se eliminan cuando dejan de aportar instrucciones o evidencia necesaria.

## Fuente de verdad del proyecto

- [Estado global y evidencias](./PROJECT_PROGRESS.md)
- [Plan maestro de producción](./PRODUCTION_MASTER_PLAN.md)
- [Gates de producción y autorizaciones](./PRODUCTION_GATES.md)
- [Arquitectura integral](../ARCHITECTURE.md)
- [Hoja de ruta](../ROADMAP.md)

## Ingeniería y operaciones

- [Arquitectura AEE de 30 workers](./model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md)
- [Runbook de entrenamiento GPU.ai](./gpu-training-prep/GPU_TRAINING_RUNBOOK.md)
- [Auditoría ByteBPE](./gpu-training-prep/TOKENIZER_AUDIT.md)
- [Operaciones](./OPERATIONS.md)
- [Seguridad](./security/THREAT_MODEL.md)
- [Respuesta a incidentes](./security/INCIDENT_RESPONSE.md)
- [Migración, backup y restore](./infrastructure/MIGRATION_BACKUP_RESTORE_RUNBOOK.md)

## Arquitectura y decisiones

- [ADRs](./architecture/)
- [Contratos de infraestructura](./ops-evidence/INFRA_CONTRACTS.md)
- [Contratos AEE](./architecture/aee-capability-contracts.md)

## Reglas documentales

- El código, configuración, tests, manifiestos y resultados de CI son la fuente para describir el comportamiento actual.
- Cada cifra debe indicar archivo, commit, ejecución o manifiesto que la respalda.
- Separar estado implementado, validado localmente, validado externamente y producción.
- No mantener dashboards duplicados ni snapshots históricos de progreso como si fueran estado actual.
- Preservar decisiones de propietario, licencias, procedencia, ADRs y evidencia legal/operativa necesaria.
- No documentar como disponible una integración que solo tenga scaffolding, mocks o diseño.
