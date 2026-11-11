# Hoja de ruta: aprovechamiento de referencias Karpathy

**Proyecto:** AXYRON ATOMIC — Autonomous Evolution Engine  
**Rama:** `research/karpathy-repos-integration`  
**Documento relacionado:** [Evaluación de repositorios](../research/karpathy-repositories-assessment.md)

## Objetivo

Convertir las ideas seleccionadas de autoresearch, nanochat, LLM Wiki, nanoGPT, llm.c y micrograd en capacidades propias de AXYRON ATOMIC, especializadas en ciberseguridad, ingeniería de software y razonamiento avanzado.

Esta hoja de ruta es una propuesta. No declara que las fases estén implementadas ni autoriza despliegues, entrenamiento o consumo de GPU.

## Fase 0 — Auditoría de compatibilidad y mapa de capacidades

**Estado: pendiente**

- Inspeccionar arquitectura, módulos, contratos, APIs, almacenamiento, colas, seguridad y pruebas existentes.
- Revisar los planes y fases ya documentados para evitar duplicaciones.
- Clasificar capacidades como implementadas, parciales, planificadas, ausentes o no verificables.
- Identificar incompatibilidades, dependencias y riesgos.
- Definir la fuente de verdad documental y los límites entre plataforma, motor de investigación y ciclo de vida del modelo.

**Salida exigida:** matriz de compatibilidad con rutas de archivos, evidencias y pruebas; decisiones de reutilizar, adaptar, sustituir o descartar.

**Criterio de salida:** ningún módulo nuevo se propone sin demostrar qué brecha real resuelve.

## Fase 1 — Memoria de conocimiento y procedencia

**Referencia:** metodología LLM Wiki.

- Definir esquema de documentos y entidades: vulnerabilidad, debilidad, técnica, herramienta, lenguaje, framework, arquitectura, experimento, hipótesis y decisión.
- Guardar fuente, autor/editor, fecha de consulta, versión, hash cuando corresponda y estado de verificación.
- Enlazar conceptos y evidencias.
- Separar hechos confirmados, hipótesis, inferencias y recomendaciones.
- Diseñar ingestión segura, deduplicación, actualización, caducidad y detección de contradicciones.
- Añadir defensas contra instrucciones maliciosas embebidas en documentos externos.

**Criterios de aceptación:** cada afirmación recuperada puede rastrearse hasta su fuente; los datos obsoletos y contradictorios se identifican; la memoria puede exportarse y migrarse sin depender del VPS actual.

## Fase 2 — Motor de investigación y experimentación controlada

**Referencia:** autoresearch.

- Diseñar Research Orchestrator y contratos de tareas.
- Definir ciclo de hipótesis, experimento, métrica, comparación y decisión.
- Crear registro reproducible de código, configuración, datos, entorno, logs y resultados.
- Ejecutar pruebas solo en sandboxes efímeros.
- Establecer presupuestos, cuotas, cancelación y limpieza segura.
- Comparar resultados contra baseline y evitar aceptar mejoras por métricas aisladas.
- Incorporar aprobación humana para cambios sensibles.

**Criterios de aceptación:** experimento repetible, trazable, limitado y cancelable; ningún agente puede acceder a producción, secretos o activos fuera del alcance autorizado.

## Fase 3 — Evaluación especializada

**Referencias:** autoresearch + nanochat.

Construir suites de evaluación separadas:

### Ciberseguridad defensiva
- Detección y clasificación de vulnerabilidades en código de laboratorio.
- Calidad de hallazgos, falsos positivos y falsos negativos.
- Priorización basada en evidencia y contexto.
- Recomendaciones de mitigación verificables.
- Pruebas en objetivos propios, sintéticos o expresamente autorizados.

### Ingeniería de software
- Compilación, pruebas unitarias, integración y regresión.
- Calidad de parches y análisis estático.
- Corrección funcional, mantenibilidad y rendimiento.
- Revisión de dependencias y riesgos de cadena de suministro.

