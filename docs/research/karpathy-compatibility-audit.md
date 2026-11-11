# Auditoría de compatibilidad: referencias de Karpathy vs. AXYRON ATOMIC

**Fecha:** 2026-11-11  
**Repositorio auditado:** `AxyronAtomic/axyronatomic-platform`  
**Rama de trabajo:** `research/karpathy-repos-integration`  
**Base comparada:** `main`  
**Tipo de auditoría:** inspección estática de documentación, árbol Git y archivos de implementación.  
**No realizada:** ejecución de tests, CI, escaneo dinámico, pruebas de penetración, ejecución GPU ni validación de servicios desplegados.

## 1. Dictamen ejecutivo

**No conviene implementar los seis proyectos como dependencias ni crear seis subsistemas paralelos.** El repositorio ya contiene una parte considerable de las ideas que motivaron la investigación: pipeline de entrenamiento nativo, registro de experimentos, memoria, investigación, evaluación, evolución, recuperación inicial y controles de aprobación.

El mayor valor de las referencias externas es completar brechas concretas y mejorar la metodología, no duplicar módulos existentes.

La especialidad que debe orientar cualquier adaptación es:
1. Ciberseguridad: análisis de vulnerabilidades, auditorías, defensa, detección de amenazas y herramientas de protección.
2. Ingeniería de software: desarrollo, arquitectura, programación, depuración y optimización.
3. Razonamiento avanzado: resolución de problemas, análisis lógico, planificación y toma de decisiones.

La investigación, la memoria y la experimentación son capacidades habilitadoras de esas especialidades; no sustituyen la especialización principal.

**Resultado global:** compatibilidad arquitectónica alta, pero integración funcional de los patrones de Karpathy todavía parcial. La plataforma tiene bases locales importantes; no hay evidencia en esta auditoría de un agente de investigación/ingeniería/ciberseguridad autónomo y operativo de extremo a extremo.

## 2. Alcance y evidencias inspeccionadas

Se revisaron:
- `README.md`, `ROADMAP.md`, `ARCHITECTURE.md`, `SECURITY.md`.
- `docs/PHASE0_AUDIT.md`, `docs/security/THREAT_MODEL.md`, `docs/security/SAFE_VALIDATION_PLAN.md`.
- `docs/model-native/AXYRON_AEE_IMPLEMENTATION_AUDIT.md`.
- `docs/model-native/AXYRON_AEE_PROGRESS_2026-11-10.md`.
- `docs/model-native/PHASE11_EXECUTION_REPORT_2026-11-10.md`.
- `packages/aee/src/`, en particular memoria, registro de motores y policy gates.
- `apps/api/src/routes/aee.ts`.
- `training/native/atomic_native/` y `training/native/evolution_engine/`.
- Árbol completo de Git de `main` (461 entradas) y documentos de la rama de investigación.

La inspección del código confirma la existencia de componentes y contratos, pero **no sustituye ejecutar las pruebas** ni demuestra comportamiento en producción.

## 3. Inventario real de capacidades existentes

