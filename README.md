# AXYRON ATOMIC PLATFORM

Plataforma SaaS comercial para acceso privado y de pago a **AXYRON ATOMIC 2**.

- **Nombre comercial:** AXYRON ATOMIC
- **Motor de evolución:** AXYRON ATOMIC — Autonomous Evolution Engine
- **Dominio oficial:** https://axyronatomic.com
- **Repositorio GitHub (código de plataforma y motor nativo):** `korzadi/axyronatomic-platform` (privado; no contiene los pesos grandes del modelo).
- **Organización Hugging Face:** `AxyronAtomic`
- **Repositorio de modelo previsto:** `AxyronAtomic/AXYRON-ATOMIC-2` — https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-2 (destino canónico; no afirmar creado, cargado ni publicado hasta verificarlo).

## Estado

Proyecto en construcción progresiva desde entorno de desarrollo VPS (sin despliegue). Ver [ROADMAP.md](./ROADMAP.md) y [docs/PHASE0_AUDIT.md](./docs/PHASE0_AUDIT.md).

## Rutas previstas

`/`, `/register`, `/login`, `/chat`, `/pricing`, `/account`, `/billing`, `/credits`, `/api`, `/admin`

## Principios

- Sin demo pública ni inferencia sin autenticación.
- El código, entrenamiento, pruebas y motor evolutivo permanecen en GitHub; los pesos y artefactos de las versiones liberadas irán al repositorio Hugging Face `AxyronAtomic/AXYRON-ATOMIC-2`.
- No subir pesos ni publicar checkpoints antes de completar y auditar el modelo, terminar el entrenamiento/evaluación autorizados y aprobar expresamente la liberación.
- Inferencia GPU bajo demanda (planificada).
- Sin secretos en Git; usar `.env.example` como referencia.

## Documentación

[Política de artefactos y publicación en Hugging Face](./docs/model-native/MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md) · [ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md) · [SECURITY.md](./SECURITY.md) · [DEPLOYMENT.md](./DEPLOYMENT.md) · [COSTS.md](./COSTS.md) · [DATABASE.md](./DATABASE.md) · [API.md](./API.md) · [GPU_PROVIDERS.md](./GPU_PROVIDERS.md) · [QVAPAY_INTEGRATION.md](./QVAPAY_INTEGRATION.md) · [TESTING.md](./TESTING.md) · [CHANGELOG.md](./CHANGELOG.md)
