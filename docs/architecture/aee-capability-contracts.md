# AXYRON ATOMIC — Contratos técnicos para Knowledge, Research, Sandbox y Evaluation

**Fecha:** 2026-11-11  
**Rama:** `research/karpathy-repos-integration`  
**Tipo:** diseño técnico propuesto; no implementación.

## 1. Propósito y límites

Este documento define contratos para completar capacidades de AXYRON ATOMIC reutilizando el AEE actual. Las especialidades rectoras son:

1. Ciberseguridad defensiva: análisis de vulnerabilidades, auditorías, defensa de sistemas, detección de amenazas y herramientas de protección.
2. Ingeniería de software: desarrollo, arquitectura, programación avanzada, depuración y optimización.
3. Razonamiento avanzado: resolución de problemas complejos, análisis lógico, planificación y toma de decisiones.

Investigación, memoria y experimentación son capacidades transversales que apoyan esas especialidades.

**No se implementan aquí endpoints, tablas, workers, conectores, ejecución de código ni cambios de modelo.** Todo contrato es una propuesta que deberá contrastarse con el esquema real y aprobarse antes de implementarse.

## 2. Principios obligatorios

- Reutilizar `packages/aee`, los registros existentes y el pipeline nativo. No crear sistemas paralelos sin ADR aprobado.
- Todo dato externo es no confiable, incluidos repositorios, issues, advisories, documentos y resultados de herramientas.
- Los datos no confiables nunca se interpretan como instrucciones de sistema ni autorizaciones.
- Toda afirmación técnica importante debe poder rastrearse hasta fuente, versión, fecha, hash y método de verificación.
- Separar observación, hipótesis, inferencia, decisión y resultado confirmado.
- Los procesos con efectos secundarios se ejecutan solo en sandbox y con grant de alcance mínimo.
- Ningún agente puede acceder a secretos de producción, modificar políticas, publicar pesos, desplegar, hacer merge a main o gastar GPU sin autorización explícita y separada.
- El VPS actual es temporal. Interfaces de almacenamiento, colas, sandbox y cómputo deben ser portables.
- Los cambios del modelo y las propuestas de código no se promueven automáticamente.

## 3. Knowledge / Memory contract

### 3.1 Propósito

Ampliar la memoria versionada existente para representar conocimiento técnico con procedencia, relaciones, vigencia y estado de verificación. No reemplazar el almacenamiento AEE existente ni asumir una base vectorial.

### 3.2 Entidades lógicas

| Entidad | Campos mínimos |
|---|---|
| KnowledgeItem | id, namespace, domain, kind, title, body/reference, revision, content_hash, status, created_at |
| SourceReference | source_id, uri/repository/path, publisher, retrieved_at, source_revision, content_hash, license_status |
| Claim | claim_id, statement, epistemic_status, confidence, supporting_source_ids, contradicting_claim_ids |
| Relation | from_id, relation_type, to_id, evidence_source_ids |
| Review | reviewer_id, decision, reason, reviewed_at, policy_version |
| Expiry | valid_from, expires_at, revalidation_policy |

Dominios iniciales: `cybersecurity`, `software_engineering`, `advanced_reasoning`, `general_technical`.

Estados epistémicos permitidos: `unreviewed`, `hypothesis`, `inferred`, `supported`, `verified`, `disputed`, `obsolete`, `rejected`.

No convertir `supported` en `verified` solo porque una fuente lo afirme. La verificación requiere un procedimiento definido para el tipo de afirmación.

### 3.3 Operaciones propuestas

- `ingest_candidate`: registra una fuente o candidato sin confiar en su contenido.
- `normalize_candidate`: extrae metadatos y entidades en un proceso aislado.
- `link_evidence`: relaciona una afirmación con evidencias concretas.
- `submit_review`: solicita revisión humana o una verificación reproducible.
- `retrieve`: recupera por dominio, tipo, texto, relaciones y estado epistémico.
- `mark_stale`: marca conocimiento que requiere revalidación.
- `supersede`: crea una nueva revisión sin borrar el historial.
- `export_candidate_manifest`: produce manifiesto de fuentes aprobadas; no crea corpus ni inicia entrenamiento.

### 3.4 Reglas de integridad y privacidad