| Capacidad | Estado en el repositorio | Evidencia / límite |
|---|---|---|
| Entrenamiento de modelo nativo | **Parcial implementado** | `training/native/atomic_native/`: Transformer PyTorch, tokenizer byte-BPE, corpus/manifiestos, trainer, checkpoints, evaluación y CLI. Sin entrenamiento real ni GPU verificada. |
| Pipeline de entrenamiento/evaluación | **Parcial implementado** | Hay flujo local y smoke tests documentados. Faltan campañas reales, mediciones de hardware y benchmark independiente. |
| Registro de experimentos | **Parcial implementado** | `training/native/evolution_engine/experiment.py`, `registry.py` y tests asociados: specs deterministas, revisiones y eventos locales. Sin scheduler multi-host ni ciclo autónomo completo. |
| Memoria AEE | **Parcial implementado** | `packages/aee/src/memory/memory.ts` y motor nativo `memory.py`; almacenamiento local/versionado y procedencia inicial. No equivale a LLM Wiki completa ni demuestra retrieval semántico evaluado, indexación externa o servicio distribuido. |
| Investigación AEE | **Parcial implementado** | `research.py`, APIs y registros locales. No se verificó un colector de fuentes externas robusto, rastreo/crawling, evaluación de credibilidad ni ingestión autónoma segura. |
| Learning Engine | **Parcial implementado** | Propuestas vinculadas a fuentes aprobadas y candidatos de dataset basados en manifiestos. No hay aprendizaje continuo validado ni cambios de pesos autónomos. |
| Evaluation Engine | **Parcial implementado** | Informes y comparaciones locales/validation-only. Falta benchmark de dominio completo, evaluación adversarial independiente y evidencia autenticada de extremo a extremo. |
| Evolution Engine | **Parcial implementado** | Linaje, crecimiento limitado, champion/promotion requests y gates. No hay ciclo integral de mejora ni rollback operativo probado. |
| Recovery Engine | **Parcial implementado** | Planner conservador que recomienda acciones; no inspecciona y recupera infraestructura por sí solo. |
| Gobernanza AEE | **Implementada localmente con límites** | `packages/aee/src/policies/gates.ts`: bloqueos para side effects reales y auto-modificación de políticas. La API AEE requiere autenticación y rol admin; acciones coordinadas se envían en dry-run. No es una autorización de producción distribuida ni una identidad criptográfica de operador. |
| Seguridad de la plataforma | **Parcial implementada** | Threat model STRIDE, middleware auth/admin, rate-limit básico, auditoría, controles GPU Bridge y workflow de seguridad. `SECURITY.md` mantiene controles productivos pendientes. |
| Especialización en ciberseguridad | **No verificada como capacidad del modelo** | Hay seguridad de la propia plataforma, pero no se identificó un subsistema especializado completo para análisis de CVE/CWE, SAST/DAST, análisis de malware, detección de amenazas o gestión de vulnerabilidades. |
| Ingeniería de software autónoma | **No verificada como agente integrado** | La plataforma tiene repositorio, CI y componentes de ingeniería; no se encontró evidencia suficiente de un agente autónomo que inspeccione, modifique, pruebe y proponga PRs con sandbox y permisos mínimos. |
| Razonamiento avanzado medido | **No verificado** | Existen pruebas y métricas de entrenamiento, pero no se identificó un benchmark de razonamiento específico, reproducible y de dominio. |
| Optimización CUDA de bajo nivel | **Ausente como integración** | No se identificó un backend C/CUDA derivado de llm.c. |
| Motor educativo de autodiferenciación | **Ausente; no necesario para runtime** | No se identificó micrograd integrado. Su valor es didáctico, no una brecha de producto. |

### Importante: seguridad de la plataforma no es lo mismo que especialización del modelo

Los controles de autenticación, RBAC, webhooks, workers, auditoría y CI protegen AXYRON como software. No demuestran que el modelo sepa auditar código, encontrar vulnerabilidades o detectar amenazas. Esa capacidad necesita datos autorizados, herramientas especializadas, benchmarks y pruebas de seguridad propios.

## 4. Compatibilidad con cada referencia

### 4.1 autoresearch — **ADAPTAR; prioridad P1**

**Ya existe:** contratos de experimentos, registro, métricas, evaluación, comparación de candidatos, policy gates y componentes de evolución.

**Brecha real:** falta un controlador experimental que convierta una tarea autorizada en hipótesis, plan, cambios aislados, ejecuciones acotadas, evaluación contra baseline y decisión reproducible.

**Aprovechar:**
- Formato declarativo de experimento y objetivo medible.
- Baseline inmutable y criterio de mejora/no regresión.
- Presupuesto duro de tiempo, CPU/GPU, memoria, intentos y coste.
- Registro de diff, commit, configuración, dataset, herramientas, logs y métricas.
- Descartar automáticamente resultados peores dentro del sandbox; nunca promover a producción automáticamente.
- Para ciberseguridad, experimentar solo sobre laboratorios/activos propios o autorizados y datasets permitidos.

**No duplicar:** el registro y los contratos de experimentos existentes. El nuevo trabajo debe conectarse con ellos.

### 4.2 nanochat — **USAR COMO REFERENCIA; prioridad P1**

**Ya existe:** pipeline nativo PyTorch, tokenizer propio, ingestión/manifiestos, trainer, checkpoints y evaluación.

**Brecha real:** robustez, ergonomía del pipeline, benchmarks completos, evaluación por dominio y escalado distribuido medido.

