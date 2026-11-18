# AXYRON ATOMIC — Autonomous Evolution Engine

Plataforma propietaria de IA que integra modelo fundacional propio, AEE, aplicación web/SaaS, backend, infraestructura, seguridad y servicios comerciales.

## Identidad y repositorio

- **Proyecto:** AXYRON ATOMIC — Autonomous Evolution Engine
- **Modelo:** AXYRON ATOMIC v1.0 APEX AEE
- **Repositorio:** https://github.com/AxyronAtomic/axyronatomic-platform
- **Rama de trabajo:** `master`
- **Dominio:** https://axyronatomic.com
- **Destino privado de artefactos:** https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

## Alcance del producto

1. Modelo nativo propio, inicializado aleatoriamente y entrenado desde cero.
2. AEE: diez motores especializados existentes y arquitectura de treinta workers.
3. Web/SaaS, cuentas, autenticación, chat, historial y administración.
4. Backend/API, persistencia, PostgreSQL y almacenamiento de artefactos.
5. Entrenamiento, inferencia, GPU Bridge y recuperación de checkpoints.
6. Seguridad, privacidad, aislamiento, permisos, auditoría y gobernanza.
7. Cobros por créditos, QvaPay, facturación y API. El código de suscripciones se conserva, pero no se activan renovaciones recurrentes en la versión actual.
8. Propiedad intelectual, licencias, despliegue, operaciones y escalabilidad.

## Decisiones vigentes

- Desarrollar sobre el repositorio oficial y la rama `master`; no crear repositorios alternativos ni duplicar componentes.
- El modelo se construye desde cero. No usar modelos base preentrenados, Qwen, LoRA ni pesos de terceros.
- GPU.ai es el único proveedor GPU autorizado para el primer entrenamiento. El gasto total máximo autorizado es **USD 25**; no provisionar ni gastar si no se puede controlar razonablemente ese límite.
- Entrenamiento, evaluación y publicación requieren autorizaciones independientes.
- El repositorio Hugging Face canónico debe permanecer **privado**. No publicar pesos ni checkpoints sin autorización expresa.
- Corpus y tokenizer: el propietario confirma que ambos ya fueron construidos. La documentación de estado registra los artefactos y las discrepancias de manifiestos que aún deben reconciliarse antes de utilizarlos en una ejecución.
- No declarar una funcionalidad como producción por la mera existencia de código, mocks, tests locales o documentación.

## Documentación operativa actual

- [Índice de documentación vigente](./docs/README.md)
- [Estado global del proyecto y evidencias](./docs/PROJECT_PROGRESS.md)
- [Hoja de ruta integral](./ROADMAP.md)
- [Arquitectura integral](./ARCHITECTURE.md)
- [Plan maestro de producción](./docs/PRODUCTION_MASTER_PLAN.md)
- [Gates de aceptación y autorizaciones](./docs/PRODUCTION_GATES.md)
- [Seguridad](./SECURITY.md)
- [Despliegue](./DEPLOYMENT.md)
- [Costes](./COSTS.md)
- [Base de datos](./DATABASE.md)
- [API](./API.md)
- [Política GPU.ai](./GPU_PROVIDERS.md)
- [Runbook de entrenamiento GPU.ai](./docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md)
- [Auditoría del tokenizer](./docs/gpu-training-prep/TOKENIZER_AUDIT.md)
- [Arquitectura AEE de 30 workers](./docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md)

## Regla de finalización

El proyecto solo se declara terminado cuando los dominios aplicables están implementados, integrados, probados y aceptados con evidencia verificable y las autorizaciones humanas correspondientes. Preparación, validación local, validación externa y producción son estados distintos.
