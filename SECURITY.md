# SECURITY

## Controles implementados (parciales, dev)
- `.gitignore`/`.env.example`; sin secretos en repo (verificado en diffs).
- Auth: contraseñas hasheadas (bcryptjs), sesiones con token hash SHA-256 + expiración/revocación, rate limit básico de login por intentos fallidos.
- Autorización backend: `requireAuth`/`requireAdmin`; separación por `userId` en consultas de chat/billing.
- QvaPay webhook: requiere secreto, validación HMAC (timing-safe) e idempotencia básica; **no acreditar por redirect**.
- Créditos: ledger con idempotency keys, prevención de reserva insuficiente, liberación en fallo de integración de inferencia.
- Inferencia: **no conectada**; chat no simula respuestas del modelo; sin endpoint público de inferencia.

## Pendiente (obligatorio antes de producción)
- Verificación email, reset password, CSRF/cookies endurecidas según despliegue, rate limiting distribuido, validación Zod completa en todos endpoints, CORS restrictivo por entorno.
- Transacciones atómicas en Postgres/Neon, reconciliación de pagos, firma exacta QvaPay según docs oficiales.
- Auditoría de dependencias (`npm audit` reporta issues moderados en árbol de dev; evaluar fix sin romper compatibilidad), SAST/secret scanning en CI.
- Hardening admin, cifrado/gestión de secretos en proveedor, observabilidad sin PII/secrets.

## 2026-11-09 (aviso)
- Se compartieron credenciales QvaPay en conversación; **no se escribieron en archivos del repo ni se commitearon**. Recomendado: tratar esas credenciales como expuestas, **rotarlas** en QvaPay cuando sea posible, y cargarlas solo como secretos de entorno/gestor autorizado.

## Modal
- HF token para Modal debe vivir en Modal Secret `huggingface-secret` (referenciado por nombre). No incluir tokens en código, `.env` commiteado, ni GitHub.