**Aprovechar:**
- Organización clara de etapas y comandos.
- Configuraciones reproducibles por tamaño/experimento.
- Separación estricta entre entrenamiento, validación y test.
- Métricas de entrenamiento e inferencia comparables.
- Runbooks para reproducir resultados.

**No duplicar:** no crear una segunda fábrica de modelos ni reemplazar la arquitectura nativa por nanochat. No importar pesos, tokenizer, corpus ni dependencias de otro modelo contra la decisión de identidad nativa.

### 4.3 LLM Wiki — **ADAPTAR; prioridad P1**

**Ya existe:** memoria local con versiones, hash, namespace, tipo, clave, etiquetas y fuente; registros de investigación y eventos AEE.

**Brecha real:** conocimiento conectado y recuperable con calidad medida; relaciones explícitas entre entidades; revisión de obsolescencia/contradicciones; búsqueda semántica evaluada; procedencia por afirmación.

**Aprovechar:**
- Documentos y páginas de conocimiento enlazados.
- Esquemas para CVE, CWE, CAPEC, técnicas defensivas, lenguajes, frameworks, APIs, arquitecturas, decisiones e hipótesis.
- Estados separados: confirmado, hipótesis, inferencia, disputado y obsoleto.
- Fuente, fecha de consulta, versión, hash, licencia/derechos y confianza.
- Detección de duplicados, contradicciones y referencias caducadas.
- Protección frente a prompt injection en contenido externo.

**No duplicar:** mantener `packages/aee` como interfaz de memoria y ampliar su contrato; no crear otro almacén paralelo sin una decisión de arquitectura.

### 4.4 nanoGPT — **REFERENCIA EDUCATIVA; prioridad P2**

**Ya existe:** implementación Transformer nativa y pruebas.

**Aprovechar:** comparar conceptos y estudiar una implementación GPT compacta para revisar atención, bloques y entrenamiento.

**No hacer:** no introducir nanoGPT como dependencia central ni abrir un segundo pipeline legado.

### 4.5 llm.c — **APLAZAR; prioridad P3**

**Ya existe:** trainer PyTorch y utilidades de estimación/hardware.

**Brecha real:** profiling real que demuestre cuellos de botella y hardware CUDA autorizado para comparar alternativas.

**Aprovechar después:** estudiar kernels, profiling, memoria y operaciones C/CUDA solo cuando haya GPU compatible, benchmark de referencia y presupuesto aprobado.

**No hacer:** no copiar código CUDA ahora ni asumir que llm.c resuelve entrenamiento distribuido a 250B.

### 4.6 micrograd — **ESTUDIO; prioridad P3**

**Ya existe:** entrenamiento PyTorch, autograd y pruebas de modelo.

**Aprovechar:** recurso educativo para explicar y verificar gradientes/backpropagation mediante ejemplos pequeños.

**No hacer:** no incorporarlo al runtime ni reemplazar PyTorch.

## 5. Brechas prioritarias para las tres especialidades

### A. Ciberseguridad

**Estado actual:** controles defensivos de la plataforma parcialmente implementados; especialización funcional del modelo no demostrada.

**Capacidades que faltan por diseñar/evaluar:**
1. Ingesta versionada de advisories y fuentes de vulnerabilidades autorizadas.
2. Normalización y relaciones CVE ↔ CWE ↔ CAPEC ↔ paquetes/versiones ↔ mitigaciones.
3. Análisis estático de código y dependencias mediante herramientas seleccionadas y aisladas.
4. Triage de hallazgos con evidencia, severidad, explotabilidad y falsos positivos.
5. Generación de recomendaciones y parches en ramas/sandbox, con pruebas y revisión humana.
6. Detección defensiva y análisis de logs/indicadores con datos sintéticos o autorizados.
7. Benchmarks de precisión, recall, falsos positivos, cobertura y reproducibilidad.

No se debe añadir ejecución ofensiva abierta ni escaneo de terceros. Cada prueba necesita alcance, autorización, entorno aislado y registro.

### B. Ingeniería de software

**Estado actual:** plataforma modular, API, pruebas y CI existentes; agente de ingeniería autónoma no demostrado.

