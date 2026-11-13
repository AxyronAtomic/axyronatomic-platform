# AXYRON ATOMIC PLATFORM

Plataforma para desarrollar y operar el modelo **AXYRON ATOMIC — Autonomous Evolution Engine**.

- **Nombre oficial del modelo:** AXYRON ATOMIC — Autonomous Evolution Engine
- **ID técnico del repositorio de artefactos Hugging Face:** `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`
- **Dominio oficial:** https://axyronatomic.com
- **Repositorio GitHub:** `AxyronAtomic/axyronatomic-platform` (código de plataforma y motor nativo; no contiene los pesos grandes del modelo).
- **Organización Hugging Face:** `AxyronAtomic`
- **Repositorio de modelo:** https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine. Su privacidad, permisos, configuración y contenido deben verificarse antes de cualquier publicación; no se afirma que contenga pesos entrenados.

El VPS actual es temporal. La arquitectura debe permanecer portable y no depender permanentemente de sus rutas, puertos, IP ni filesystem.

## Estado

Proyecto en construcción progresiva desde entorno de desarrollo, sin despliegue de producción. Ver [ROADMAP.md](./ROADMAP.md) y [docs/PHASE0_AUDIT.md](./docs/PHASE0_AUDIT.md).

## Rutas previstas

`/`, `/register`, `/login`, `/chat`, `/pricing`, `/account`, `/billing`, `/credits`, `/api`, `/admin`

## Principios

- Sin demo pública ni inferencia sin autenticación.
- El código, entrenamiento, pruebas y motor evolutivo permanecen en GitHub; los pesos y artefactos liberados irán al repositorio Hugging Face oficial.
- No subir pesos ni publicar checkpoints antes de completar y auditar el modelo, terminar el entrenamiento/evaluación autorizados y aprobar expresamente la liberación.
- El entrenamiento GPU se prepara para **OnlineGPU**; no se inicia una instancia ni se incurre en gastos sin autorización explícita del propietario.
- Sin secretos en Git; usar `.env.example` como referencia.

## Documentación

[Auditoría y plan de portabilidad Cloud — Fase 9](./docs/PHASE9_CLOUD_PORTABILITY_AUDIT.md) · [Progreso detallado del AEE](./docs/model-native/AXYRON_AEE_PROGRESS_2026-11-10.md) · [Arquitectura AEE de 30 trabajadores](./docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md) · [Política de artefactos y publicación en Hugging Face](./docs/model-native/MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md) · [ARCHITECTURE.md](./ARCHITECTURE.md) · [ROADMAP.md](./ROADMAP.md) · [SECURITY.md](./SECURITY.md) · [DEPLOYMENT.md](./DEPLOYMENT.md) · [COSTS.md](./COSTS.md) · [DATABASE.md](./DATABASE.md) · [API.md](./API.md) · [GPU_PROVIDERS.md](./GPU_PROVIDERS.md) · [QVAPAY_INTEGRATION.md](./QVAPAY_INTEGRATION.md) · [TESTING.md](./TESTING.md) · [CHANGELOG.md](./CHANGELOG.md)

## Modelo fundacional nativo

La identidad del modelo es **AXYRON ATOMIC — Autonomous Evolution Engine**. El objetivo es inicialización aleatoria, arquitectura y tokenizer propios, y corpus con derechos aprobados. No se utilizará Qwen, DeepSeek ni ATOMIC 1.1 como base, profesor, corpus, destilación o inicialización. La implementación de entrenamiento vive en `training/native` y permanece separada del runtime SaaS. El AEE coordina los motores con aprobaciones humanas; ningún motor puede iniciar entrenamiento ni promover/cambiar pesos por sí solo.

## Entrenamiento

El primer entrenamiento real sigue bloqueado hasta verificar y aprobar el corpus, el manifiesto, el tokenizer, la configuración y el presupuesto. El proveedor GPU elegido es OnlineGPU. La selección final de GPU y tarifa debe verificarse en el catálogo/cuenta antes de autorizar la instancia. Consulta [GPU_PROVIDERS.md](./GPU_PROVIDERS.md) y [docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md](./docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md).
