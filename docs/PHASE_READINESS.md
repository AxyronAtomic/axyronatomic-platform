# PHASE READINESS — AXYRON ATOMIC

**Corte:** 2026-11-24  
**Objetivo:** dejar las fases técnicamente preparadas para ejecutar pruebas, sin confundir preparación con PASS.

## Estados
- **LISTA PARA PRUEBAS:** implementación suficiente para ejecutar la batería; resultado aún no demostrado.
- **FALTA DESARROLLO:** existe una carencia funcional/técnica antes de la batería final.
- **BLOQUEADA EXTERNA:** código preparado; falta proveedor, entorno, credencial o autorización externa.
- **NO APLICA EN ESTE REPO:** fase perteneciente al repositorio privado del modelo o a una decisión externa.

## Matriz

| Gate | Estado | Qué falta |
|---|---|---|
| G0 Repositorio / supply chain | VERIFICADA LOCALMENTE | CI-equivalente local PASS 2026-11-27 (audit/SBOM/gitleaks/guards); falta CI remota/artefactos en PR. |
| G1 Typecheck / tests / build | VERIFICADA LOCALMENTE | typecheck/test/build/PG integration PASS 2026-11-27; falta CI remota. |
| G2 Web / API | PARCIAL LOCAL | Build web/api y smoke local PASS; falta E2E, accesibilidad y staging. |
| G3 Identidad / permisos | VERIFICADA LOCALMENTE | Tests adversariales base + fixes G6 PASS 2026-11-27; falta adversarial completo en staging. |
| G4 PostgreSQL / persistencia | VERIFICADA LOCALMENTE | SQLite/PG integration + idempotencia migraciones + backup/restore drill local PASS 2026-11-27; falta carga/staging. |
| G5 Artefactos / object storage | DIFERIDA / BLOQUEADA EXTERNA | Postergada por decisión 2026-11-27; retomar después con proveedor real autorizado y prueba multipart/resume/hash/cleanup. No bloquea avances locales. |
| G6 Seguridad / gobernanza | PARCIAL LOCAL | Hardening + adversarial base + gitleaks/audit local PASS 2026-11-27; falta batería completa y staging. |
| G7 AEE 10 motores | VERIFICADA LOCALMENTE | AEE suites/PG orchestration integration PASS 2026-11-27; falta E2E completo en staging. |
| G8 AEE 30 workers | VERIFICADA LOCALMENTE | F2/F3/F7 + worker-queue/db/aee suites PASS 2026-11-27; falta carga/isolation/recovery en entorno representativo. |
| G9 Corpus / tokenizer | NO APLICA EN ESTE REPO | Pertenece al repo privado del modelo. |
| G10 Arquitectura / pipeline modelo | NO APLICA EN ESTE REPO | Pertenece al repo privado del modelo. |
| G11 GPU.ai preflight | BLOQUEADA EXTERNA | Verificación real de GPU.ai, hardware, coste, persistencia y fondos. |
| G12 Autorización entrenamiento | BLOQUEADA EXTERNA | Aprobaciones y evidencia de corpus/configuración. |
| G13 Entrenamiento producción | BLOQUEADA EXTERNA | Ejecución real autorizada en GPU.ai. |
| G14 Evaluación producción | BLOQUEADA EXTERNA | Artefactos reales y autorización independiente. |
| G15 Inferencia privada | BLOQUEADA EXTERNA | Endpoint/modelo/GPU real y pruebas integradas. |
| G16 Comercial / QvaPay | LISTA PARA PRUEBAS | Contrato/endpoint real autorizado y pruebas externas. B1/B2/B4/B5 parcheados localmente (2026-11-27); lookup real B3 y contrato/endpoint real siguen externos. |
| G17 IP / compliance | FALTA DESARROLLO EXTERNO | Licencias, copyright, terceros, términos y model card. |
| G18 Operaciones / despliegue | FALTA DESARROLLO | Staging, observabilidad completa, rollback y drills. |
| G19 Hugging Face privado | BLOQUEADA EXTERNA | G13/G14 + revisión legal + autorización. |
| G20 Integración global | BLOQUEADA POR DEPENDENCIAS | Gates anteriores + E2E global. |

## Próxima batería

1. `npm run typecheck`
2. `npm test`
3. `npm run build --workspaces --if-present`
4. Tests específicos GPU Bridge, DB e inference-agent.
5. Integración PostgreSQL con `TEST_DATABASE_URL` aislada.
6. Corregir solo fallos reproducibles.
7. Repetir sobre el mismo HEAD.
8. Registrar evidencia y promover cada gate según resultado.

## Regla de congelación

Las correcciones AEE ya auditadas quedan congeladas salvo defecto reproducible durante las pruebas. No se declara producción ni PASS externo por inspección estática.