**Capacidades que faltan por diseñar/evaluar:**
1. Indexación segura del repositorio y mapa de dependencias.
2. Análisis de incidencias y trazado de causa raíz con evidencia de archivos/tests.
3. Propuestas de cambios en ramas aisladas, nunca commits directos a `main`.
4. Ejecución de tests, lint, typecheck, build y análisis de seguridad dentro de sandbox.
5. Revisión de diff, regresiones, compatibilidad, rendimiento y deuda técnica.
6. Preparación de PR con explicación, evidencia y rollback.
7. Benchmark de tareas de programación, depuración, refactor y diseño.

### C. Razonamiento avanzado

**Estado actual:** hay infraestructura de experimentación y evaluación general, pero no evidencia suficiente de medición especializada.

**Capacidades que faltan por diseñar/evaluar:**
1. Descomposición de problemas y planificación por etapas.
2. Uso explícito de hipótesis, supuestos, restricciones y alternativas.
3. Verificación de resultados mediante herramientas y pruebas.
4. Calibración de confianza e identificación de incertidumbre.
5. Revisión de contraejemplos y detección de contradicciones.
6. Benchmarks reproducibles de lógica, planificación, depuración y razonamiento técnico.
7. Evaluación de robustez frente a instrucciones maliciosas y datos contradictorios.

## 6. Decisiones: reutilizar, adaptar, aplazar o descartar

| Referencia / idea | Decisión | Motivo |
|---|---|---|
| autoresearch: ciclo experimental | **Adaptar** | El registro existe; falta el controlador seguro de ciclo completo. |
| autoresearch: edición/ejecución libre | **Descartar** | Permisos amplios incompatibles con la gobernanza de AXYRON. |
| nanochat: etapas de entrenamiento | **Reutilizar como referencia** | El pipeline nativo ya existe; mejorar su organización y evaluación. |
| nanochat: copiar el modelo/código como base | **Descartar** | Preservar identidad y arquitectura nativas. |
| LLM Wiki: memoria enlazada | **Adaptar** | Ampliar memoria AEE existente sin duplicar almacenamiento. |
| nanoGPT | **Estudio** | Referencia didáctica; no aporta una brecha central nueva. |
| llm.c | **Aplazar** | Depende de profiling y GPU compatible autorizada. |
| micrograd | **Estudio** | Valor educativo; no justifica dependencia de producción. |

## 7. Arquitectura de integración recomendada

La integración debe extender los componentes existentes:

- **Knowledge layer:** ampliar Memory/Research AEE con entidades, relaciones, procedencia, estado de verificación y retrieval evaluado.
- **Research & Experiment controller:** coordinar Research → hipótesis → Experiment Registry → Sandbox → Evaluation → propuesta de cambio.
- **Security capability layer:** herramientas de análisis estático/dependencias, triage y pruebas defensivas bajo alcance autorizado.
- **Software engineering capability layer:** análisis de repositorio, generación de patch, suite de pruebas y propuesta de PR.
- **Reasoning/evaluation layer:** benchmarks versionados, verificación por herramientas, calibración y pruebas adversariales.
- **Model lifecycle:** seguir usando el pipeline nativo existente; no crear otro trainer.
- **Governance:** mantener permisos mínimos, grants explícitos, presupuesto, logs, revisión humana, no secretos en agentes y rollback.

### Flujo objetivo

```text
Tarea de ciberseguridad / software / razonamiento
                     |
                     v
        Plan + alcance + análisis de riesgo
                     |
                     v
       Memoria y fuentes con procedencia
                     |
                     v
       Hipótesis + experimento reproducible
                     |
                     v
        Sandbox aislado y con presupuesto
                     |
                     v
        Evaluación independiente / baseline
                     |
          +----------+----------+
          |                     |
       No mejora              Mejora
          |                     |
     Registrar/descartar   Evidencia y propuesta
                                |
                                v
                       Revisión humana / PR
                                |
                                v
                       Memoria versionada
```

## 8. Riesgos, dependencias y restricciones

