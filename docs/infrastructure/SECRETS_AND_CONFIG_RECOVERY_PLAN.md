# Plan de Recuperación de Secretos y Configuraciones (sin exposición)

**Estado:** `PREPARADO (documentado)` — no se imprimen ni versionan valores secretos. No se rotan credenciales activas sin autorización.

## 1. Inventario de ubicaciones sensibles (nombres/rutas)
| Ubicación | Tipo | Contenido esperado (nombres/propósito) | Consumidor |
|---|---|---|---|
| `.env` (raíz repo, ignorado por Git) | Secretos/config app | claves detectadas por nombre: `ALLOW_PAID_GPU_EXECUTION,QVPAY_*` (p.ej. `QVPAY_API_BASE,QVPAY_LIGHTNING_ADDRESS,QVPAY_LIGHTNING_LNURL,QVPAY_USER_TOKEN,QVPAY_WEBHOOK_SECRET`) y otras variables de entorno si existen | scripts/app local (según uso) |
| `/etc/axyron-atomic/api.env` (host, root:root 600) | Secretos/config servicio | `APP_ENV,NODE_ENV,PORT,APP_BASE_URL,CORS_ORIGIN,TRUST_PROXY_HEADERS,DB_DRIVER,DATABASE_URL,PG_POOL_MAX,PG_CONNECT_TIMEOUT_MS,PG_IDLE_TIMEOUT_MS,SESSION_SECRET,JWT_SECRET,PASSWORD_RESET_TOKEN_TTL_MINUTES,EMAIL_VERIFICATION_TOKEN_TTL_HOURS,ALLOW_PAID_GPU_EXECUTION,AEE_WORKER_CATALOG_SYNC_ENABLED,AEE_WORKER_MAINTENANCE_ENABLED,RATE_LIMIT_WINDOW_SECONDS,RATE_LIMIT_MAX_REQUESTS` | `axyron-atomic-api.service` (systemd) |
| `/etc/cloudflared/token` (host, root 600) | Secreto túnel | token Cloudflare Tunnel | `cloudflared.service` |
| Cluster PostgreSQL (`/var/lib/postgresql/16/main`, roles `postgres`,`axyron_test`, etc.) | Credenciales/roles/permisos DB | hashes/definiciones de roles, permisos, posibles `pg_hba`/configs | servicios DB y clientes autorizados |
| Dumps `pg_dumpall --globals-only` / configs | Sensible | puede contener hashes de roles | backup local (no Git) |
| Claves SSH/ACME/certs host | Secretos/PKI | acceso SSH, certificados TLS (nginx/certbot) | host/edge |

> **Nota:** valores no inspeccionados/registrados en documentación. Cualquier export debe redactarse o cifrarse.

## 2. Principios
- Nunca imprimir, loggear, commitear o compartir secretos en chat/repos/artefactos no cifrados.
- No solicitar al propietario pegar contraseñas en chat; usar canal seguro/custodia aprobada.
- Mínimo privilegio y separación: secretos de prod ≠ dev/test.
- Rotación solo con autorización, plan de cambio coordinado y verificación post-rotación.

## 3. Cifrado y custodia (preparado, destino no seleccionado sin autorización)
- **En reposo:** cifrado fuerte (ej. age/GPG con claves de recuperación controladas por propietario, o archivo cifrado AES-256-GCM) para bundles de secretos/configs redacted+secretos separados; almacenar en ubicación externa autorizada con acceso restringido.
- **En tránsito:** solo canales autenticados/cifrados; evitar adjuntos sin cifrar.
- **Estructura recomendada:** `secrets/` (cifrado, fuera Git) con `manifest.sha256`, fecha, origen, alcance, responsable; plantillas no sensibles (`*.example`) en repo.
- **No usar el mismo VPS** como "copia externa" válida.

## 4. Recuperación
1. Identificar conjunto mínimo de secretos por servicio (API, DB, túnel, pagos, DNS/TLS, backups).
2. Recuperar desde custodia cifrada autorizada al entorno aislado/destino (permisos 600/700, propietario correcto).
3. Validar conectividad/config en aislamiento (sin exponer a Internet) y smoke tests.
4. Registrar evidencia sin valores (nombres presentes, checksums de bundles cifrados, fecha, resultado).

## 5. Rotación (solo autorizada)
- Pre: inventario dependencias, ventana, rollback (secretos previos en custodia cifrada).
- Ejecutar: generar nuevos secretos, actualizar store/config/servicios dependientes en orden seguro.
- Post: invalidar antiguos, verificar auth/sesiones/webhooks/DB, auditar accesos.

## 6. Brechas actuales
- No existe copia externa cifrada verificable registrada en esta auditoría.
- `globals.sql` y dumps pueden contener material sensible — mantener fuera de Git y cifrados.
- Requiere decisión del propietario sobre mecanismo de custodia (password manager/vault/HSM/archivo age+llave offline) y ubicación externa $0/aprobada.