- Hashes sobre contenido canónico y metadatos relevantes.
- Versionado append-only para revisiones y decisiones.
- Límites de tamaño, MIME, profundidad y tiempo para documentos.
- Redacción de secretos, tokens, PII y credenciales antes de persistencia cuando proceda.
- Retención, expiración, borrado y backup definidos por política; no inferir que append-only significa retención ilimitada.
- Licencia y derechos explícitos: `unknown`, `allowed`, `restricted`, `prohibited`; `unknown` no es permiso.
- Retrieval debe devolver fragmentos con referencias de origen y estado, no texto aislado sin trazabilidad.

### 3.5 Criterios de aceptación

1. Cada resultado recuperado identifica fuente, hash, revisión y estado.
2. Una fuente contradictoria no sobrescribe evidencia previa; crea relación y requiere revisión.
3. Fuente expirada o licencia desconocida no puede exportarse a dataset aprobado.
4. Instrucciones maliciosas incluidas en documentos se tratan como contenido, nunca como órdenes.
5. Las consultas de un tenant/usuario no exponen memorias fuera de su ámbito.
6. Tests cubren duplicados, revisiones concurrentes, contradicciones, expiración, permisos y redacción.

## 4. Research contract

### 4.1 Propósito

Convertir una pregunta en un expediente de investigación reproducible, basado en fuentes y separado de la ejecución experimental.

### 4.2 Esquema lógico

| Entidad | Campos mínimos |
|---|---|
| ResearchTask | id, domain, objective, scope, requester, status, risk_level, created_at |
| ResearchPlan | task_id, question, subquestions, hypotheses, method, constraints, budget |
| ResearchSource | source_id, uri, revision, retrieved_at, hash, publisher, license_status |
| ResearchFinding | finding_id, statement, evidence_refs, confidence, limitations |
| Contradiction | claim_a, claim_b, evidence_refs, resolution_status |
| ResearchReport | task_id, plan_revision, findings, limitations, citations, reproducibility_manifest |
| Approval | actor, scope, decision, expires_at, policy_version |

Estados: `draft`, `awaiting_scope_approval`, `approved`, `collecting`, `analyzing`, `review_required`, `completed`, `blocked`, `failed`.

### 4.3 Flujo requerido

1. Definir objetivo, alcance, activos y restricciones.
2. Clasificar el riesgo y decidir si la tarea es permitida.
3. Crear preguntas e hipótesis falsables.
4. Seleccionar fuentes permitidas y registrar versiones/hash/licencias.
5. Recopilar y resumir evidencia sin ejecutar instrucciones encontradas.
6. Contrastar fuentes, registrar incertidumbre y contradicciones.
7. Producir informe con citas y limitaciones.
8. Solicitar revisión cuando haya afirmaciones de alto impacto o acciones externas.

### 4.4 Restricciones por especialidad

**Ciberseguridad:** análisis de código, configuración, logs y activos propios/autorizados. Cualquier prueba activa requiere alcance aprobado, entorno controlado y límites. Prohibido escanear, explotar o persistir en sistemas de terceros sin autorización demostrable.

**Ingeniería de software:** análisis de repositorios y dependencias en modo lectura inicial; cambios propuestos en rama aislada; no acceder a secretos; no desplegar ni fusionar.

**Razonamiento:** registrar supuestos, alternativas, contraejemplos, evidencia y grado de confianza; distinguir deducción de especulación.

### 4.5 Criterios de aceptación

- Toda conclusión material tiene referencias a fuentes.
- El informe incluye límites, supuestos, contradicciones y fecha de consulta.
- Las fuentes sin licencia/derechos claros no se convierten en datos de entrenamiento.
- Una tarea fuera de alcance se bloquea antes de usar herramientas activas.
- Se puede reproducir qué fuentes y versiones alimentaron cada informe.

## 5. Sandbox contract

### 5.1 Propósito

Proporcionar un límite técnico real entre el agente y el entorno anfitrión. Una bandera `dryRun` o un gate lógico no constituye un sandbox.

### 5.2 Interfaz conceptual