1. **Duplicación:** no crear Memory, Research, Experiment, Evaluation o Training paralelos a los actuales.
2. **Confianza en evidencia:** SHA-256 prueba identidad de bytes, no autoría ni veracidad. HMAC local tampoco equivale a firma asimétrica ni a verificación independiente.
3. **Autorización:** los gates locales no bastan como control distribuido de producción; se necesitan grants autenticados, acotados, expirables y auditables.
4. **Sandbox:** separar código y datos no confiables; red saliente bloqueada por defecto; límites duros y limpieza al finalizar.
5. **Prompt injection y envenenamiento:** fuentes externas son datos no confiables; no deben convertirse en instrucciones del sistema ni en corpus sin revisión.
6. **Licencias:** antes de copiar código o datos, verificar licencia exacta, dependencias y obligaciones de atribución/distribución de cada fuente.
7. **Portabilidad:** almacenamiento, cómputo, sandbox y colas deben tener interfaces sustituibles; no depender permanentemente del VPS.
8. **GPU y coste:** no ejecutar campañas, reservar GPU ni incurrir en gasto sin autorización separada.
9. **Modelo 250B:** la meta sigue siendo futura; estos proyectos no demuestran su viabilidad ni reemplazan diseño distribuido y mediciones.
10. **Producción:** ninguna capacidad local o mock debe describirse como validada en servicio real.

## 9. Secuencia de trabajo propuesta

| Orden | Entrega | Resultado exigido |
|---:|---|---|
| 0 | Cerrar esta auditoría y reconciliar documentos | Matriz de capacidades con rutas, estado y brechas; corregir fuentes de verdad contradictorias. |
| 1 | Memoria/Research de dominio | Esquemas de ciberseguridad, software y razonamiento con procedencia y retrieval evaluable. |
| 2 | Evaluación de especialidad | Benchmarks versionados de ciberseguridad defensiva, ingeniería y razonamiento. |
| 3 | Sandbox y controlador experimental | Ejecución aislada, presupuesto, grants, artefactos y reproducibilidad. |
| 4 | Agente de ingeniería de software | Cambios en ramas, pruebas automáticas y PR revisable; sin merge autónomo. |
| 5 | Agente de análisis defensivo | Triage de vulnerabilidades, evidencias y recomendaciones dentro de alcance autorizado. |
| 6 | Ciclo integrado AEE | Investigación → experimento → evaluación → propuesta; sin auto-promoción ni auto-publicación. |
| 7 | Optimización GPU | Solo tras profiling, hardware compatible y autorización de presupuesto. |

## 10. Inconsistencias documentales que deben resolverse

1. El `README.md` de la rama principal identifica el repositorio actual como `AxyronAtomic/axyronatomic-platform`, pero también conserva una línea que señala `korzadi/axyronatomic-platform` como repositorio de código.
2. `docs/PHASE0_AUDIT.md` todavía identifica `korzadi/axyronatomic-platform` y describe un estado anterior de acceso al modelo; debe reconciliarse con el README y la evidencia actual sin borrar el historial.
3. Algunas notas de progreso hablan de `master`, mientras el repositorio informa `main` como rama por defecto. Debe fijarse una única convención vigente.
4. El informe de auditoría AEE inicial y el progreso posterior reflejan cortes distintos: los motores Memory y Research pasaron de ausentes/stubs a primitivas locales. Debe mantenerse la fecha y SHA de cada corte al actualizar estados.
5. La documentación general de arquitectura conserva referencias SaaS/ATOMIC 2 antiguas; las nuevas decisiones del modelo nativo y sus especialidades deben tener precedencia explícita y coherente.

No se corrigieron estas inconsistencias en esta auditoría para preservar el alcance y evitar reescribir historial sin revisión.

## 11. Veredicto final

- **Mayor reutilización inmediata:** AEE Memory/Research/Experiment/Evaluation existentes y el pipeline nativo de entrenamiento.
- **Mayor brecha funcional:** sandbox + controlador experimental seguro; capacidades demostrables de ciberseguridad, ingeniería de software y razonamiento; retrieval de conocimiento verificable.
- **Integraciones que no deben hacerse ahora:** copiar seis repositorios completos, añadir nanoGPT/micrograd al runtime, incorporar llm.c sin GPU/profiling o desplegar agentes con permisos libres.
- **Estado de esta entrega:** auditoría estática documentada. No se ejecutaron tests ni se modificó código funcional, dependencias, infraestructura o modelo.

**Recomendación:** aprobar primero la reconciliación documental y el diseño de los contratos de Knowledge/Research/Sandbox/Evaluation. Solo después implementar una brecha por vez, reutilizando los módulos actuales y exigiendo pruebas específicas.
