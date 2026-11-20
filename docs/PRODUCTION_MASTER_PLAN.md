# PRODUCTION MASTER PLAN — AXYRON ATOMIC

**Documento central del proyecto integral · Revisión de separación: 2026-11-20**

## Propósito

Construir AXYRON ATOMIC — Autonomous Evolution Engine como una plataforma propietaria, autónoma, escalable y comercial. El alcance incluye modelo fundacional, AEE, treinta trabajadores, web/SaaS, backend/API, datos, infraestructura, seguridad, pagos, propiedad intelectual, operaciones e integración.

Preparación no significa ejecución; implementación local no significa servicio real; servicio real no significa producción.

## Decisiones vinculantes

- Repositorio de plataforma: AxyronAtomic/axyronatomic-platform (main/master).
- Repositorio privado del modelo nativo: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE (main). Mantenerlo privado; no duplicar aquí el runtime, corpus, tokenizer, entrenamiento ni documentación específica.
- Modelo: AXYRONATOMIC-v1.0-APEX-AEE, entrenado desde cero e inicialización aleatoria.
- Objetivo arquitectónico a largo plazo: MoE 250B, 64–128 expertos, 4–8 activos, contexto 125K. Son objetivos, no resultados demostrados.
- AEE: diez motores especializados existentes más una capa objetivo de treinta trabajadores autónomos.
- GPU del primer entrenamiento: GPU.ai exclusivamente.
- Gasto GPU autorizado hasta agotar los fondos realmente disponibles; no existe un límite acumulado fijo. Verificar saldo, tarifa y cargos en vivo antes de provisionar.
- No incorporar rutas heredadas ni proveedores alternativos.
- Hugging Face: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE, privado y único destino autorizado.
- No publicar artefactos sin autorización expresa.
- Tres aprobaciones separadas: entrenamiento, evaluación y publicación.
- El usuario realiza las pruebas manuales del VPS; evitar pedir nuevas rondas hasta acumular aproximadamente 5–10% de avance nuevo, salvo bloqueo imprescindible.
- Las seis fuentes aprobadas del pipeline del modelo son CISA KEV, OpenAI GSM8K, Python Docs Examples, Rust Book Official, Go Official Docs Examples y MITRE ATT&CK STIX Data; sus detalles y restricciones se mantienen en el repositorio privado del modelo.

## Líneas de producto que componen el proyecto completo

1. Modelo fundacional: arquitectura, tokenizer, corpus, trainer, checkpoints, entrenamiento, evaluación, inferencia y versionado; responsabilidad del repositorio privado del modelo.
2. AEE: diez motores, coordinación, persistencia, memoria versionada, gobernanza, recuperación y treinta trabajadores.
3. Aplicación SaaS: web, registro, autenticación, chat, historial, cuenta, pricing, créditos y administración.
4. Backend/API: contratos, servicios, jobs, RBAC, pagos, inferencia, cuotas y observabilidad.
5. Datos: PostgreSQL, migraciones, ledger, almacenamiento de artefactos, backup y restore.
6. Infraestructura: GPU.ai, GPU Bridge, preflight, transferencia, persistencia, recuperación y control de costes.
7. Seguridad: threat model, mínimo privilegio, aislamiento, secretos, auditoría y respuesta a incidentes.
8. Comercial: QvaPay, suscripciones, créditos, facturación, API y servicios empresariales.
9. Propiedad intelectual: licencias, copyright, colaboradores, terceros y model card.
10. Operaciones: CI/CD, staging, producción, DNS/TLS, monitorización, backups y rollback.
11. Integración/evolución: interoperabilidad de dominios, aprendizaje supervisado y mejora continua gobernada.

## Plan de ejecución

### Trabajo continuo sin autorización de ejecución sensible
- Implementar y consolidar código real en master.
- Completar preparación del corpus aprobado, tokenizer, arquitectura y pipeline.
- Continuar AEE, persistencia, gobernanza y coordinación.
- Avanzar SaaS, backend/API, base de datos, seguridad, pagos y documentación.
- Preparar GPU.ai sin crear recursos ni incurrir en gastos.
- Mantener inventario de tareas, pruebas y evidencias.

### Entrenamiento
Requiere corpus, derechos, manifiestos, tokenizer, configuración, hardware y coste verificados; comprobar los fondos realmente disponibles y mantener la autorización independiente de entrenamiento. No existe un tope acumulado fijo de USD 25. Si el objetivo de producción no es viable con los recursos disponibles, bloquear y escalar la decisión. No sustituirlo por una demo.

### Evaluación
Requiere autorización independiente, plan reproducible, particiones correctas, métricas y revisión de resultados.

### Publicación
Requiere autorización independiente, integridad, revisión legal/licencia, model card y comprobación de privacidad/permisos. Único destino: repositorio Hugging Face privado canónico.

### Lanzamiento comercial
Completar seguridad, pagos, inferencia privada, operaciones, soporte, backups, rollback y aceptación integral antes de declarar producción.

## Método de progreso global

El indicador de este repositorio debe describir la plataforma y distinguir el avance del modelo, que se lleva en el repositorio privado separado. El tablero por fase/dominio está en `docs/PROJECT_PROGRESS.md`. El cálculo debe abarcar todos los dominios anteriores, no únicamente AEE y modelo.

- Definir tareas atómicas y pesos por alcance/criticidad antes de calcular.
- Cada tarea necesita criterio de aceptación y referencia de evidencia.
- Distinguir implementado, probado localmente, validado externamente y producción.
- No contar mocks como servicios reales ni prototipos como producto final.
- No promediar porcentajes incompatibles de documentos históricos.
- Si la evidencia o el inventario está incompleto, informar “pendiente de consolidar” en vez de inventar un porcentaje.
- Mostrar el indicador global primero y el desglose por dominios después.

## Criterio de finalización

El proyecto estará terminado únicamente cuando todos los dominios aplicables estén integrados, probados, aceptados y autorizados. La finalización de una fase o de un subsistema no significa que AXYRON ATOMIC completo esté terminado.
