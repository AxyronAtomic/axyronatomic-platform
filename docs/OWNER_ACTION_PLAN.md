# OWNER_ACTION_PLAN — Qué debe hacer el propietario (español sencillo)

**Fecha:** 2026-11-09 · **Estado:** el proyecto tiene avances reales en código local, pero **no está listo para producción**.

## Qué ya puede hacer OpenCode sin autorización externa
- Revisar código, corregir bugs, mejorar pruebas locales, documentación, contratos internos, scripts de migración local, separación de runtime y preparación técnica.
- Mantener la seguridad básica del repositorio (sin subir secretos, sin borrar funciones útiles).
- Preparar adaptadores y planes para PostgreSQL, almacenamiento de objetos, Cloudflare, GPU Bridge, pagos e inferencia.

## Qué necesita una decisión tuya (propietario)
1. **Prioridad comercial:** ¿primero SaaS/pagos/usuarios, inferencia comercial de AXYRON ATOMIC 2, o infraestructura de entrenamiento nativo?
2. **Modelo nativo:** confirmar alcance (incluida viabilidad de ~10B), presupuesto, tiempo y si se autoriza entrenamiento cuando la infraestructura esté validada.
3. **Arquitectura final:** confirmar proveedores/servicios (base de datos gestionada, almacenamiento, hosting, observabilidad, colas, GPU).
4. **Migración del VPS temporal:** autorizar plan, ventana y responsable; **no ejecutar** antes de estar todo validado.

## Qué necesita credenciales o servicios externos (solo cuando autorices)
- Base de datos PostgreSQL gestionada (para validar idempotencia/transacciones reales).
- Almacenamiento S3-compatible/objetos (checkpoints y artefactos).
- Cloudflare (Pages/Workers/DNS/TLS) o alternativa aprobada.
- QvaPay: credenciales de app/webhook **confirmadas y rotadas**; solo por gestor de secretos, nunca en Git/chat público.
- Hugging Face/Modal/RunPod según inferencia o entrenamiento, solo con permisos mínimos.

## Qué necesita presupuesto
- Base de datos, almacenamiento, ancho de banda, observabilidad, dominio/DNS/servicios cloud.
- GPU para inferencia comercial real (coste por uso) y, mucho mayor, GPU para entrenamiento nativo (especialmente si se apunta a 10B).
- Herramientas de seguridad/CI si se contratan servicios externos.

## Qué requiere aprobación explícita de despliegue
- Cualquier deploy a staging o producción.
- Cualquier migración productiva de base de datos.
- Configuración de DNS, TLS, puertos, cutover o retirada del VPS temporal.
- Activar inferencia real con coste, pagos reales o webhooks productivos.
- Cualquier sesión real Colab/GPU, entrenamiento o consumo de créditos.

## Qué NO debe ejecutarse todavía
- Deploy a producción, migraciones productivas, DNS/cutover, pagos reales, entrenamiento real, ejecución GPU/Colab real, ni conexiones externas sin tu autorización.
- No marcar “producción” por tener código o tests locales: falta validación real de servicios.

## Orden recomendado (sencillo)
1. Terminar correcciones locales y documentación (en curso).
2. Validar PostgreSQL real en entorno aislado autorizado.
3. Validar almacenamiento de objetos autorizado.
4. Separar runtime para cloud (sin romper API).
5. Validar control plane GPU Bridge real autorizado (sin entrenamiento masivo).
6. Validar inferencia comercial autorizada con límites de coste.
7. Completar SaaS/pagos con contratos verificados.
8. Seguridad, carga, backups, observabilidad y plan de lanzamiento.
9. Solo entonces: staging → aprobación → producción gradual con rollback.

## Cómo leer el progreso
- **Implementado:** existe código.
- **Probado localmente:** pasan pruebas en este entorno (SQLite/mocks/dev).
- **Validado en servicio real:** comprobado en infraestructura/servicios reales autorizados.
- **Producción:** solo después de pasar todos los gates de `docs/PRODUCTION_GATES.md`.


## Repositorio oficial del modelo nativo en Hugging Face — 2026-11-10

El propietario ha creado el repositorio de destino:

https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine

- Nombre oficial: **AXYRON ATOMIC — Autonomous Evolution Engine**.
- Organización: `AxyronAtomic`.
- GitHub sigue siendo el repositorio de desarrollo del código y la plataforma; Hugging Face será el destino de los artefactos aprobados del modelo.
- No hace falta crear otro repositorio de modelo.
- Antes de publicar: verificar privacidad y permisos, aprobar el texto definitivo de licencia propietaria, completar el modelo nativo desde `init=random`, entrenar, evaluar y auditar.
- No subir pesos ni checkpoints experimentales sin autorización explícita. La creación del repositorio no significa que el modelo esté terminado ni publicado.
