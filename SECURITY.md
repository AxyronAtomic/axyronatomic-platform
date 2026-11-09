# SECURITY

## Estado
Documento vivo (FASE 0). Controles **planificados/pendientes** hasta implementación y pruebas.

## Reglas obligatorias
- No secretos en repo: usar `.env.example`; `.gitignore` bloquea `.env*` (excepto ejemplo), llaves, credenciales.
- No exponer credenciales de proveedores GPU, pesos del modelo ni datos de usuarios.
- Inferencia solo para usuarios **autenticados y autorizados**; sin demo pública.
- Validación de entradas, control de permisos en backend, rate limiting, protección contra fuerza bruta.
- Webhooks de pago: verificar autenticidad/firma según docs oficiales; **idempotencia**; nunca acreditar solo por redirección.
- Créditos: ledger transaccional/inmutable, sin saldos negativos, sin dobles acreditaciones; reserva antes de inferencia y liquidación segura.
- Admin: autorización estricta + auditoría.
- Dependencias actualizadas y revisión de vulnerabilidades antes de marcar fases completas.

## Incidentes / secretos detectados
- Si se detecta un secreto en staging local, **no hacer push**; rotar/remediar fuera del repo y limpiar historial solo si ya se publicó (con autorización).
