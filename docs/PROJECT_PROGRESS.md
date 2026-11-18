# PROJECT PROGRESS — AXYRON ATOMIC (registro global)

**Corte de alineación documental:** 2026-11-14  
**Repositorio:** AxyronAtomic/axyronatomic-platform  
**Rama:** master

## Indicador principal

**AVANCE GLOBAL DE TODO AXYRON ATOMIC: PENDIENTE DE CONSOLIDAR CON EVIDENCIA ACTUAL.**

No se publica un porcentaje numérico en este corte porque los informes históricos usan fechas, ramas, alcances y proveedores obsoletos, y no forman un inventario común de tareas ponderadas. Asignarles un promedio produciría una cifra engañosa. La siguiente actualización debe calcular el porcentaje desde tareas verificadas en el estado actual de master y evidencias vigentes.

## Alcance que debe incluir el cálculo global

| Dominio | Qué cuenta como avance | Situación documental conocida |
|---|---|---|
| Modelo fundacional | Arquitectura, tokenizer, corpus, trainer, checkpoints, entrenamiento, evaluación e inferencia | Preparación parcial histórica; primer entrenamiento real pendiente |
| Datos y corpus | CISA/GSM8K, derechos, snapshots, limpieza, splits, deduplicación, hashes y manifiestos | Se registraron 9.365 documentos extraídos y procesamiento inicial de 3.000; no asumir corpus final |
| AEE — motores | Diez motores, contratos, ciclo, persistencia, memoria, gobernanza y recuperación | Implementación parcial según auditoría técnica histórica |
| AEE — trabajadores | Runtime, Manager, Registry, scheduler, equipos, memoria y auditoría independiente | Plan de treinta trabajadores; runtime completo no demostrado |
| Web/SaaS | Frontend, registro, login, chat, historial, cuenta, créditos y UX | Base de desarrollo documentada; producción no demostrada |
| Backend/API | Servicios, auth, RBAC, jobs, pagos, inferencia, administración y cuotas | Base de desarrollo; integración/hardening pendientes |
| Datos y persistencia | PostgreSQL, migraciones, ledger, transacciones, backup/restore | Requiere consolidar evidencia actual; no asumir producción |
| Infraestructura GPU | GPU.ai, hardware, conexión, persistencia, coste, checkpoint y recuperación | GPU.ai elegido; verificación operativa pendiente |
| Seguridad/gobernanza | Threat model, permisos, aislamiento, auditoría, secretos y respuesta a incidentes | Parcial; aceptación integral pendiente |
| Sistema comercial | QvaPay, pagos, créditos, suscripciones, facturación y API | Implementación parcial histórica; pagos reales no demostrados |
| Propiedad intelectual | Licencias, copyright, colaboradores, terceros y model card | Documentación prevista; revisión legal/aprobación pendientes |
| Operaciones | CI/CD, staging, producción, monitorización, backups y rollback | No se declara despliegue de producción |
| Integración/evolución | Flujo completo entre modelo, AEE, plataforma, aprendizaje y workers | Aceptación end-to-end pendiente |

## Evidencias históricas que no deben confundirse con finalización

- Tokenizer ByteBPE con vocabulario 8.192 y primera construcción de merges reportada en aproximadamente 6,4 segundos.
- Extracción histórica de 9.365 documentos y procesamiento inicial de 3.000.
- Prueba técnica CPU V2: 8 pasos de prueba, 42/42 tensores modificados, gradientes/logits finitos y pérdida de entrenamiento de 5,4731 a 5,3555.
- Estas pruebas no son el primer entrenamiento de producción ni demuestran calidad de un modelo final.
- El registro histórico de diez motores AEE no demuestra coordinación autónoma completa ni treinta workers operativos.

## Regla de actualización

Para cada tarea registrar: ID, dominio, peso, criterio de aceptación, estado, evidencia (commit, archivo, test, log o resultado), fecha y bloqueantes.

Estados:
- NOT_STARTED
- IN_PROGRESS
- BLOCKED
- PASS_LOCAL_ONLY
- PASS_EXTERNAL_VALIDATION
- PASS_PRODUCTION

El porcentaje de implementación, cobertura de pruebas, validación externa y producción se reportan por separado. El global se calcula con ponderación explícita de las tareas del proyecto completo y nunca con estimaciones improvisadas.

## Restricciones vigentes

- GPU.ai exclusivamente para el primer entrenamiento.
- Gasto GPU: autorizado hasta agotar los fondos realmente disponibles; no existe un límite acumulado fijo. Verificar saldo y cargos en vivo antes de provisionar.
- No incorporar rutas heredadas ni proveedores alternativos.
- No iniciar entrenamiento, evaluación o publicación sin autorización independiente.
- Hugging Face canónico debe permanecer privado.
- El propietario realiza las pruebas manuales del VPS.