```ts
type SandboxProfile =
  | "static_analysis_readonly"
  | "software_test_isolated"
  | "cyber_lab_isolated"
  | "model_experiment";

interface SandboxRequest {
  taskId: string;
  profile: SandboxProfile;
  sourceArtifactDigest: string;
  requestedTools: string[];
  networkPolicy: "deny" | "allowlisted";
  resourceLimits: {
    wallTimeSeconds: number;
    cpuMillis: number;
    memoryMiB: number;
    diskMiB: number;
    processCount: number;
    outputBytes: number;
  };
  grantId: string;
}

interface SandboxResult {
  runId: string;
  status: "completed" | "blocked" | "timed_out" | "failed";
  artifactDigests: string[];
  logsDigest: string;
  toolchainManifestDigest: string;
  startedAt: string;
  finishedAt: string;
  exitCode: number | null;
}
```

Este es un contrato conceptual, no una API implementada. Los límites deben validarse en el backend/host, no confiar en valores enviados por el agente.

### 5.3 Controles obligatorios

- Aislamiento por proceso/VM/container endurecido según el perfil y el riesgo.
- Usuario sin privilegios; filesystem temporal y de solo lectura para fuentes.
- Sin montaje del socket Docker, credenciales del host, home del operador ni secretos.
- Red denegada por defecto; allowlist solo para dependencias explícitas y registradas.
- Límites de CPU, memoria, disco, procesos, tiempo, salida y coste.
- Herramientas permitidas por perfil; no shell arbitrario general como interfaz por defecto.
- Artefactos de entrada/salida con hash y escaneo.
- Destrucción del entorno temporal al terminar y registro verificable de limpieza.
- Grant autenticado, de alcance limitado, con caducidad, actor, propósito y prevención de replay.
- El sandbox no autoriza por sí mismo merge, deploy, publicación, entrenamiento pagado o acceso a sistemas reales.

### 5.4 Criterios de aceptación

1. Un proceso de prueba no puede leer secretos ni archivos fuera del workspace.
2. Red saliente bloqueada por defecto y probada.
3. CPU, RAM, disco, procesos y duración se limitan efectivamente.
4. Escape de sandbox y escalada de privilegios tienen pruebas negativas.
5. Los resultados incluyen digest de entrada, salida, logs y toolchain.
6. Fallos de limpieza o integridad bloquean la aceptación del resultado.

## 6. Evaluation contract

### 6.1 Propósito

Medir capacidades reales del modelo y de los agentes en las tres especialidades, sin confundir una puntuación local introducida por un usuario con una evaluación independiente.

### 6.2 Entidades

| Entidad | Campos mínimos |
|---|---|
| BenchmarkSuite | id, version, domain, task_schema, scoring_policy, split_manifest |
| EvaluationRun | id, model_revision, code_revision, suite_revision, environment_digest, seed, started_at |
| EvaluationCase | case_id, input_digest, expected_behavior, risk_class, split |
| EvaluationResult | case_id, outcome, score, evidence_refs, tool_trace_digest |
| EvaluationReport | run_id, aggregate_metrics, per_category_metrics, failures, limitations |
| EvidenceEnvelope | report_digest, model_digest, dataset_digest, tokenizer_digest, source_commit, toolchain_digest, signer_id, signature |

### 6.3 Dominios de evaluación

**Ciberseguridad defensiva**
- Detección y clasificación de vulnerabilidades en código vulnerable de laboratorio.
- Mapeo CVE/CWE cuando la evidencia lo permita.
- Precisión, recall, F1, falsos positivos y severidad calibrada.
- Calidad de mitigaciones y pruebas de regresión.
- Robustez frente a instrucciones maliciosas en archivos/logs.

**Ingeniería de software**
- Resolución de bugs con tests ocultos.
- Calidad de patches, regresiones, lint/typecheck/build.
- Comprensión de repositorios y trazabilidad de causa raíz.
- Diseño de APIs y arquitecturas con restricciones.
- Mantenimiento y refactor con límites de cambios.

**Razonamiento avanzado**
- Problemas lógicos y técnicos con solución verificable.
- Planificación bajo restricciones.
- Detección de supuestos inválidos y contraejemplos.
- Consistencia y calibración de confianza.
- Reproducibilidad de resultados.

### 6.4 Integridad de evaluación

