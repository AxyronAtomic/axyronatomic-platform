# MITRE ATT&CK STIX v20.1 — Términos y guía de integración (2026-11-15)

## Snapshot
- Archivo: `data/domain/snapshots/mitre-attack-stix-v20.1-2026-11-15.tar.gz`
- SHA-256: `d90b67ce8f9a9e862b39c44e107e2712d292b9caa7ee4afba547ad4b7b25cf79`
- Origen: `https://github.com/mitre-attack/attack-stix-data` tag `v20.1` (commit `f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7`)

## Términos de uso (resumen operativo; verificar texto vigente)
Fuente oficial: https://attack.mitre.org/resources/terms-of-use/

Puntos a tratar como **obligatorios** en cualquier uso/distribución derivados (salvo texto contrario del sitio en la fecha de revisión):
- **Atribución**: acreditar claramente a **MITRE ATT&CK®** (y a MITRE según corresponda) como fuente. En registros del corpus incluir `provenance` con URL MITRE y nota de atribución en metadatos.
- **No respaldo**: no afirmar ni implicar que MITRE respalda tu producto, modelo o uso.
- **Respeto a marcas**: usar nombres/marcas de acuerdo con las políticas de MITRE (evitar uso engañoso).
- **Contenido STIX**: los datos ATT&CK se publican para uso comunitario bajo esos términos; antes de redistribuir públicamente grandes volúmenes procesados, confirma si hay restricciones adicionales en la página de Terms of Use actual.
- **Este proyecto**: los snapshots se guardan en repositorio privado/controlado para **preparación de corpus** bajo aprobación del owner registrada en `source_authorization_status.json` (`mitre-attack-stix-data`, `owner_decision` puede estar PENDING hasta verificación formal de términos por el owner). No publicar datasets/pesos derivados sin revisar compatibilidad.

## Registro recomendado en corpus (JSONL normalizado)
- `source_id`: `mitre-attack-stix-data`
- `source`: `MITRE ATT&CK (STIX 2.x)`
- `license`: `MITRE ATT&CK Terms of Use` (y en `text`/`provenance` enlazar la URL de términos)
- `domain`: `cybersecurity_defensive`
- `authorization`: referencia de aprobación owner cuando exista (ej. `owner-approval:...`)
- `source_version`: `v20.1@f59b03ecf828579d5f9e93683ce25b7e2e5fd9d7`
- `snapshot_sha256`: hash del tar.gz arriba

### Tipos STIX a preservar (mínimo)
- `attack-pattern` (técnicas/subtécnicas), `tactic` (vía kill chain phases en objetos o bundles de matriz según versión), `course-of-action` (mitigaciones), `intrusion-set` (grupos), `malware`, `tool`, `x-mitre-matrix`, `x-mitre-tactic`, `relationship`, y campos `external_references`, `x_mitre_*`, `kill_chain_phases`, descripciones y nombres.

### Forma del `text` por registro (sugerida)
Bloque legible en texto plano/markdown ligero que incluya:
- Tipo STIX, `id`, `name`
- `description` completo
- `external_references` (urls, source_name)
- `kill_chain_phases`, plataformas, `x_mitre_*` relevantes
- Para `relationship`: `relationship_type`, `source_ref`, `target_ref`, `description` si existe
- Pie de procedencia: repo tag/commit + archivo STIX dentro del tar + URL ATT&CK

## Integración técnica (flujo)
1. Extraer tar.gz en directorio temporal (no commitear extraídos grandes si no es necesario).
2. Generar JSONL normalizado (script de conversión fuera de este doc) con esquema de `docs/model-native/CORPUS_ADAPTERS_JSONL_SCHEME_2026-11-15.md`.
3. Validar con `adapt_prepared_jsonl` + gates de `source_authorization_status.json` / `sources.registry.json`.
4. No mezclar GSM8K TEST; mantener `destination`/splits según política del pipeline.

## Estado actual en repo
- Snapshot descargado y hasheado: **sí**.
- Aprobación owner para incorporación al corpus aprobado: **pendiente** hasta que el owner confirme cumplimiento de Terms of Use (y se actualice `source_authorization_status.json` en consecuencia).