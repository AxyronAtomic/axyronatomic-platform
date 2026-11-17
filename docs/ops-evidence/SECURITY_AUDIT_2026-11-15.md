# AXYRON ATOMIC — Auditoría de seguridad operativa (evidencia 2026-11-15)

**Alcance:** host/VPS, servicios expuestos, nginx/cloudflare/TLS, Docker, SSH/firewall, permisos/secretos observables, APIs/auth/endpoints, aislamiento. **No** se exponen valores de secretos.

## Hallazgos

### Crítico/Alto
- **SSH endurecimiento insuficiente:** `sshd -T` muestra `PermitRootLogin yes`, `PasswordAuthentication yes`, `X11Forwarding yes`, `MaxAuthTries 6`. Riesgo de fuerza bruta/compromiso de credenciales y superficie innecesaria. *Acción:* aplicar drop-in `infra/sshd/99-axyron-hardening.conf.example` solo tras validar acceso por llave y consola; `sshd -t` y recarga controlada.
- **Nginx ejecutando como usuario no estándar (`korzadi`) y config de sitio con hardening incompleto:** falta headers de seguridad uniformes/CSP ajustada, proxy API/routing no alineado al despliegue plataforma, exposición depende de contenedor legacy en 8070. *Acción:* migrar a `www-data`/usuario dedicado mínimo privilegio cuando sea viable, aplicar `infra/nginx/axyron-security-headers.conf` y referencia endurecida en ventana de cambio con rollback.
- **Redis sin autenticación ni modo protegido:** `protected-mode no`, `requirepass` vacío, AOF off. Aunque sin publicación en host, está en red Docker compartida con otros contenedores del stack legacy; riesgo ante compromiso lateral. *Acción:* instancia dedicada/config endurecida (`infra/redis/redis.hardening.conf.example`), auth vía secreto, persistencia adecuada, restart coordinado.

### Medio
- **Secretos/permisos:** `.env` raíz `root:root 600` contiene secretos (p.ej. QvaPay) en workspace; gestión no centralizada/KMS. `data/dev.sqlite` y directorio `data/` con permisos laxos observados. Claves privadas presentes en `/root/.ssh` (operativas del sistema). *Acción:* mover secretos a `/etc/axyron-atomic/*.env` 600 root/servicio, rotar credenciales expuestas/antiguas, limpiar artefactos innecesarios, revisar `.gitignore` (ya cubre `.env`).
- **API sin aislamiento de ejecución completo:** proceso API no gestionado por systemd ni contenedor dedicado endurecido, runtime en modo SQLite dev; configuración de producción (proxy trust/CORS/secret strength) no garantizada en proceso vivo. *Acción:* desplegar con unidad `infra/systemd/axyron-atomic-api.service` + env validado, modo Postgres prod, reverse proxy de confianza.
- **Superficie administrativa:** endpoints admin existen y requieren auth/roles en código, pero sin WAF/rate-limit distribuido externo verificado ni MFA; depende de correcta configuración de origen/proxy/Cloudflare.

### Bajo / Informativo
- **Docker:** daemon con `seccomp/apparmor/cgroupns`, logging limitado, sandbox Docker TLS separado presente. Contenedores legacy y de plataforma conviven; revisar imágenes/orígenes y actualizaciones.
- **TLS/Cloudflare:** Certbot/nginx TLS activo para dominios configurados; Cloudflare delante en respuestas públicas. Validar modo SSL estricto, protección de origen (solo Cloudflare/allowlist) y reglas WAF según plan.
- **PostgreSQL:** contenedor plataforma accesible solo en loopback host (`127.0.0.1:54329`), `ssl off` interno (aceptable local), credenciales de app gestionadas por runtime; mantener mínimo privilegio y backups cifrados fuera del host cuando aplique.
- **Dependencias/suministro:** `npm audit`/SAST/secret scanning CI no evidenciados en VPS; `node_modules` presentes. Ejecutar escaneos en pipeline.

## Estado de correcciones
- **Aplicado:** evidencia y runbook, scripts de verificación, timers de backup/healthcheck instalados, plantillas de hardening (SSH/nginx/Redis/systemd) y headers de referencia creadas. Sin exposición de secretos.
- **Pendiente (requiere ventana/autorización):** hardening SSH/nginx/Redis en vivo, migración y aseguramiento del runtime API/DB/frontend, rotación/centralización de secretos, observabilidad y controles perimetrales completos, validación e2e.
