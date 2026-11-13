# Fase 7 — Solicitud de autorización independiente de incorporación (CISA KEV + GSM8K)

**Estado:** `PENDING` / `PREPARED_BLOCKED` — **no concedida**.  
**Generado:** 2026-11-13 (artefacto preparado; no registra decisión del propietario).  
**Regla:** la aprobación previa del propietario (`owner_authorization`) y la verificación de snapshot (`snapshot_verified`) **no** equivalen a autorización de incorporación/ejecución. Se requiere una decisión independiente, explícita y verificable.

## Fuentes en alcance solicitado (exclusivo)
1. **CISA KEV** (`cisa-kev`) — dossier: `data/domain/reviews/owner_decisions/phase7/cisa-kev.incorporation_authorization_dossier.json`
   - Snapshot: catalogVersion `2026.11.10`, dateReleased `2026-11-10T19:03:29.8375Z`, count 1779
   - Hashes: raw `41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea` (1,850,831 B), candidate `02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3` (2,082,809 B, 1779 registros)
   - Licencia: CC0-1.0 (evidencia `b0067899536bce972ba5116151e51e10fac9b1e066a8993e2193a9eb9a1791af`)
   - Alcance/exclusiones: metadatos defensivos KEV aprobados; excluir contenido enlazado de terceros como payload; sin respaldo CISA/DHS.
2. **OpenAI GSM8K** (`openai-gsm8k`) — dossier: `data/domain/reviews/owner_decisions/phase7/openai-gsm8k.incorporation_authorization_dossier.json`
   - Snapshot: `openai/gsm8k` rev `740312add88f781978c0658806c59bc2815b9866` (main)
   - Hashes: train `67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c` (7,439,254 B, 7473), test-eval `c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6` (1,333,877 B, 1319)
   - Licencia: MIT (evidencia `a17e882503578c9e324560630e31017617714ee025c87cf4fea6fd916895f3c1`)
   - Alcance/exclusiones: train pool 7473 solo para partición interna train/validation posterior; **test 1319 eval-only NUNCA train/tokenizer/vocab**.

## Fuentes explícitamente fuera de alcance (no autorizadas para incorporación)
- `python-docs-examples`: **DEFER**.
- `rust-book-official`, `go-official-docs-examples`, `github-codeql-query-source`: sin autorización de incorporación.
- `pysecpatch-72k` (gated/aceptación personal owner), `code-security-vulnerability-dataset` (derechos upstream), `cyberset-code-filtered` (licencias mixtas/per-row): **bloqueadas**.

## Permisos separados (deben permanecer verificables)
- `owner_authorization` (CISA/GSM8K: true por Fase 6)
- `snapshot_verified` (CISA/GSM8K: true por Fase 6, hashes re-verificados)
- `incorporation_authorized` (**false** para todas las fuentes actualmente)
- `execution_allowed` (**false**)

## Decisión independiente requerida del propietario
Para cada fuente, el propietario debe conceder o denegar explícitamente la autorización independiente de incorporación indicando:
- `source_id`, decisión `GRANT` o `DENY`, referencia verificable, fecha/hora, alcance exacto aprobado (snapshot + hashes + archivos/registros + exclusiones).
- Confirmación de que entiende particiones, riesgos, obligaciones y consecuencias de revocación.
- Solo `GRANT` con alcance/hashes coincidentes puede habilitar (en un paso separado, explícito y auditado) el cambio futuro de `incorporation_authorized`; este documento/plan **no** realiza ese cambio.

## Plantilla de decisión (a completar por el propietario)
| source_id | decision (GRANT/DENY) | scope_hashes_match (yes/no) | reference | datetime | notes |
|---|---|---|---|---|---|
| cisa-kev | PENDING |  |  |  |  |
| openai-gsm8k | PENDING |  |  |  |  |

**Silencio no es autorización.** No ejecutar adquisición/incorporación/corpus/tokenizer sin autorización independiente concedida, preflights PASS y controles vigentes.
