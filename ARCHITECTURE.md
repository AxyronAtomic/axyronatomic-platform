# ARCHITECTURE — AXYRON ATOMIC PLATFORM (borrador vivo, FASE 0/1)

**Estado:** planificación inicial. Ningún proveedor/servicio se considera contratado. Precios/compatibilidad deben verificarse con documentación oficial actual antes de implementar/integrar.

## Objetivo
SaaS comercial (dominio oficial `https://axyronatomic.com`) con acceso **privado y autenticado** a AXYRON ATOMIC 2, suscripciones/créditos, facturación (QvaPay candidato) y **ejecución GPU bajo demanda** (sin GPU permanente).

## Principios
- Frontend, backend, DB, auth, pagos, créditos, admin e inferencia como módulos separados.
- Modelo AXYRON ATOMIC 2 en repositorio/almacenamiento independiente; **nunca** mezclar pesos/código de modelo con este repo.
- Sin endpoints públicos de inferencia; toda inferencia requiere usuario autenticado/autorizado y créditos.
- GPU efímera: iniciar trabajo → ejecutar → registrar consumo → liquidar créditos → liberar recursos.

## Candidatos tecnológicos (a evaluar)
| Área | Candidato | Estado |
|------|-----------|--------|
| Repo/CI | GitHub (privado) | En uso para código plataforma (autorizado) |
| Frontend | Cloudflare Pages | Candidato, no contratado |
| API/edge | Cloudflare Workers | Candidato, no contratado |
| Async | Cloudflare Queues | Candidato, no contratado |
| DB | Neon PostgreSQL | Candidato, no contratado |
| Modelo privado | Hugging Face (repo privado) | Referencia HF `Korzadi/AXYRON-ATOMIC-2` (acceso no verificado desde VPS: 401) |
| GPU serverless | RunPod Serverless, Modal u otros | Candidatos, no contratados; selección solo si cumple requisitos técnicos y presupuesto |
| Pagos | QvaPay | Candidato inicial; verificar docs oficiales, webhooks, firma, idempotencia; renovaciones automáticas no asumidas |

## Rutas previstas
`/` `/register` `/login` `/chat` `/pricing` `/account` `/billing` `/credits` `/api` `/admin`

## Módulos planificados (pendientes de implementación)
1. **Web app** (UI, auth flows, chat, cuenta, billing UI)
2. **API** (auth, usuarios, planes, créditos/ledger, facturas, chat/jobs, admin)
3. **DB + migraciones** (transaccional, ledger inmutable de créditos)
4. **Pagos/QvaPay** (facturas, webhooks verificados, idempotencia, reconciliación; sin acreditar solo por redirect)
5. **Orquestador GPU** (auth+créditos → estimar → seleccionar proveedor compatible → reservar → job → resultado → liquidar → liberar; límites presupuesto/cancelación)
6. **Integración inferencia privada** (adaptador a endpoint autorizado; sin exponer credenciales/pesos)
7. **Admin/auditoría** (RBAC estricto, logs sin secretos)

## Decisiones abiertas (FASE 1)
- Stack concreto (p. ej. Workers+Hono/TS vs. alternativa) compatible con despliegue futuro y pruebas locales.
- Estrategia de sesiones/tokens, email provider, esquema de ledger y reservas de créditos.
- Verificación técnica real de AXYRON ATOMIC 2 (requiere acceso autorizado).
