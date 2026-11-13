# PHASE 9 — Registro controlado de autorizaciones GRANT del propietario

**Generado:** 2026-11-13T00:00:00Z  
**Referencia (expresa, conversación):** “Decisiones expresas del propietario comunicadas el 13 de noviembre de 2026 en esta conversación”. No se inventan firmas, identificadores externos ni referencias documentales inexistentes.  
**Estado:** GRANTs independientes **validados** y registrados en artefactos de Fase 9. **Transición de estado auditada pendiente** (mecanismo existente no realiza transición sin ejecución). **Ejecución bloqueada.**

## 1. Decisiones expresas independientes
| Fuente | Decisión | Fecha ref. | Referencia | Independiente |
|---|---|---|---|---|
| `cisa-kev` | **GRANT** | 2026-11-13 | `owner-conversation-2026-11-13-fase9-cisa-kev-grant` | Sí (no concede permisos a otra fuente) |
| `openai-gsm8k` | **GRANT** | 2026-11-13 | `owner-conversation-2026-11-13-fase9-openai-gsm8k-grant` | Sí (no concede permisos a otra fuente) |

## 2. Expedientes Fase 8 validados (snapshots/archivos/hashes/inventarios/licencias/alcances exactos)
- `data/domain/reviews/owner_decisions/phase8/PHASE8_CISA_KEV_INCORPORATION_DECISION.md`
- `data/domain/reviews/owner_decisions/phase8/PHASE8_GSM8K_INCORPORATION_DECISION.md`
- `data/domain/reviews/owner_decisions/phase8/PHASE8_OWNER_INCORPORATION_DECISION_PACKAGE.md`
- Verificación local de archivos/hash/tamaño/registros: **coinciden** (CISA raw/candidate, GSM8K train/test).

## 3. Resultado de validación por fuente (mecanismo `training/native/atomic_native/incorporation_authorization.py`)
### CISA KEV (`cisa-kev`)
- Solicitud: `phase9/cisa-kev.grant_request.json` | Resultado: `phase9/cisa-kev.grant_validation.json`
- **grant_eligible: true**, blockers: `[]`, scope_validated: true, execution_allowed: **false**, state_change_applied: **false**
- Snapshot: `catalogVersion 2026.11.10`, `dateReleased 2026-11-10T19:03:29.8375Z`, count 1779
- Archivos/registros autorizados (alcance exacto, sin ampliación):
  - `data/domain/staging/initial_sources_v1/cisa_kev_source.json` — SHA-256 `41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea`
  - `data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl` — 1779 registros, SHA-256 `02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3`
- Licencia: CC0-1.0. Exclusiones/condiciones: metadatos defensivos únicamente; excluir payload/enlaces terceros; sin endorsement CISA/DHS; respetar atribución/procedencia/no-endorsement.

### OpenAI GSM8K (`openai-gsm8k`)
- Solicitud: `phase9/openai-gsm8k.grant_request.json` | Resultado: `phase9/openai-gsm8k.grant_validation.json`
- **grant_eligible: true**, blockers: `[]`, scope_validated: true, execution_allowed: **false**, state_change_applied: **false**
- Snapshot: `openai/gsm8k`, rev `740312add88f781978c0658806c59bc2815b9866`, config `main`
- Archivos/registros autorizados (alcance exacto, sin ampliación):
  - `data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl` — 7473 registros (train pool, partición interna posterior), SHA-256 `67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c`
  - `data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl` — 1319 registros (**eval-only: PROHIBIDO train/tokenizer/selección vocabulario**), SHA-256 `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6`
- Licencia: MIT. Exclusiones/condiciones: separación anti-contaminación estricta, preservar aviso/cita MIT.

## 4. Transiciones de estado (auditadas)
| Fuente | owner_authorization | snapshot_verified | incorporation_authorized (solicitado) | Transición realizada | Motivo |
|---|---:|---:|---:|---|---|
| cisa-kev | true (mantener/registrado) | true (mantener) | true solicitado | **NO (PENDIENTE)** | El mecanismo existente (`incorporation_authorization.py`) solo valida y declara `state_change_applied=false`; no provee transición auditada de estados sin ejecución. `source_authorization.set_state` no es la transición auditada prevista de incorporación. No se editaron estados directamente para simular autorización validada. |
| openai-gsm8k | true (mantener/registrado) | true (mantener) | true solicitado | **NO (PENDIENTE)** | Igual que cisa-kev. |

**Estados finales en `data/domain/reviews/owner_decisions/source_authorization_status.json` (sin cambios por Fase 9):** cisa-kev `owner_authorization=true, snapshot_verified=true, incorporation_authorized=false`; openai-gsm8k `true,true,false`; python-docs-examples `DEFER`, `incorporation_authorized=false`; resto sin autorización. **Todas las fuentes: `incorporation_authorized=false`.**

## 5. Ejecución (bloqueada)
- `execution_allowed`: **false**
- Adquisición: **NO EJECUTADA** | Incorporación: **NO EJECUTADA** | Construcción corpus: **NO EJECUTADA** | Construcción tokenizer: **NO EJECUTADA**
- Permisos concedidos/validados (GRANT) ≠ orden de ejecución. Separación inequívoca mantenida.

## 6. Trazabilidad
- Auditoría: `phase9/PHASE9_AUTHORIZATION_AUDIT.json`
- Registro JSON: `phase9/PHASE9_OWNER_GRANT_REGISTRATION.json`
- Validaciones: `phase9/cisa-kev.grant_validation.json`, `phase9/openai-gsm8k.grant_validation.json`
- Status file (sin cambios Fase 9): `data/domain/reviews/owner_decisions/source_authorization_status.json`
