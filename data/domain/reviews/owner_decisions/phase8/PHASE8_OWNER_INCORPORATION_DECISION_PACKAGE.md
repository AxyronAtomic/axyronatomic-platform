# PHASE 8 — Paquete consolidado de decisión independiente de incorporación (Propietario)

**Proyecto:** AXYRON ATOMIC — Autonomous Evolution Engine | **Repositorio:** `AxyronAtomic/axyronatomic-platform` | **Rama:** `master`  
**Generado:** 2026-11-13 | **Estado global:** `PREPARED_BLOCKED` — **ningún permiso modificado por este paquete**.

> **Propósito:** presentar al propietario, en un solo documento, los datos necesarios para conceder o denegar **independientemente** la incorporación de **CISA KEV** y **OpenAI GSM8K**. La decisión `owner_authorization` previa (Fase 6) y `snapshot_verified` **no** son autorización de incorporación. **Silencio, ausencia de respuesta o decisiones anteriores ≠ GRANT.** El sistema permanece bloqueado hasta recibir decisiones expresas y válidas.

---

## 1. Estado actual de permisos (vigente, confirmado, sin cambios)
Fuente: `data/domain/reviews/owner_decisions/source_authorization_status.json` (+ manifests Fase 6/7)

| Fuente | owner_authorization | snapshot_verified | incorporation_authorized | execution_allowed | Estado |
|---|:---:|:---:|:---:|:---:|---|
| **cisa-kev** | `true` | `true` | **`false`** | **`false`** | Owner APPROVE (Fase 6, alcance documentado); incorporación independiente pendiente |
| **openai-gsm8k** | `true` | `true` | **`false`** | **`false`** | Owner APPROVE (Fase 6, alcance documentado); incorporación independiente pendiente |
| **python-docs-examples** | `false` | `false` | **`false`** | **`false`** | **DEFER** (no incorporar) |
| **rust-book-official** | `false` | `false` | **`false`** | **`false`** | Sin autorización |
| **go-official-docs-examples** | `false` | `false` | **`false`** | **`false`** | Sin autorización |
| **github-codeql-query-source** | `false` | `false` | **`false`** | **`false`** | Sin autorización |
| **pysecpatch-72k** | `false` | `false` | **`false`** | **`false`** | Bloqueada (gated, aceptación personal owner) |
| **code-security-vulnerability-dataset** | `false` | `false` | **`false`** | **`false`** | Bloqueada (derechos upstream no resueltos) |
| **cyberset-code-filtered** | `false` | `false` | **`false`** | **`false`** | Bloqueada (licencias mixtas/per-row) |

**Confirmación:** `incorporation_authorized=false` para todas las fuentes. `execution_allowed=false`. No se realizó adquisición, incorporación, corpus definitivo, tokenizer, entrenamiento, publicación ni cambio de permisos.

---

## 2. Expediente completo — CISA KEV (`cisa-kev`)
**Documentos:** `phase8/PHASE8_CISA_KEV_INCORPORATION_DECISION.md`, `phase7/cisa-kev.incorporation_authorization_dossier.json`

| Elemento | Detalle exacto |
|---|---|
| Snapshot / versión | Catálogo oficial KEV `catalogVersion 2026.11.10`, `dateReleased 2026-11-10T19:03:29.8375Z`, count declarado **1779**. ID inmutable: `catalogVersion+dateReleased+SHA256(raw/candidate)`. Feed: `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json` |
| Archivos y hashes SHA-256 | 1) `data/domain/staging/initial_sources_v1/cisa_kev_source.json` (raw, 1,850,831 B) — `41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea`  2) `data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl` (candidate, 2,082,809 B, **1779 registros**) — `02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3` |
| Licencia y evidencia | **CC0-1.0**. Evidencia: `https://www.cisa.gov/sites/default/files/licenses/kev/license.txt` (SHA-256 `b0067899536bce972ba5116151e51e10fac9b1e066a8993e2193a9eb9a1791af`). |
| Alcance comercial (evidencia) | Uso comercial/reutilización permitido para datos KEV cubiertos por CC0 en la medida aplicable; **sin respaldo/endorsement CISA/DHS**; contenido de terceros enlazado no cubierto. |
| Datos incluidos | 1779 registros de metadatos defensivos (CVE, vendor/product, vulnerabilidad, fechas, acción requerida, estado ransomware, notas/CWEs según campos disponibles) derivados del snapshot verificado. |
| Exclusiones | Contenido/referencias de terceros como payload licenciado; sellos/logos CISA/DHS y endorsement; material fuera de alcance defensivo. **No ampliar alcance aprobado.** |
| Atribución/procedencia | Atribución legal no requerida (CC0); procedencia/trazabilidad obligatoria (fuente, snapshot, IDs, URLs, hashes) en manifiestos/sidecars. |
| Tratamiento/deduplicación | Solo archivos/hashes listados; preflights de inventario/licencia/exclusiones; normalización y deduplicación por hash/id con reporte; manifiesto reproducible. |
| Destino y particiones | `cybersecurity_defensive` → `data/domain/corpus_real/cybersecurity_defensive/{train,validation,test}`. Split determinístico seeded de 1779 en train/val/test (ratios/seed registrados). **No ejecutado.** |
| Riesgos | Metadatos (no código seguro/mitigaciones completas); deriva de esquema futura (snapshot fijado); riesgo de incluir payload de terceros si se ignora alcance. |
| Controles | Hashes/snapshot/inventarios fijos, exclusiones, preflights (permisos/hashes/inventarios/licencias-exclusiones/dedup/split/procedencia/manifiesto/logging-recuperación), bloqueo sin autorización independiente. |
| Consecuencias GRANT | Habilita solo registro controlado/auditado futuro de `incorporation_authorized` para CISA KEV en alcance exacto; ejecución posterior solo si todos los preflights PASS y controles vigentes. **No** autoriza entrenamiento/tokenizer definitivo/GPU-créditos/publicación/ejecución inmediata. |
| Consecuencias DENY/revocación | No incorporación; permanece `PREPARED_BLOCKED`; nueva decisión explícita requerida en el futuro; trazabilidad conservada. |

