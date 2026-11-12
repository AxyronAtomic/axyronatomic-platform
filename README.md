# AXYRON ATOMIC PLATFORM

Plataforma para desarrollar y operar el modelo **AXYRON ATOMIC — Autonomous Evolution Engine**.

- **Nombre oficial y nombre del modelo:** AXYRON ATOMIC — Autonomous Evolution Engine
- **ID técnico del repositorio de artefactos Hugging Face (no es el nombre del modelo):** `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`
- **Dominio oficial:** https://axyronatomic.com
- **Repositorio GitHub (código de plataforma y motor nativo):** `korzadi/axyronatomic-platform` (privado; no contiene los pesos grandes del modelo).
- **Organización Hugging Face:** `AxyronAtomic`
- **Repositorio de modelo creado por el propietario:** `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine` — https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine. Su privacidad, permisos, configuración y contenido aún no se han verificado independientemente; no se afirma que contenga pesos ni una versión publicada.

- El VPS actual es temporal; la arquitectura debe permanecer portable y no depender permanentemente de sus rutas, puertos, IP ni filesystem.

## Estado

Proyecto en construcción progresiva desde entorno de desarrollo VPS (sin despliegue). Ver [ROADMAP.md](./ROADMAP.md) y [docs/PHASE0_AUDIT.md](./docs/PHASE0_AUDIT.md).

## Rutas previstas

`/`, `/register`, `/login`, `/chat`, `/pricing`, `/account`, `/billing`, `/credits`, `/api`, `/admin`

## Principios

- Sin demo pública ni inferencia sin autenticación.
- El código, entrenamiento, pruebas y motor evolutivo permanecen en GitHub; los pesos y artefactos de las versiones liberadas del modelo **AXYRON ATOMIC — Autonomous Evolution Engine** irán al repositorio Hugging Face `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`.
- No subir pesos ni publicar checkpoints antes de completar y auditar el modelo, terminar el entrenamiento/evaluación autorizados y aprobar expresamente la liberación.
- Inferencia GPU bajo demanda (planificada).
- Sin secretos en Git; usar `.env.example` como referencia.

## Documentación

[Auditoría y plan de portabilidad Cloud — Fase 9](./docs/PHASE9_CLOUD_PORTABILITY_AUDIT.md) · [Progreso detallado del AEE (2026-11-10)](./docs/model-native/AXYRON_AEE_PROGRESS_2026-11-10.md) · [Arquitectura AEE de 30 trabajadores](./docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md) · [Política de artefactos y publicación en Hugging Face](./docs/model-native/MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md) · [ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md) · [SECURITY.md](./SECURITY.md) · [DEPLOYMENT.md](./DEPLOYMENT.md) · [COSTS.md](./COSTS.md) · [DATABASE.md](./DATABASE.md) · [API.md](./API.md) · [GPU_PROVIDERS.md](./GPU_PROVIDERS.md) · [QVAPAY_INTEGRATION.md](./QVAPAY_INTEGRATION.md) · [TESTING.md](./TESTING.md) · [CHANGELOG.md](./CHANGELOG.md)

## Fase 11 — modelo nativo

Informe de ejecución M0–M10, arquitectura, AEE gobernado, cálculos 10B, pruebas y bloqueos: [PHASE11_EXECUTION_REPORT_2026-11-10.md](./docs/model-native/PHASE11_EXECUTION_REPORT_2026-11-10.md). El modelo sigue sin entrenar; no se han iniciado GPU/Colab ni publicado pesos.

