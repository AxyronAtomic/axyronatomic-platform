# PHASE 8 — Decisión independiente de incorporación: OpenAI GSM8K

**Estado del sistema:** `PREPARED_BLOCKED` | **`incorporation_authorized`: false** | **`execution_allowed`: false**  
**Decisión del propietario (independiente):** `PENDING` — **el silencio o decisiones anteriores NO equivalen a GRANT**. Este documento **no** concede autorización.

## 1. Identificación exacta de la fuente y alcance
- **Fuente:** `openai-gsm8k` — OpenAI GSM8K (main)
- **Estado previo (vigente, sin cambios):** `owner_authorization=true`, `snapshot_verified=true`, `incorporation_authorized=false`
- **Referencia owner aprobación previa (Fase 6, no es autorización de incorporación):** `owner-decision:phase6:2026-11-13:openai-gsm8k:APPROVE`
- **Snapshot exacto:** dataset `openai/gsm8k`, revisión/commit `740312add88f781978c0658806c59bc2815b9866`, config `main`.
- **Alcance exacto autorizado a considerar:** **train pool 7473 registros** únicamente para partición interna train/validation posterior bajo controles anti-contaminación; **test 1319 registros exclusivamente para evaluación**. No se amplía el alcance aprobado anteriormente.

## 2. Archivos, registros y hashes SHA-256 (verificados)
| Rol | Archivo | Registros/Tamaño | SHA-256 | Uso permitido si se autoriza/incorpora |
|---|---|---:|---|---|
| Train pool candidate | `data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl` | 7473 registros, 7,439,254 bytes | `67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c` | Solo pool para partición interna determinística train/validation (post-autorización y preflights) |
| Test eval-only | `data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl` | 1319 registros, 1,333,877 bytes | `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6` | **EVALUACIÓN ÚNICAMENTE — NUNCA train, NUNCA tokenizer, NUNCA selección de vocabulario** |

- **Inventarios/expedientes:** `data/domain/corpus_real/inventories/phase4/openai-gsm8k.verification.json`, `data/domain/reviews/owner_decisions/phase5/openai-gsm8k.final_dossier.json`, `data/domain/reviews/owner_decisions/phase7/openai-gsm8k.incorporation_authorization_dossier.json`

## 3. Licencia, obligaciones, atribución y procedencia
- **Licencia:** `MIT`
- **Evidencia:** `https://huggingface.co/datasets/openai/gsm8k/raw/740312add88f781978c0658806c59bc2815b9866/README.md` (SHA-256 `a17e882503578c9e324560630e31017617714ee025c87cf4fea6fd916895f3c1`)
- **Alcance comercial (según evidencia):** uso comercial permitido sujeto a preservación de aviso de copyright/licencia; cobertura de dominio estrecha (matemáticas grado escolar), no corpus de razonamiento avanzado completo.
- **Obligaciones:** preservar aviso/copyright/licencia MIT y cita/procedencia (dataset, revisión `740312ad...`, config main, splits, hashes) en manifiestos/sidecars.
- **Atribución requerida:** sí (aviso MIT/procedencia).

## 4. Separación train/validation/test, anti-contaminación y destino
- **Prohibición absoluta:** `gsm8k_test_eval_candidate.jsonl` (1319, hash `c142276...`) **no puede usarse** para entrenamiento, tokenizer ni selección de vocabulario.
- **Train pool (si se autoriza e incorpora):** 7473 registros de `gsm8k_train_candidate.jsonl` únicamente.
- **Partición prevista:** train/validation internos determinísticos seeded derivados **solo** del pool 7473 (post-autorización y preflights). Ratios/seed registrados reproduciblemente. **No ejecutado.**
- **Test/evaluación:** split test oficial GSM8K (1319) permanece aislado como artefacto de evaluación.
- **Controles anti-contaminación:** exclusión dura por path/hash del eval-only en inputs de train/validation/tokenizer; sin decisiones de vocabulario/filtrado basadas en eval-only; deduplicación solo dentro del pool aprobado; gates de manifiesto/tokenizer deben afirmar aislamiento; procedencia, conteos y hashes registrados.
- **Destino corpus:** dominio `reasoning` → `data/domain/corpus_real/advanced_reasoning/{train,validation}` desde pool aprobado; test eval aislado (solo tras autorización independiente + preflights PASS).

## 5. Riesgos, controles y consecuencias
- **Riesgos:** contaminación benchmark si test/eval se filtra a train/val/tokenizer; cobertura de dominio estrecha; omisión de aviso MIT/procedencia.
- **Controles:** archivos/hashes fijos y verificados; exclusión eval-only explícita en manifiestos/preflights; uso solo del train pool para derivaciones; preservación MIT; dedup/split/procedencia reproducibles; bloqueo sin autorización independiente.
- **Si GRANT (independiente, dentro de alcance exacto):** habilita únicamente el registro controlado/auditado futuro de `incorporation_authorized` para esta fuente y, **solo después**, ejecución sujeta a todos los preflights PASS y controles vigentes (no autoriza entrenamiento, tokenizer definitivo, GPU/créditos/publicación ni ejecución inmediata por sí sola).
- **Si DENY o revocación antes de ejecución:** no se incorpora ni el train pool ni el eval-only; planes/manifiestos permanecen `PREPARED_BLOCKED`; se requerirá nueva decisión independiente explícita para cualquier solicitud futura; registros de trazabilidad se conservan.

## 6. Decisión independiente del propietario (exclusivamente GRANT o DENY)
> **Instrucciones:** marque UNA opción, complete fecha y referencia expresa verificable, y confirme que snapshot/revisión, hashes, archivos, registros y alcance (incluida prohibición de uso de test para train/tokenizer/vocab) coinciden exactamente. No use esta decisión para otra fuente ni para ampliar archivos/alcance.

- [ ] **GRANT** — Concedo autorización independiente de incorporación **únicamente** para `openai-gsm8k` con revisión `740312add88f781978c0658806c59bc2815b9866` (main) y los 2 archivos/hashes/roles exactos listados (train pool 7473; test 1319 eval-only), dentro del alcance y exclusiones indicados.
- [ ] **DENY** — Deniego la autorización independiente de incorporación para `openai-gsm8k` en este alcance.

| Campo | Valor (completar por el propietario) |
|---|---|
| source_id | `openai-gsm8k` |
| decision | `GRANT` o `DENY` |
| snapshot_revision_match (exacto) | `YES` / `NO` |
| hashes_match (exactos) | `YES` / `NO` |
| scope_match (train 7473 pool; test 1319 eval-only prohibido) | `YES` / `NO` |
| owner_reference (verificable) | |
| owner_datetime | |
| owner_notes (opcional) | |

**Validación requerida:** GRANT sin alcance/hashes/snapshot exactos, o con archivos distintos/ampliados, debe rechazarse por `training/native/atomic_native/incorporation_authorization.py`. Esta decisión **no** autoriza `cisa-kev`.