---

## 3. Expediente completo — OpenAI GSM8K (`openai-gsm8k`)
**Documentos:** `phase8/PHASE8_GSM8K_INCORPORATION_DECISION.md`, `phase7/openai-gsm8k.incorporation_authorization_dossier.json`

| Elemento | Detalle exacto |
|---|---|
| Snapshot / revisión | Dataset `openai/gsm8k`, revisión/commit `740312add88f781978c0658806c59bc2815b9866`, config `main`. |
| Archivos y hashes SHA-256 | 1) **Train pool:** `data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl` — **7473 registros**, 7,439,254 B, `67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c` (uso: solo pool para partición interna train/validation).  2) **Test eval-only:** `data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl` — **1319 registros**, 1,333,877 B, `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6` (**EVALUACIÓN ÚNICAMENTE**). |
| Licencia y evidencia | **MIT**. Evidencia: `https://huggingface.co/datasets/openai/gsm8k/raw/740312add88f781978c0658806c59bc2815b9866/README.md` (SHA-256 `a17e882503578c9e324560630e31017617714ee025c87cf4fea6fd916895f3c1`). |
| Alcance comercial (evidencia) | Permitido con preservación de aviso copyright/licencia; dominio estrecho (matemáticas grado escolar). |
| Prohibición absoluta | **Test 1319 NUNCA** para entrenamiento, tokenizer ni selección de vocabulario. |
| Separación / particiones | Train/validation internos determinísticos seeded derivados **solo** del pool 7473 (post-autorización/preflights); test oficial 1319 aislado como evaluación. Ratios/seed registrados. **No ejecutado.** |
| Controles anti-contaminación | Exclusión dura por path/hash de eval-only; sin vocab/filtrado basado en eval-only; dedup solo en pool aprobado; gates de manifiesto/tokenizer afirman aislamiento; procedencia/conteos/hashes registrados. |
| Atribución/procedencia | Preservar aviso MIT/cita y procedencia (dataset, revisión, config, splits, hashes). |
| Destino | `reasoning` → `data/domain/corpus_real/advanced_reasoning/{train,validation}` desde pool aprobado; test eval aislado. |
| Riesgos | Contaminación benchmark; cobertura estrecha; omisión de aviso MIT. |
| Controles | Hashes/revisión fijos, aislamiento eval-only, preflights completos, bloqueo sin autorización independiente. |
| Consecuencias GRANT | Habilita solo registro controlado/auditado futuro de `incorporation_authorized` para GSM8K en alcance exacto; ejecución posterior solo si todos los preflights PASS (incl. anti-contaminación) y controles vigentes. **No** autoriza entrenamiento/tokenizer definitivo/GPU-créditos/publicación/ejecución inmediata. |
| Consecuencias DENY/revocación | No incorporación (ni train pool ni eval-only); permanece `PREPARED_BLOCKED`; nueva decisión explícita requerida; trazabilidad conservada. |

---

## 4. Diferencias de alcance (clave para la decisión)
| Aspecto | CISA KEV | OpenAI GSM8K |
|---|---|---|
| Dominio / tipo | `cybersecurity_defensive`, metadatos defensivos (1779) | `reasoning`, problemas/respuestas matemáticas (7473 train pool + 1319 eval-only) |
| Licencia | CC0-1.0 (sin atribución legal obligatoria; procedencia sí) | MIT (aviso/cita obligatorios) |
| Particiones | Train/val/test desde 1779 elegibles | Train/val **solo** desde pool 7473; **1319 eval-only permanentemente aislados** |
| Riesgo específico | Metadatos/no mitigaciones; terceros enlazados; no endorsement CISA/DHS | Contaminación benchmark train/tokenizer/vocab; cobertura estrecha |
| Exclusión crítica | Payload de terceros / endorsement | Uso de test eval para train, tokenizer o selección de vocabulario (**prohibido**) |

