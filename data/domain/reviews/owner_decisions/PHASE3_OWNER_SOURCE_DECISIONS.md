# Fase 3 — Decisiones de autorización del propietario por fuente

**Generado:** 2026-11-13  
**Estado global:** 0 fuentes autorizadas para incorporación. **Ninguna fuente ha sido aprobada ni autorizada por el sistema/agente.** El propietario debe registrar explícitamente cada decisión.

## Instrucciones de uso
- Para cada fuente, completar: **Aprobar/Rechazar**, referencia de autorización (`record:<id>` u otra referencia trazable), revisor legal, revisor técnico, snapshot/commit aprobado, alcance aprobado, condiciones aceptadas y fecha.
- Una fuente solo puede marcarse `incorporation_authorized=true` en `source_authorization_status.json` cuando **todos** los estados sean `true`: investigación completada, revisión legal completada, revisión técnica completada, autorización del propietario, snapshot verificado e incorporación autorizada; y no exista bloqueo duro.
- El pipeline de adquisición/corpus/tokenizer debe rechazar cualquier incorporación que no cumpla todos los requisitos.

## Tabla de decisiones (pendientes)

| Fuente | Dominio | Prioridad | Investigación | Revisión legal | Revisión técnica | Autorización owner | Snapshot verificado | Incorporación autorizada | Bloqueo | Decisión owner | Referencia owner | Notas/condiciones |
|---|---|---:|:---:|:---:|:---:|:---:|:---:|:---:|---|---|---|---|
| cisa-kev | cybersecurity_defensive | 1 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Ninguno (procedimental) | PENDIENTE | REQUERIDA | Aprobar snapshot oficial exacto (URL+timestamp+SHA-256+catalogVersion), alcance KEV-only, sin endorsement CISA/DHS. |
| python-docs-examples | software_engineering | 2 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Pin/inventario file-level pendiente | PENDIENTE | REQUERIDA | Fijar commit CPython, inventario Doc ejemplos 3.8.6+ con avisos, excluir terceros/no claros. |
| openai-gsm8k | reasoning | 3 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Pin revisión/split plan | PENDIENTE | REQUERIDA | Fijar revisión HF, mantener test/eval fuera de train/tokenizer, retener aviso MIT/cita. |
| go-official-docs-examples | software_engineering | 4 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Snapshot/inventario pendiente | PENDIENTE | REQUERIDA | Fijar snapshot/commit y alcance CC-BY prosa / BSD código; excluir terceros/assets. |
| rust-book-official | software_engineering | 4 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Commit/inventario pendiente | PENDIENTE | REQUERIDA | Fijar commit, conservar LICENSE-APACHE/MIT/COPYRIGHT, inventario terceros. |
| pysecpatch-72k | cybersecurity_defensive | 6 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | **GATED: aceptación personal owner requerida** | PENDIENTE/BLOQUEADA | REQUERIDA | Owner debe aceptar términos gated HF personalmente antes de acceso/descarga; no adquirir antes. |
| github-codeql-query-source | cybersecurity_defensive | 7 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Inventario completo/truncado pendiente | PENDIENTE | REQUERIDA | Usar solo commit pin, inventario completo in-scope .ql/.qll first-party, excluir CLI/vendor/third-party/tests/docs/gen. |
| cyberset-code-filtered | cybersecurity_defensive | 8 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | Mixto por fila / clearance pendiente | PENDIENTE | REQUERIDA | Solo subconjunto filtrado con clearance por fila/revisión, excluir non-commercial/unknown; copyleft separado. |
| code-security-vulnerability-dataset | cybersecurity_defensive | 9 | ✅ | ⬜ | ⬜ | ⬜ | ⬜ | ⬜ | **DERECHOS UPSTREAM NO RESUELTOS** | PENDIENTE/BLOQUEADA | REQUERIDA | No adquirir/incorporar hasta clearance por tier/registro, pin y evidencia; Apache-2.0 de dataset no limpia upstream. |

## Fuentes excluidas (D) — mantener excluidas salvo nueva evidencia
- `irds-codesearchnet`, `owasp-benchmark-java-python`, `securecode-cc-by-nc-sa`, `patchwork-cve`, `morefixes-cve-fix-commits`.
- Requieren nueva evidencia + revisión legal/técnica + autorización explícita del propietario antes de cualquier reconsideración.

## Registro técnico de estados
- Archivo canónico: `data/domain/reviews/owner_decisions/source_authorization_status.json`
- Cualquier cambio de estado debe ser trazable (quién, cuándo, evidencia/referencia). No se deben autoaprobar estados.
