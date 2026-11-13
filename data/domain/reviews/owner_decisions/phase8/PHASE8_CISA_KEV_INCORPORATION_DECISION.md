# PHASE 8 — Decisión independiente de incorporación: CISA KEV

**Estado del sistema:** `PREPARED_BLOCKED` | **`incorporation_authorized`: false** | **`execution_allowed`: false**  
**Decisión del propietario (independiente):** `PENDING` — **el silencio o decisiones anteriores NO equivalen a GRANT**. Este documento **no** concede autorización.

## 1. Identificación exacta de la fuente y alcance
- **Fuente:** `cisa-kev` — CISA Known Exploited Vulnerabilities (KEV)
- **Estado previo (vigente, sin cambios):** `owner_authorization=true`, `snapshot_verified=true`, `incorporation_authorized=false`
- **Referencia owner aprobación previa (Fase 6, no es autorización de incorporación):** `owner-decision:phase6:2026-11-13:cisa-kev:APPROVE`
- **Alcance exacto autorizado a considerar (únicamente):** snapshot oficial KEV `catalogVersion 2026.11.10`, `dateReleased 2026-11-10T19:03:29.8375Z`, `count 1779`, raw + candidate derivado verificados; **metadatos defensivos únicamente**. No se amplía el alcance aprobado anteriormente.

## 2. Snapshot exacto, archivos, registros y hashes SHA-256 (verificados)
| Rol | Archivo | Registros/Tamaño | SHA-256 |
|---|---|---:|---|
| Snapshot oficial raw JSON | `data/domain/staging/initial_sources_v1/cisa_kev_source.json` | 1,850,831 bytes, count declarado 1779 | `41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea` |
| Candidato derivado JSONL | `data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl` | 2,082,809 bytes, 1779 registros | `02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3` |

- **Identificador inmutable:** `catalogVersion+dateReleased+SHA256(raw/candidate)`
- **Feed oficial:** `https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json`
- **Inventarios/expedientes:** `data/domain/corpus_real/inventories/phase4/cisa-kev.verification.json`, `data/domain/reviews/owner_decisions/phase5/cisa-kev.final_dossier.json`, `data/domain/reviews/owner_decisions/phase7/cisa-kev.incorporation_authorization_dossier.json`

## 3. Licencia, obligaciones, atribución y procedencia
- **Licencia:** `CC0-1.0`
- **Evidencia:** `https://www.cisa.gov/sites/default/files/licenses/kev/license.txt` (SHA-256 `b0067899536bce972ba5116151e51e10fac9b1e066a8993e2193a9eb9a1791af`)
- **Alcance comercial (según evidencia):** permitido para datos KEV cubiertos por CC0 en la medida aplicable; **sin respaldo/endorsement de CISA/DHS**; contenido de terceros enlazado no cubierto.
- **Obligaciones/controles:** retener procedencia/trazabilidad (fuente, snapshot, IDs, URLs, hashes); no usar sellos/logos CISA/DHS como endorsement; excluir payload/enlaces de terceros como material licenciado por CISA.
- **Atribución legal requerida:** no (CC0), pero la procedencia es obligatoria por controles del proyecto.

## 4. Datos incluidos, exclusiones, tratamiento y destino en corpus
- **Incluido si se autoriza e incorpora (post-preflights):** 1779 registros de metadatos defensivos KEV (CVE, vendor/product, vulnerabilidad, fechas, acción requerida, estado ransomware, notas/CWEs según campos disponibles) derivados del snapshot verificado.
- **Exclusiones expresas:** contenido/referencias de terceros como payload licenciado; sellos/logos CISA/DHS y cualquier implicación de endorsement; material fuera de alcance defensivo.
- **Tratamiento/deduplicación:** uso exclusivo de archivos/hash identificados; validación de inventarios/licencias/exclusiones; normalización y deduplicación por hash/id de contenido con reporte; manifiesto reproducible con procedencia/hashes.
- **Destino corpus:** dominio `cybersecurity_defensive` → `data/domain/corpus_real/cybersecurity_defensive/{train,validation,test}` (solo tras autorización independiente + preflights PASS).
- **Particiones previstas:** split determinístico seeded de 1779 registros en train/validation/test (ratios/seed registrados en manifiesto reproducible). **No ejecutado.**

## 5. Riesgos, controles y consecuencias
- **Riesgos:** contenido de metadatos (no código seguro/mitigaciones completas); posible deriva de esquema upstream futura (snapshot actual fijado por hash/version); riesgo de incluir payload de terceros si no se aplica el alcance.
- **Controles:** solo archivos/hashes/snapshot listados; preflights de permisos, hashes, inventarios, licencias/exclusiones, dedup, split, procedencia, manifiesto y logging/recuperación; bloqueo sin autorización independiente.
- **Si GRANT (independiente, dentro de alcance exacto):** habilita únicamente el registro controlado/auditado futuro de `incorporation_authorized` para esta fuente y, **solo después**, ejecución sujeta a todos los preflights PASS y controles vigentes (no autoriza entrenamiento, tokenizer definitivo, GPU/créditos/publicación ni ejecución inmediata por sí sola).
- **Si DENY o revocación antes de ejecución:** no se incorpora; planes/manifiestos permanecen `PREPARED_BLOCKED`; se requerirá nueva decisión independiente explícita para cualquier solicitud futura; registros de trazabilidad se conservan.

## 6. Decisión independiente del propietario (exclusivamente GRANT o DENY)
> **Instrucciones:** marque UNA opción, complete fecha y referencia expresa verificable, y confirme que el alcance/hashes/snapshot coinciden exactamente con los indicados arriba. No use esta decisión para otra fuente ni para ampliar archivos/alcance.

- [ ] **GRANT** — Concedo autorización independiente de incorporación **únicamente** para `cisa-kev` con snapshot `catalogVersion 2026.11.10` (2026-11-10T19:03:29.8375Z, 1779) y los 2 archivos/hashes SHA-256 exactos listados en este documento, dentro del alcance y exclusiones indicados.
- [ ] **DENY** — Deniego la autorización independiente de incorporación para `cisa-kev` en este alcance.

| Campo | Valor (completar por el propietario) |
|---|---|
| source_id | `cisa-kev` |
| decision | `GRANT` o `DENY` |
| snapshot_match (exacto) | `YES` / `NO` |
| hashes_match (exactos) | `YES` / `NO` |
| scope_match (sin ampliación) | `YES` / `NO` |
| owner_reference (verificable) | |
| owner_datetime | |
| owner_notes (opcional) | |

**Validación requerida:** GRANT sin alcance/hashes/snapshot exactos, o con archivos distintos/ampliados, debe rechazarse por `training/native/atomic_native/incorporation_authorization.py`. Esta decisión **no** autoriza `openai-gsm8k`.
