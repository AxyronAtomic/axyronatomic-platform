# AXYRON ATOMIC PLATFORM

Plataforma SaaS comercial para acceso privado y de pago a **AXYRON ATOMIC 2**.

- **Nombre comercial:** AXYRON ATOMIC
- **Motor de evolución:** AXYRON ATOMIC — Autonomous Evolution Engine
- **Dominio oficial:** https://axyronatomic.com
- **Repositorio (código de plataforma):** `korzadi/axyronatomic-platform` (privado, independiente)
- **Modelo (repositorio independiente, no mezclado):** https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-2 (referencia; acceso/verificación técnica sujeta a permisos)

## Estado

Proyecto en construcción progresiva desde entorno de desarrollo VPS (sin despliegue). Ver [ROADMAP.md](./ROADMAP.md) y [docs/PHASE0_AUDIT.md](./docs/PHASE0_AUDIT.md).

## Rutas previstas

`/`, `/register`, `/login`, `/chat`, `/pricing`, `/account`, `/billing`, `/credits`, `/api`, `/admin`

## Principios

- Sin demo pública ni inferencia sin autenticación.
- Modelo y pesos fuera de este repositorio; inferencia GPU bajo demanda (planificada).
- Sin secretos en Git; usar `.env.example` como referencia.

## Documentación

[ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md) · [SECURITY.md](./SECURITY.md) · [DEPLOYMENT.md](./DEPLOYMENT.md) · [COSTS.md](./COSTS.md) · [DATABASE.md](./DATABASE.md) · [API.md](./API.md) · [GPU_PROVIDERS.md](./GPU_PROVIDERS.md) · [QVAPAY_INTEGRATION.md](./QVAPAY_INTEGRATION.md) · [TESTING.md](./TESTING.md) · [CHANGELOG.md](./CHANGELOG.md)
