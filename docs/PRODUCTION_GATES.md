# PRODUCTION GATES — AXYRON ATOMIC

**Repository boundary:** this is the project-wide acceptance matrix. Native-model implementation evidence is maintained in the private repository `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`; this platform repository retains only shared integration contracts and platform gates. Do not reintroduce native-model runtime, corpus, tokenizer or training files here.

Este documento define los criterios de aceptación para el proyecto integral. Ninguna fase se declara terminada sin evidencia. Los estados distinguen trabajo local, validación externa y producción.

Estados: NOT_STARTED, IN_PROGRESS, BLOCKED, PASS_LOCAL_ONLY, PASS_EXTERNAL_VALIDATION, PASS_PRODUCTION.

| Gate | Criterio de aceptación | Evidencia mínima |
|---|---|---|---|
| G0 Repositorio y cadena de suministro | Rama oficial master, commits trazables, sin secretos, dependencias revisadas | Git history, secret/dependency scans |
| G1 Calidad de software | Typecheck, tests, builds, migraciones y notebooks válidos | CI vigente sobre commit identificado |
| G2 Plataforma web/API | Flujos completos, errores, contratos, auth y accesibilidad | Tests unitarios/e2e y staging |
| G3 Identidad y permisos | Registro, sesiones, RBAC, recuperación, MFA según alcance, aislamiento | Tests de seguridad y flujos integrados |
| G4 Persistencia y datos | PostgreSQL, migraciones, transacciones, ledger, backup/restore | Pruebas PG aisladas, concurrencia y restore |
| G5 Almacenamiento de artefactos | Persistencia, multipart/resume, hashes, permisos y limpieza | Pruebas del servicio real autorizado |
| G6 Seguridad y gobernanza | Threat model, mínimo privilegio, autorización, auditoría, rate limits y secretos | Reportes y pruebas adversariales |
| G7 AEE diez motores | Contratos y ejecución integrada, memoria, ciclo durable y recuperación | Tests integrados y evidencias de ciclo |
| G8 AEE treinta trabajadores | Runtime/Manager/Registry, scheduler durable, equipos, memoria, límites y auditor independiente | Pruebas de carga, aislamiento, recuperación y aceptación |
| G9 Corpus y tokenizer | Derechos, snapshots, manifiesto, dedup, splits sin leakage, tokenizer verificable | Inventarios, hashes, manifiesto y pruebas reproducibles |
| G10 Arquitectura y pipeline del modelo | Arquitectura propia, init aleatoria, trainer, checkpoints y recuperación | Configuración versionada, tests y evidencia de linaje |
| G11 Preflight GPU.ai | Cuenta, hardware, VRAM, conexión, persistencia, coste y recuperación verificados | Evidencia de GPU.ai, coste real y verificación de fondos disponibles; sin límite acumulado fijo |
| G12 Autorización de entrenamiento | Corpus y configuración aprobados; aprobación expresa para ejecutar | Registro de autorización con alcance, coste y límites |
| G13 Primer entrenamiento de producción | Modelo propio inicializado aleatoriamente y entrenamiento de producción real completado | Logs, métricas, hashes, checkpoints y coste real GPU.ai |
| G14 Evaluación de producción | Evaluación reproducible y autorizada, sin contaminación del test | Informe, datasets/splits, métricas y revisión independiente |
| G15 Inferencia privada | Modelo servido con auth, cuotas, streaming/cancelación, aislamiento y observabilidad | Pruebas integradas autorizadas y métricas |
| G16 Sistema comercial | QvaPay, webhooks, conciliación, créditos, suscripciones, facturación y API | Contrato oficial verificado y pruebas autorizadas |
| G17 Propiedad intelectual | Licencias, copyright, colaboradores, terceros y model card revisados | Documentos aprobados y registro legal |
| G18 Operaciones y despliegue | CI/CD, staging/prod, DNS/TLS, backups, observabilidad, incident response y rollback | Evidencia de despliegue y recuperación |
| G19 Publicación privada HF | Solo artefactos aprobados en el repositorio canónico privado | Hashes, model card, permisos y autorización expresa |
| G20 Integración y aceptación global | Todos los dominios integrados y aceptados; no quedan bloqueantes críticos | Matriz de aceptación global firmada y pruebas end-to-end |

## Autorizaciones independientes

1. **Entrenamiento:** no se infiere de la autorización presupuestaria. Requiere autorización expresa para ejecutar.
2. **Evaluación:** requiere autorización independiente.
3. **Publicación:** requiere autorización independiente.

La autorización de una fase no autoriza las demás. Preparación técnica y correcciones documentales pueden continuar sin iniciar estas fases.

## Reglas de GPU y coste

- GPU.ai es el único proveedor para el primer entrenamiento.
- Gasto GPU autorizado hasta los fondos realmente disponibles; no existe un límite acumulado fijo. Verificar saldo y cargos en vivo antes de provisionar. Entrenamiento, evaluación y publicación mantienen aprobaciones independientes.
- No usar rutas heredadas ni proveedores alternativos.
- No crear instancias, depósitos o cargos sin autorización de ejecución.
- No asumir disponibilidad, VRAM, API, SSH, volumen o tarifa de GPU.ai sin verificación.

## Regla de producción

“Listo para producción” exige que todos los gates aplicables estén en PASS_PRODUCTION, con evidencia y autorizaciones. Un test local, mock, notebook válido, preflight o prototipo no satisface por sí solo un gate de servicio real.

## Destino Hugging Face

Único destino: https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

Debe permanecer privado. La existencia del repositorio no demuestra privacidad, permisos, contenido ni modelo entrenado. No subir pesos ni checkpoints hasta superar G13 y G14, revisar integridad/licencia y recibir la autorización G19.
