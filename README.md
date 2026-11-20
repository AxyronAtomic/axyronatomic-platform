# AXYRON ATOMIC — Autonomous Evolution Engine

**Proyecto propietario de inteligencia artificial y plataforma autónoma.**

- Nombre oficial: AXYRON ATOMIC — Autonomous Evolution Engine
- Modelo objetivo: AXYRONATOMIC-v1.0-APEX-AEE
- Organización: AxyronAtomic
- Dominio: https://axyronatomic.com
- Repositorio oficial de plataforma: https://github.com/AxyronAtomic/axyronatomic-platform
- Repositorio privado canónico del modelo nativo: https://github.com/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE
- Rama de trabajo: master
- Repositorio canónico de artefactos: https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE (debe permanecer privado)

## Alcance integral

AXYRON ATOMIC no es solo un modelo ni solo un conjunto de agentes. Es el proyecto completo que integra:

1. Modelo fundacional propio, entrenado desde cero con inicialización aleatoria.
2. Autonomous Evolution Engine (AEE), diez motores especializados existentes y una capa objetivo de treinta trabajadores autónomos.
3. Aplicación web/SaaS: interfaz, cuentas, autenticación, chat, historial y administración.
4. Backend, API, persistencia, PostgreSQL y almacenamiento de artefactos.
5. Infraestructura de entrenamiento e inferencia, orquestación GPU y recuperación de checkpoints.
6. Ciberseguridad, privacidad, aislamiento, permisos, auditoría y gobernanza.
7. Sistema comercial: QvaPay, créditos, suscripciones, facturación, API y servicios empresariales.
8. Propiedad intelectual, licencias, documentación, despliegue, operaciones y escalabilidad.
9. Integración de todos los componentes y evolución continua supervisada.

El progreso principal debe medirse sobre todo el proyecto, no solo sobre el AEE o el modelo. Los desgloses por área explican el indicador global.

## Decisiones vinculantes

- Trabajar directamente en el repositorio oficial y en master; no crear repositorios alternativos ni duplicar módulos.
- Preservar la arquitectura y funcionalidades existentes. Priorizar implementación real sobre demostraciones o auditorías repetitivas.
- Modelo nativo: AXYRONATOMIC-v1.0-APEX-AEE, inicialización aleatoria y componentes propios. No presentar modelos externos adaptados, demos ni prototipos como el modelo de producción.
- Objetivo arquitectónico a largo plazo: MoE de 250B parámetros, 64–128 expertos, 4–8 activos y contexto objetivo de 125K. Son metas, no capacidades ya demostradas.
- Primer entrenamiento: GPU.ai es el único proveedor autorizado. No existe un límite acumulado fijo de gasto GPU: el gasto autorizado puede llegar hasta agotar los fondos realmente disponibles. Verificar saldo y cargos completos en vivo antes de asignar recursos. La autorización de gasto no sustituye las aprobaciones independientes de entrenamiento, evaluación y publicación.
- No incorporar proveedores, runtimes ni perfiles de hardware alternativos.
- Preparación técnica puede continuar, pero entrenamiento, evaluación y publicación requieren autorizaciones independientes.
- Las seis fuentes aprobadas para el pipeline de datos del modelo son: CISA KEV, OpenAI GSM8K, Python Docs Examples, Rust Book Official, Go Official Docs Examples y MITRE ATT&CK STIX Data. Respetar el alcance, licencia, snapshot y restricciones de cada fuente; el registro detallado vive en el repositorio privado del modelo.
- Hugging Face canónico: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE; privado. No publicar pesos ni checkpoints sin autorización expresa.
- El usuario realiza manualmente las pruebas en su VPS. No pedir nuevas rondas de pruebas hasta que el proyecto haya avanzado aproximadamente 5–10%, salvo bloqueo imprescindible.
- No almacenar secretos en Git, logs, artefactos públicos ni memoria compartida de trabajadores.

## Infraestructura de desarrollo registrada

- VPS temporal: 8 CPU, 16 GB RAM, 200 GB de almacenamiento.
- Ruta del repositorio en VPS: /home/korzadi/axyronatomic-platform.
- Entorno Python: /home/korzadi/.venvs/axyron-native.
- Stack registrado: Python, PyTorch, NumPy, PostgreSQL, TypeScript, Git y Hugging Face.
- Mantener portabilidad: no acoplar el sistema permanentemente a las rutas, puertos o filesystem del VPS.

## Estado y honestidad de los informes

No declarar producción, integración real, entrenamiento, evaluación, publicación ni porcentajes sin evidencia verificable. Los tests locales, mocks y prototipos no equivalen a validación en servicios reales.

El informe de progreso de este repositorio debe mostrar el desglose por fase/dominio y separar explícitamente el trabajo del modelo que vive en el repositorio privado. El estado vigente está en [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md). Si no hay una base de tareas y evidencias suficiente para calcular un porcentaje fiable, indicar “pendiente de consolidar”; nunca inventarlo.

## Documentación central

- [Hoja de ruta integral](./ROADMAP.md)
- [Arquitectura integral](./ARCHITECTURE.md)
- [Progreso global y evidencias](./docs/PROJECT_PROGRESS.md)
- [Plan maestro de producción](./docs/PRODUCTION_MASTER_PLAN.md)
- [Gates de producción y autorizaciones](./docs/PRODUCTION_GATES.md)
- [Seguridad](./SECURITY.md)
- [Despliegue](./DEPLOYMENT.md)
- [Costes](./COSTS.md)
- [Base de datos](./DATABASE.md)
- [API](./API.md)
- [Proveedor GPU exclusivo](./GPU_PROVIDERS.md)
- [GPU Bridge compartido](./docs/GPU_BRIDGE.md)
- [Progreso de la plataforma por fase/dominio](./docs/PROJECT_PROGRESS.md)
- Modelo, entrenamiento y documentación específica: repositorio privado [AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE](https://github.com/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE).
- [Índice de documentación histórica obsoleta](./docs/LEGACY_DOCUMENTS_INDEX.md)

## Regla de cierre

El proyecto solo podrá declararse terminado cuando todos los dominios aplicables estén implementados, integrados, probados y aceptados con evidencia, con las aprobaciones humanas correspondientes. “Preparado”, “probado localmente” y “en producción” son estados diferentes.
