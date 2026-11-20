# Gates de producción — AXYRON ATOMIC

Este documento define los criterios de aceptación del producto completo. Ninguna fase se declara terminada sin evidencia verificable.

Estados: `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`, `PASS_LOCAL_ONLY`, `PASS_EXTERNAL_VALIDATION`, `PASS_PRODUCTION`.

| Gate | Criterio | Evidencia mínima |
|---|---|---|
| G0 Repositorio y cadena de suministro | Rama oficial, commits trazables, sin secretos | Git history y scans |
| G1 Calidad de software | Typecheck, tests, builds y migraciones | CI verde sobre commit identificado |
| G2 Web/API | Flujos integrados, contratos y errores | Tests E2E y staging |
| G3 Identidad y permisos | Sesiones, RBAC, recuperación y aislamiento | Tests adversariales e integración |
| G4 Persistencia | PostgreSQL, transacciones, ledger y recuperación | Integración PG y backup/restore |
| G5 Almacenamiento | Persistencia, multipart/resume, hashes y permisos | Pruebas del servicio real |
| G6 Seguridad y gobernanza | Threat model, autorización, auditoría, rate limits y secretos | Auditoría y pruebas adversariales |
| G7 AEE — diez motores | Ejecución integrada, memoria, ciclo durable y recuperación | Tests integrados y ciclos verificables |
| G8 AEE — treinta workers | Runtime, registry, scheduler, equipos, memoria y límites | Carga, aislamiento y recuperación multiworker |
| G9 Corpus y tokenizer | Fuentes autorizadas, hashes, splits sin leakage y tokenizer verificable | Manifiestos reconciliados, artefacto tokenizer y procedencia |
| G10 Modelo y pipeline | Arquitectura propia, inicialización aleatoria, trainer y checkpoints | Configuración, tests y linaje |
| G11 GPU.ai | GPU, VRAM, conexión, persistencia, coste y recuperación | Evidencia actual de GPU.ai y disponibilidad financiera comprobada |
| G12 Autorización de entrenamiento | Corpus y configuración aceptados; autorización expresa | Registro de autorización |
| G13 Entrenamiento de producción | Entrenamiento real del modelo propio completado | Logs, métricas, hashes, checkpoints y coste |
| G14 Evaluación | Evaluación reproducible y autorizada, sin contaminación del test | Informe y revisión independiente |
| G15 Inferencia privada | Servicio real con auth, cuotas, streaming y observabilidad | Pruebas integradas con el modelo propio |
| G16 SaaS y cobros | Compra/consumo de créditos, webhooks, conciliación y facturación | Pruebas de pago autorizadas; suscripciones recurrentes inactivas |
| G17 Propiedad intelectual | Licencias, copyright, terceros y model card | Revisión y aprobación legal |
| G18 Operaciones | CI/CD, staging/producción, backups, alertas e incident response | Evidencia de despliegue y recuperación |
| G19 Publicación privada HF | Artefactos autorizados en el único repositorio privado | Hashes, permisos y autorización expresa |
| G20 Integración global | Todos los dominios integrados y aceptados | Matriz firmada y pruebas end-to-end |

## Autorizaciones separadas

1. Entrenamiento: requiere autorización expresa de ejecución.
2. Evaluación: requiere autorización independiente.
3. Publicación: requiere autorización independiente.

La preparación técnica y la corrección documental no autorizan esas operaciones.

## GPU y presupuesto

- GPU.ai es el único proveedor permitido para el primer entrenamiento.
- No existe un límite máximo acumulado de gasto GPU preestablecido; el gasto autorizado puede llegar hasta agotar los fondos realmente disponibles.
- Antes de provisionar, verificar en vivo saldo, precios, cargos adicionales y condiciones de facturación.
- No provisionar ni generar gasto sin la autorización operativa correspondiente.
- No asumir GPU, VRAM, SSH, almacenamiento, API ni tarifas sin verificación directa.

## Cobros

El modelo comercial activo de la versión actual es por créditos. Mantener el código de suscripciones para una futura actualización, pero no activar renovaciones ni cobros recurrentes.

## Hugging Face

Único destino: https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

Debe permanecer privado. No subir pesos ni checkpoints hasta superar los gates de entrenamiento y evaluación y recibir autorización de publicación expresa.

## Criterio de producción

“Listo para producción” requiere que todos los gates aplicables estén en `PASS_PRODUCTION`, con evidencia y autorizaciones. Tests locales, mocks, notebooks y documentación no demuestran por sí solos un servicio real.
