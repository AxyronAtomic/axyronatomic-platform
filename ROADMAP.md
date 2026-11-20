# ROADMAP — AXYRON ATOMIC (proyecto integral)

**Referencia:** Documento Maestro del Proyecto, alineado el 2026-11-20.  
**Rama oficial:** master.  
**Regla:** el estado se basa en evidencia; no se heredan porcentajes de informes históricos obsoletos.

Este roadmap cubre el producto completo: modelo, AEE, trabajadores, SaaS, backend, API, datos, infraestructura, seguridad, comercialización, propiedad intelectual, operaciones e integración.

## Estado ejecutivo

- Este repositorio contiene la plataforma, el AEE compartido, la aplicación, backend, pagos, persistencia, GPU Bridge, seguridad y operaciones. El código y la documentación específicos del modelo nativo se mantienen en el repositorio privado separado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- El modelo de producción todavía no ha completado su primer entrenamiento real.
- La capa de 30 trabajadores es una arquitectura objetivo; no se debe afirmar que el runtime completo existe.
- No se declara despliegue de producción ni publicación de pesos.
- El proveedor GPU del primer entrenamiento es exclusivamente GPU.ai. No existe un techo acumulado fijo; el gasto autorizado se limita a los fondos realmente disponibles y debe verificarse en vivo.
- El desglose actualizado por dominio está en `docs/PROJECT_PROGRESS.md`. Los porcentajes son estimaciones de implementación y no equivalen a validación ni producción.

## Hoja de ruta integral

| Dominio | Alcance de finalización | Estado documental |
|---|---|---|
| 1. Identidad y arquitectura | Arquitectura integral, contratos, ADRs, límites y trazabilidad | 85% estimado; consolidación y aceptación pendientes |
| 2. Modelo fundacional | Arquitectura propia, init aleatoria, tokenizer, corpus, trainer, checkpoints, entrenamiento y evaluación | Fuera de este repositorio; mantenido en el repo privado canónico del modelo |
| 3. Datos y corpus | Fuentes aprobadas, derechos, snapshots, limpieza, splits, deduplicación, hashes y manifiestos | Fuera de este repositorio; el inventario y pipeline del modelo pertenecen al repo privado canónico |
| 4. AEE — diez motores | Contratos y componentes compartidos, persistencia, ciclos, autorización y recuperación | 36% estimado en el último registro conservador; aceptación end-to-end pendiente |
| 5. AEE — treinta trabajadores | Runtime, Manager, Registry, scheduler durable, equipos, memoria y evaluación independiente | 35% estimado; runtime completo y aceptación de treinta workers no demostrados |
| 6. Web/SaaS | Sitio, registro, login, chat, historial, cuenta, precios, créditos y experiencia completa | 65% estimado; producción pendiente |
| 7. Backend y API | Servicios, contratos, auth, RBAC, jobs, administración, inferencia y límites | 70% estimado; revalidación de suite completa pendiente |
| 8. Datos y persistencia | PostgreSQL, migraciones, transacciones, ledger, memoria, backups y restore | 60% estimado; validación productiva y restore pendientes |
| 9. GPU Bridge e infraestructura | Contratos de GPU Bridge, workers, persistencia, transferencia, checkpoints, costes y recuperación | 65% estimado en componentes compartidos; GPU.ai no validado ni provisionado |
| 10. Inferencia privada | Servir el modelo propio con autenticación, cuotas, streaming, cancelación y observabilidad | 44% estimado; sin endpoint/modelo real validado |
| 11. Seguridad y gobernanza | Threat model, mínimo privilegio, secretos, auditoría, aislamiento, rate limits y gates | 60% estimado; aceptación integral y drills pendientes |
| 12. Sistema comercial | QvaPay, suscripciones, créditos, facturación, conciliación, API y servicios | 65% estimado; contrato y pruebas reales pendientes |
| 13. Propiedad intelectual | Licencias, copyright, colaboradores, terceros y model card | 25% estimado; revisión legal y evidencias completas pendientes |
| 14. Operaciones y despliegue | CI/CD, staging, producción, DNS/TLS, observabilidad, backups, rollback y soporte | 35% estimado; sin staging/producción certificados |
| 15. Integración y evolución | Integración extremo a extremo, evaluación, aprendizaje supervisado y mejora continua | 25% estimado; aceptación global pendiente |

## Orden de ejecución

### A. Trabajo paralelo inmediato
- Consolidar la documentación y retirar decisiones obsoletas.
- Continuar AEE: persistencia, gobernanza, coordinación y contratos.
- Continuar modelo: corpus aprobado, tokenizer, arquitectura, trainer y checkpointing.
- Completar preparación técnica GPU.ai sin crear instancias ni gastar.
- Mantener avance en SaaS, backend, persistencia, seguridad y comercialización sin bloquearse por el entrenamiento.

### B. Integración y validación
- Integrar contratos entre AEE, modelo, API, persistencia y plataforma.
- Ejecutar suites locales/CI y registrar evidencias.
- Validar GPU.ai, hardware, memoria, almacenamiento, coste y recuperación.
- No declarar el primer modelo de producción a partir de un smoke test, demo o modelo reducido.

### C. Entrenamiento, evaluación y publicación
1. Obtener autorización independiente de entrenamiento.
2. Ejecutar desde cero únicamente con corpus y configuración aprobados, en GPU.ai, verificando los fondos disponibles y los cargos antes de provisionar. No existe un tope acumulado fijo de USD 25.
3. Obtener autorización independiente de evaluación y generar resultados reproducibles.
4. Obtener autorización independiente de publicación; mantener Hugging Face privado y usar únicamente el repositorio canónico.

### D. Lanzamiento y evolución
- Completar seguridad, pagos, operación, despliegue y rollback.
- Integrar progresivamente los treinta trabajadores bajo gobernanza.
- Habilitar API y servicios comerciales solo tras superar sus gates.
- Ampliar capacidad y evolución autónoma bajo límites auditables.

## Reglas de estado y progreso

Estados válidos: NOT_STARTED, IN_PROGRESS, BLOCKED, PASS_LOCAL_ONLY, PASS_EXTERNAL_VALIDATION, PASS_PRODUCTION.

- Un archivo, interfaz o registro no demuestra por sí solo una función completa.
- Tests/mocks/local SQLite no equivalen a servicio real.
- El porcentaje global se calcula sobre el backlog completo, con pesos definidos por alcance y criterios de aceptación; se pondera evidencia de implementación, pruebas e integración. No promediar porcentajes de fases heterogéneas.
- Informar siempre primero el porcentaje global de TODO AXYRON ATOMIC. Si el inventario de tareas/evidencias está incompleto, mostrar “pendiente de consolidar”, no inventar un número.
- Mantener los porcentajes por dominio como desglose, no como sustituto del indicador global.

## Decisiones que no deben reintroducirse

- No introducir rutas heredadas ni proveedores alternativos.
- No proveedor GPU alternativo a GPU.ai para el primer entrenamiento.
- No fechas fijas de entrenamiento que no estén vigentes en el Documento Maestro.
- No utilizar modelos externos, adaptadores o pesos preentrenados como sustituto del modelo fundacional propio.
- No ramas ni repositorios alternativos; trabajar en master.
- No entrenamiento, evaluación ni publicación sin su autorización independiente.
