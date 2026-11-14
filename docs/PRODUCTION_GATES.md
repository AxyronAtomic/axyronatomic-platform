# PRODUCTION GATES — AXYRON ATOMIC

Este documento define los criterios de aceptación para el proyecto integral. Ninguna fase se declara terminada sin evidencia. Los estados distinguen trabajo local, validación externa y producción.

Estados: NOT_STARTED, IN_PROGRESS, BLOCKED, PASS_LOCAL_ONLY, PASS_EXTERNAL_VALIDATION, PASS_PRODUCTION.

| Gate | Criterio de aceptación | Evidencia mínima | Estado base |
|---|---|---|---|
| G0 Repositorio y cadena de suministro | Rama oficial master, commits trazables, sin secretos, dependencias revisadas | Git history, secret/dependency scans | IN_PROGRESS |
| G1 Calidad de software | Typecheck, tests, builds, migraciones y notebooks válidos | CI vigente sobre commit identificado | IN_PROGRESS |
| G2 Plataforma web/API | Flujos completos, errores, contratos, auth y accesibilidad | Tests unitarios/e2e y staging | IN_PROGRESS |
| G3 Identidad y permisos | Registro, sesiones, RBAC, recuperación, MFA según alcance, aislamiento | Tests de seguridad y flujos integrados | IN_PROGRESS |
| G4 Persistencia y datos | PostgreSQL, migraciones, transacciones, ledger, backup/restore | Pruebas PG aisladas, concurrencia y restore | IN_PROGRESS |
| G5 Almacenamiento de artefactos | Persistencia, multipart/resume, hashes, permisos y limpieza | Pruebas del servicio real autorizado | NOT_STARTED |
| G6 Seguridad y gobernanza | Threat model, mínimo privilegio, autorización, auditoría, rate limits y secretos | Reportes y pruebas adversariales | IN_PROGRESS |
| G7 AEE diez motores | Contratos y ejecución integrada, memoria, ciclo durable y recuperación | Tests integrados y evidencias de ciclo | IN_PROGRESS |
| G8 AEE treinta trabajadores | Runtime/Manager/Registry, scheduler durable, equipos, memoria, límites y auditor independiente | Pruebas de carga, aislamiento, recuperación y aceptación | NOT_STARTED |
| G9 Corpus y tokenizer | Derechos, snapshots, manifiesto, dedup, splits sin leakage, tokenizer verificable | Inventarios, hashes, manifiesto y pruebas reproducibles | IN_PROGRESS |
| G10 Arquitectura y pipeline del modelo | Arquitectura propia, init aleatoria, trainer, checkpoints y recuperación | Configuración versionada, tests y evidencia de linaje | IN_PROGRESS |
| G11 Preflight GPU.ai | Cuenta, hardware, VRAM, conexión, persistencia, coste y recuperación verificados | Evidencia de GPU.ai y cálculo de coste <= 25 USD | NOT_STARTED |
| G12 Autorización de entrenamiento | Corpus y configuración aprobados; aprobación expresa para ejecutar | Registro de autorización con alcance, coste y límites | NOT_STARTED |
| G13 Primer entrenamiento de producción | Modelo propio inicializado aleatoriamente y entrenamiento de producción real completado | Logs, métricas, hashes, checkpoints y coste real GPU.ai | NOT_STARTED |
| G14 Evaluación de producción | Evaluación reproducible y autorizada, sin contaminación del test | Informe, datasets/splits, métricas y revisión independiente | NOT_STARTED |
| G15 Inferencia privada | Modelo servido con auth, cuotas, streaming/cancelación, aislamiento y observabilidad | Pruebas integradas autorizadas y métricas | NOT_STARTED |
| G16 Sistema comercial | QvaPay, webhooks, conciliación, créditos, suscripciones, facturación y API | Contrato oficial verificado y pruebas autorizadas | IN_PROGRESS |
| G17 Propiedad intelectual | Licencias, copyright, colaboradores, terceros y model card revisados | Documentos aprobados y registro legal | IN_PROGRESS |
| G18 Operaciones y despliegue | CI/CD, staging/prod, DNS/TLS, backups, observabilidad, incident response y rollback | Evidencia de despliegue y recuperación | NOT_STARTED |
| G19 Publicación privada HF | Solo artefactos aprobados en el repositorio canónico privado | Hashes, model card, permisos y autorización expresa | NOT_STARTED |
| G20 Integración y aceptación global | Todos los dominios integrados y aceptados; no quedan bloqueantes críticos | Matriz de aceptación global firmada y pruebas end-to-end | NOT_STARTED |

## Autorizaciones independientes

1. **Entrenamiento:** no se infiere de la autorización presupuestaria. Requiere autorización expresa para ejecutar.
2. **Evaluación:** requiere autorización independiente.
3. **Publicación:** requiere autorización independiente.

La autorización de una fase no autoriza las demás. Preparación técnica y correcciones documentales pueden continuar sin iniciar estas fases.

## Reglas de GPU y coste

- GPU.ai es el único proveedor para el primer entrenamiento.
- Techo total autorizado: **25 USD**. No superar sin nueva autorización.
- No usar Google Colab, T4, OnlineGPU ni RTX A4000.
- No crear instancias, depósitos o cargos sin autorización de ejecución.
- No asumir disponibilidad, VRAM, API, SSH, volumen o tarifa de GPU.ai sin verificación.

## Regla de producción

“Listo para producción” exige que todos los gates aplicables estén en PASS_PRODUCTION, con evidencia y autorizaciones. Un test local, mock, notebook válido, preflight o prototipo no satisface por sí solo un gate de servicio real.

## Destino Hugging Face

Único destino: https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

Debe permanecer privado. La existencia del repositorio no demuestra privacidad, permisos, contenido ni modelo entrenado. No subir pesos ni checkpoints hasta superar G13 y G14, revisar integridad/licencia y recibir la autorización G19.
