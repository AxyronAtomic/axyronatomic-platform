# SECURITY

## GPU Bridge (resumen Phase 5)
- **PROBADO LOCALMENTE (mocks/dev):** RBAC admin; auth worker por token hasheado con expiración/revocación; authz por worker+job+acción+TTL; protocolo v1 con IDs/timestamps/acciones permitidas (`job.cancel` incluido); idempotencia durable con hash canónico de payload, `Idempotency-Key` validado contra `requestId`, replay de respuesta original, conflicto por payload distinto, leases de processing y limpieza de completados expirados; HTTPS obligatorio (localhost dev explícito) y redirects bloqueados en cliente.
- **NO VALIDADO EN SERVICIO REAL:** TLS/deploy real, DB productiva distribuida, replay/idempotency multi-instancia, KMS/rotación operativa, object storage cloud, Colab/GPU autorizado.
- Nunca loggear/imprimir tokens, `.env`, headers secretos o payloads sensibles. VPS actual es temporal.