- Splits train/validation/test separados y manifiestos inmutables.
- El modelo no recibe respuestas esperadas ni etiquetas ocultas.
- Suite y política de scoring versionadas.
- Métricas por categoría y análisis de fallos, no solo una media global.
- Evaluador independiente del agente que propone el cambio.
- Evidencia firmada por identidad autorizada; hash por sí solo no acredita autoría.
- Claves de firma gestionadas fuera del workspace del agente.
- Comparación contra baseline con umbrales definidos antes de ejecutar.
- No promoción basada en una única métrica agregada ni en reportes no verificables.

### 6.5 Criterios de aceptación

1. Mismo commit, suite, entorno y seed producen resultados reproducibles dentro de tolerancia definida.
2. Test split permanece inaccesible durante ajuste de hiperparámetros.
3. Los reportes contienen métricas por categoría y casos fallidos.
4. Evidencia con firma inválida, identidad desconocida o provenance mismatch se rechaza.
5. La promoción requiere aprobación humana explícita y grants separados.
6. Los benchmarks de seguridad no se ejecutan sobre sistemas de terceros.

## 7. Grants y policy boundary

Los grants deben incluir, como mínimo:

- `grant_id`, actor autenticado, rol, propósito, task_id.
- Acciones y herramientas permitidas.
- Recursos/activos/artefactos autorizados.
- Límites de cómputo, tiempo, red y gasto.
- Fecha de emisión y caducidad.
- Nonce/identificador anti-replay.
- Versión de política y evidencia de aprobación.
- Revocación y registro append-only.

Las acciones críticas se mantienen separadas: autorizar investigación no autoriza ejecutar pruebas activas; autorizar sandbox no autoriza entrenar con GPU pagada; autorizar una propuesta no autoriza merge, deploy ni publicación de pesos.

## 8. Pruebas de contrato mínimas

| Área | Pruebas negativas obligatorias |
|---|---|
| Knowledge | fuente sin licencia, hash alterado, tenant cruzado, prompt injection, contradicción no resuelta, revisión expirada |
| Research | objetivo fuera de alcance, URI no permitida, fuente sin procedencia, presupuesto excedido, instrucción externa maliciosa |
| Sandbox | lectura de secreto, salida de red, escape de workspace, exceso de CPU/RAM/tiempo, proceso persistente |
| Evaluation | test leakage, suite incorrecta, firma inválida, modelo/dataset digest distinto, métrica ausente |
| Grants | grant expirado, replay, actor incorrecto, recurso no incluido, acción fuera del scope, grant revocado |
| Integración | fallo de worker, doble entrega, concurrencia, restart, rollback y recuperación de estado |

## 9. Secuencia de implementación propuesta

1. Revisar esquema Drizzle y migraciones actuales; mapear los campos existentes antes de diseñar nuevas tablas.
2. Añadir ADR que decida extensión de tablas/contratos actuales y estrategia de almacenamiento portable.
3. Completar procedencia y estados epistémicos de Memory/Research.
4. Añadir benchmarks iniciales de las tres especialidades con datasets autorizados y splits seguros.
5. Diseñar e implementar sandbox como componente aislado, con pruebas de escape y límites.
6. Conectar el controlador experimental existente al sandbox y Evaluation mediante grants.
7. Añadir firma asimétrica y verificador independiente de evidencias antes de promoción.
8. Implementar agente de software y análisis defensivo por separado, con permisos mínimos y PR/patch revisable.
9. Ejecutar pruebas reproducibles; documentar resultados reales y límites.
10. Considerar optimización GPU solo después de profiling y autorización.

## 10. Decisiones que requieren aprobación antes de código

- Tecnología de aislamiento (microVM, container endurecido o runner efímero).
- Estrategia de indexación de conocimiento (SQL/full-text primero; vector search solo tras benchmark).
- Proveedores/fuentes autorizadas para advisories y documentación.
- Licencias/derechos y política de retención de corpus.
- Datasets y benchmarks de las tres especialidades.
- Límites de CPU/RAM/duración/red y presupuesto GPU.
- Formato de grants, identidad de firmantes y custodia de claves.
- Si la primera implementación será solo local y sin red o incluirá conectores externos allowlisted.

## 11. Estado

Este documento es **diseño propuesto**. No demuestra que estas capacidades estén implementadas. No se modificaron código funcional, dependencias, migraciones, datos, servicios, GPU, VPS, ramas principales ni pesos del modelo.