### Razonamiento avanzado
- Conjuntos de problemas con respuestas verificables.
- Pruebas de consistencia, planificación y seguimiento de restricciones.
- Evaluación de incertidumbre, abstención y detección de contradicciones.
- Prevención de contaminación entre entrenamiento y evaluación.

**Criterio de aceptación:** métricas reproducibles y baselines versionados; no se declara mejora sin evidencia estadística y revisión de regresiones.

## Fase 4 — Pipeline de ciclo de vida de modelos

**Referencia principal:** nanochat.  
**Referencias educativas:** nanoGPT y micrograd.

- Separar preparación de datos, tokenización, entrenamiento, fine-tuning, evaluación, empaquetado e inferencia.
- Versionar datasets, tokenizadores, configuraciones, checkpoints y resultados.
- Definir gates de calidad, seguridad, licencias y procedencia antes de promover artefactos.
- Mantener pruebas de reproducibilidad.
- Diseñar perfiles de escala y compatibilidad con cómputo bajo demanda.
- Mantener la arquitectura propia de AXYRON; las referencias externas no se convierten automáticamente en base, profesor o dependencia permanente.

**Criterio de aceptación:** pipeline documentado y reproducible en entorno autorizado; ninguna publicación de pesos o promoción a producción sin aprobación explícita.

## Fase 5 — Optimización de rendimiento

**Referencia:** llm.c.

- Medir primero los cuellos de botella.
- Evaluar profiling de CPU/GPU, memoria, transferencias y latencia.
- Estudiar kernels y optimizaciones CUDA solo con hardware compatible.
- Comparar con implementación de referencia y mantener pruebas de equivalencia.
- Evitar optimización prematura y dependencias específicas de un proveedor.

**Criterio de aceptación:** mejora medida y reproducible que compense complejidad y coste; benchmark y entorno documentados.

## Fase 6 — Integración gobernada y evolución

- Integrar componentes aprobados mediante interfaces estables.
- Mantener cambios en ramas y PR; nunca modificar `main` directamente salvo autorización explícita.
- Ejecutar revisión independiente, pruebas y análisis de seguridad.
- Incorporar observabilidad, auditoría, control de permisos y rollback.
- Documentar migración fuera del VPS desde el diseño.
- Promover capacidades por etapas, no activar auto-modificación irrestricta.

**Criterio de aceptación:** PR revisable, pruebas verificadas, riesgos conocidos, documentación actualizada y aprobación humana para cualquier acción crítica.

## Dependencias y orden

```text
Fase 0: auditoría del estado real
   |
   +--> Fase 1: memoria y procedencia
   |
   +--> Fase 2: investigación y sandbox
             |
             v
       Fase 3: evaluación
             |
             v
       Fase 4: ciclo de vida del modelo
             |
             v
       Fase 5: optimización con GPU
             |
             v
       Fase 6: integración gobernada
```

Las fases 1 y 2 pueden diseñarse en paralelo después de la auditoría, pero su integración debe respetar contratos comunes de identidad, permisos, trazabilidad y almacenamiento.

## Reglas no negociables

- No hacer commits directos a `main`.
- No desplegar, reiniciar servicios ni cambiar infraestructura como parte de esta hoja de ruta.
- No iniciar entrenamiento ni consumir GPU sin autorización expresa.
- No copiar datasets, checkpoints ni código de terceros sin revisión de licencia y procedencia.
- No exponer secretos ni datos privados a agentes.
- No permitir pruebas ofensivas fuera de laboratorios y activos autorizados.
- No asumir que el VPS actual será el alojamiento definitivo.
- No afirmar que AXYRON tiene una capacidad hasta que exista implementación y evidencia de pruebas.

## Estado actual de este documento

- [x] Evaluación documental inicial de las seis referencias.
- [x] Identificación de ideas aprovechables y límites.
- [x] Propuesta de subsistemas y controles.
- [ ] Auditoría de compatibilidad contra el código actual de la plataforma.
- [ ] Decisiones de arquitectura aprobadas.
- [ ] Implementación por fases.
- [ ] Pruebas y verificación independiente.

**Próximo paso:** realizar la Fase 0 sobre el estado real del repositorio y ajustar esta hoja de ruta antes de escribir código funcional.
