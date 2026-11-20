# AXYRON ATOMIC — Arquitectura integral del proyecto

**Documento vivo · Rama oficial: master · Revisión de alineación: 2026-11-14**

## 1. Visión

AXYRON ATOMIC — Autonomous Evolution Engine es una plataforma propietaria de IA compuesta por un modelo fundacional propio y un ecosistema de software, agentes, servicios comerciales, infraestructura y gobernanza. El alcance de este documento es el proyecto completo, no únicamente el modelo ni el AEE.

## 2. Dominios del sistema

1. **Modelo fundacional:** arquitectura propia, tokenizer, corpus, pipeline de entrenamiento, checkpoints, evaluación, inferencia y versionado.
2. **AEE:** diez motores especializados existentes, Core Engine, memoria gobernada, coordinación y capa de treinta trabajadores autónomos.
3. **Aplicación web:** sitio, registro, inicio de sesión, chat, historial, cuenta, precios, créditos, facturación y panel administrativo.
4. **Backend y API:** servicios de identidad, sesiones, RBAC, chat/jobs, administración, pagos, créditos, orquestación y telemetría.
5. **Datos y persistencia:** PostgreSQL como objetivo persistente, migraciones, ledger transaccional, memoria versionada y almacenamiento de artefactos.
6. **Infraestructura de IA:** GPU.ai para el primer entrenamiento, puente GPU con límites, inferencia privada, almacenamiento persistente y recuperación.
7. **Seguridad y gobernanza:** deny-by-default, mínimo privilegio, separación de funciones, autorización humana, auditoría, protección de secretos y aislamiento multiusuario.
8. **Sistema comercial:** QvaPay sujeto a verificación contractual, créditos, suscripciones, consumo, API y servicios empresariales.
9. **Propiedad intelectual:** licencias, copyright, acuerdos de colaboradores, avisos y protección de activos.
10. **Operaciones y entrega:** CI/CD, observabilidad, backups, restauración, despliegue, rollback, soporte y escalabilidad.
11. **Integración y evolución:** contratos entre dominios, coordinación de agentes, aprendizaje supervisado, evaluación y mejora continua controlada.

## 3. Identidad y repositorios canónicos

- Modelo: AXYRONATOMIC-v1.0-APEX-AEE.
- GitHub plataforma: AxyronAtomic/axyronatomic-platform, ramas main/master; contiene aplicación, backend, pagos, persistencia, AEE compartido, GPU Bridge, seguridad y operaciones.
- GitHub modelo: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE, rama main, privado; contiene el runtime nativo, arquitectura fundacional, corpus, tokenizer, entrenamiento, pruebas y documentación específica del modelo.
- Hugging Face: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE; destino exclusivo de artefactos del modelo aprobados. Debe permanecer privado.
- No crear repositorios alternativos, no duplicar módulos y no mezclar el runtime, corpus, tokenizer, entrenamiento, pesos o documentación específica del modelo con el repositorio de la plataforma. La plataforma conserva solo contratos y componentes compartidos de integración.

## 4. Modelo fundacional

El primer modelo de producción debe ser propio y partir de inicialización aleatoria. No usar pesos externos, LoRA de Qwen ni modelos de demostración como sustituto. Objetivos a largo plazo: MoE de 250B parámetros, 64–128 expertos, 4–8 activos y contexto 125K. Ninguno de estos objetivos se considera implementado o validado por estar escrito en una configuración.

El pipeline del modelo se mantiene en el repositorio privado del modelo. Sus seis fuentes aprobadas son CISA KEV, OpenAI GSM8K, Python Docs Examples, Rust Book Official, Go Official Docs Examples y MITRE ATT&CK STIX Data; cada una conserva sus restricciones de licencia y uso. La plataforma no debe duplicar esos activos.

## 5. AEE y trabajadores

El AEE conserva los diez motores registrados y agrega una capa de ejecución de treinta trabajadores iniciales en diez equipos. Los trabajadores consumen capacidades de los motores; no son motores adicionales. Core Engine coordina tareas, dependencias, ejecución, supervisión y resultados. La memoria compartida debe ser versionada, clasificada y autorizada. No se permite autoaprobación, autopromoción, ampliación de permisos ni modificación autónoma de pesos.

La presencia de descriptores en un registro no demuestra que los motores estén completos ni que exista un runtime de treinta trabajadores. Consultar el plan de arquitectura para el estado y criterios de aceptación.

## 6. Plataforma SaaS y API

La plataforma separa frontend, API, identidad, persistencia, pagos, ledger de créditos, chat, inferencia y administración. Toda inferencia comercial requiere autenticación, autorización, límites de consumo y protección de credenciales/modelos. No habilitar endpoints públicos sin control de acceso.

QvaPay es la integración comercial prevista, pero los contratos, firmas, webhooks, conciliación, renovaciones y condiciones deben validarse contra documentación oficial antes de declarar pagos reales.

## 7. Infraestructura GPU y límites

GPU.ai es el único proveedor autorizado para preparar el primer entrenamiento. No existe un límite acumulado fijo de gasto GPU: el gasto autorizado llega hasta los fondos realmente disponibles. No incorporar rutas heredadas, proveedores alternativos ni perfiles de hardware no verificados. La disponibilidad de una GPU concreta, su memoria, método de conexión, persistencia, unidad de facturación y tarifa debe verificarse en GPU.ai antes de configurar una ejecución.

No crear instancias ni incurrir en gasto sin la autorización operativa correspondiente y sin verificar fondos disponibles. No hay un tope acumulado fijo de USD 25. El VPS es temporal y no debe convertirse en dependencia arquitectónica.

## 8. Autorizaciones separadas

- **Entrenamiento:** autorización expresa e independiente para iniciar la ejecución.
- **Evaluación:** autorización independiente para ejecutar la evaluación de producción.
- **Publicación:** autorización independiente para publicar artefactos en el repositorio Hugging Face privado canónico.

Una autorización no implica las otras. La preparación de código, documentación y datos aprobados puede continuar sin iniciar estas fases sensibles.

## 9. Privacidad y propiedad intelectual

Mantener pesos, checkpoints, corpus restringido, secretos y artefactos de producción protegidos. La documentación legal debe contemplar LICENSE, LICENSE-COMMERCIAL, LICENSE-COLLABORATORS, LICENSE-API, COPYRIGHT, NOTICE, README y MODEL_CARD. La cesión de derechos patrimoniales de colaboradores requiere acuerdos escritos y respeto a derechos morales, materiales preexistentes exceptuados, terceros, licencias abiertas y legislación aplicable.

## 10. Principios de implementación

- Trabajar directamente en master y en el repositorio oficial.
- Cambios aditivos/correctivos; preservar funcionalidad existente.
- No sustituir código real por demos.
- Evitar auditorías repetitivas si ya existe evidencia suficiente.
- Mantener estados verificables y separar implementación local, pruebas locales, validación externa y producción.
- Mostrar un porcentaje global del proyecto completo, calculado desde tareas ponderadas y evidencias, con desglose de todos los dominios.
- No solicitar pruebas manuales al propietario hasta acumular aproximadamente 5–10% de avance nuevo, salvo bloqueo imprescindible.

## 11. Condición de finalización

AXYRON ATOMIC estará terminado cuando el modelo, AEE, plataforma, API, datos, infraestructura, seguridad, sistema comercial, propiedad intelectual, operaciones e integración hayan cumplido sus criterios de aceptación y autorizaciones. Ninguna fase aislada representa el proyecto entero.