**Independencia:** autorizar CISA KEV **no** autoriza GSM8K, y viceversa. Cada decisión aplica solo a la fuente, snapshot, hashes, archivos y alcance exactos indicados.

---

## 5. Obligaciones y riesgos comunes
- **Obligaciones:** respetar licencias/evidencias, exclusiones y alcance exacto; preservar procedencia/atribución según corresponda; mantener controles de deduplicación, particiones, anti-contaminación (GSM8K) y manifiestos reproducibles; no ampliar fuentes/archivos.
- **Riesgos comunes:** ejecución prematura o ampliación de alcance si se omiten preflights/gates; incorporación sin autorización independiente (prohibida).
- **Límites del sistema:** `PREPARED_BLOCKED`; tokenizer definitivo/corpus definitivo/entrenamiento no construidos/ejecutados; primer entrenamiento real prohibido antes del **1 de diciembre de 2026** y sujeto a autorización expresa independiente adicional.

---

## 6. Decisiones pendientes (solo el propietario)
1. **CISA KEV:** `GRANT` o `DENY` autorización independiente de incorporación (alcance exacto de este paquete) → completar `PHASE8_CISA_KEV_INCORPORATION_DECISION.md`.
2. **OpenAI GSM8K:** `GRANT` o `DENY` autorización independiente de incorporación (alcance exacto de este paquete) → completar `PHASE8_GSM8K_INCORPORATION_DECISION.md`.
- Pendientes fuera de este paquete: autorización independiente de incorporación para cualquier otra fuente (todas siguen `incorporation_authorized=false`); Python Docs **DEFER**; Rust/Go/CodeQL/bloqueadas sin autorización.

---

## 7. Instrucciones exactas para conceder o denegar cada autorización
1. Revise los expedientes y las diferencias de alcance (secciones 2–4) y los documentos individuales:
   - `data/domain/reviews/owner_decisions/phase8/PHASE8_CISA_KEV_INCORPORATION_DECISION.md`
   - `data/domain/reviews/owner_decisions/phase8/PHASE8_GSM8K_INCORPORATION_DECISION.md`
2. Para **cada fuente por separado**, marque **una sola** opción: **GRANT** o **DENY**.
3. Complete: `owner_reference` (verificable), `owner_datetime`, confirmación de coincidencia exacta de snapshot/revisión, hashes, archivos y alcance (`YES` en los campos indicados). Sin coincidencia exacta, **no** debe registrarse GRANT.
4. **GRANT válido significa:** autorización independiente limitada al alcance exacto presentado; permite únicamente su registro controlado/auditado futuro para esa fuente y, después, ejecución sujeta a preflights PASS. **No** implica ejecución inmediata, ni autoriza tokenizer/corpus definitivo/entrenamiento/GPU/créditos/publicación.
5. **DENY válido significa:** denegación explícita de incorporación para esa fuente en ese alcance.
6. **No válido:** silencio, ausencia de respuesta, inferencia desde Fase 6/7, ampliación de fuentes/archivos/alcance, o usar una decisión para la otra fuente.
7. **Validación técnica (previa a cualquier registro controlado futuro):** `training/native/atomic_native/incorporation_authorization.py` debe aceptar solo decisiones explícitas con alcance/hashes/snapshot exactos; rechaza pendientes/silencio, mismatch, ampliaciones y cruces entre fuentes. La validación **no ejecuta incorporación ni modifica estados**.

---

## 8. Referencias de artefactos (trazabilidad)
- Estado: `data/domain/reviews/owner_decisions/source_authorization_status.json`
- Dossiers Fase 7: `data/domain/reviews/owner_decisions/phase7/cisa-kev.incorporation_authorization_dossier.json`, `openai-gsm8k.incorporation_authorization_dossier.json`
- Solicitud/mecanismo Fase 7: `data/domain/reviews/owner_decisions/phase7/PHASE7_INDEPENDENT_INCORPORATION_AUTHORIZATION_REQUEST.md|.json`, `training/native/atomic_native/incorporation_authorization.py`
- Manifiestos/preparación: `data/domain/corpus_real/manifests/phase7/PHASE7_INCORPORATION_PREPARED_PLAN.json`, `PHASE7_READINESS_MANIFEST.json`
- Decisiones Fase 8: `data/domain/reviews/owner_decisions/phase8/PHASE8_CISA_KEV_INCORPORATION_DECISION.md`, `PHASE8_GSM8K_INCORPORATION_DECISION.md`

**Restricciones vigentes:** sin GRANT en nombre del propietario, sin cambios a `incorporation_authorized`/`execution_allowed`, sin adquisición/incorporación/corpus/tokenizer/entrenamiento/pesos/checkpoints, sin GPU/créditos, sin publicación HF, sin cambios a config canónica ni `packages/aee/src/`, sin términos gated, sin despliegue. Sistema `PREPARED_BLOCKED` hasta decisiones expresas.
