# Fase 5 — Paquete final de autorización del propietario

**Generado:** 2026-11-13  
**Estado:** ninguna fuente autorizada. `owner_authorization` e `incorporation_authorized` NO modificados. Silencio ≠ aprobación.

## Decisión requerida por fuente (independiente): `APPROVE` | `REJECT` | `DEFER`

| # | Fuente | Especialidad | Snapshot exacto (resumen) | Licencia | Uso comercial | Estado legal | Estado técnico | Autorización owner | Decisión owner |
|---:|---|---|---|---|---|---|---|---|---|
| 1 | CISA KEV (`cisa-kev`) | Ciberseguridad defensiva (vulnerabilidades explotadas conocidas, metadatos defensivos) | 2026.11.10 | CC0-1.0 | Permitido en principio para material cubierto por CC0 1.0 (sujeto a alcance y ex | EVIDENCE_COMPLETE_PENDING_OWNER_LEGAL_DECISION (no aprobación legal final emitida). | TECHNICAL_READY (snapshot/hash/inventario staged completos y verificables). | PENDING | APPROVE/REJECT/DEFER |
| 2 | Python Docs (`python-docs-examples`) | Ingeniería de software (Python, ejemplos oficiales de documentación) | 78a70f862e3b7f28c62bd9352af83920678f399a | PSF-2.0 AND 0BSD (ejemplos/recetas en documentación, alcance 3.8.6+) | 0BSD/PSF-2.0 permisivas en alcance aplicable, sujetas a avisos/procedencia; uso  | EVIDENCE_COMPLETE_FOR_STAGED_SCOPE_PENDING_OWNER_DECISION (no aprobación legal final). | TECHNICAL_READY_FOR_STAGED_SCOPE (inventario/hash/commit verificables para 49 registros). | PENDING | APPROVE/REJECT/DEFER |
| 3 | GSM8K (`openai-gsm8k`) | Razonamiento matemático (grado escolar), línea base | 740312add88f781978c0658806c59bc2815b9866 | MIT | MIT permite uso comercial con preservación de aviso de copyright/licencia. | EVIDENCE_COMPLETE_PENDING_OWNER_DECISION (no aprobación legal final). | TECHNICAL_READY (revisión/hash/splits/inventario verificables). | PENDING | APPROVE/REJECT/DEFER |
| 4 | Go official docs (`go-official-docs-examples`) | Ingeniería de software (Go, documentación y ejemplos oficiales) | NOT_CAPTURED | CC-BY-4.0 (prosa sitio) y BSD-style (código), según alcance oficial | En general permitido para material first-party en alcance con atribución (CC BY) | EVIDENCE_PARTIAL_SCOPE_ONLY_PENDING_SNAPSHOT_AND_FILE_LEVEL_REVIEW. | TECHNICAL_NOT_READY (sin snapshot de contenido, inventario file-level ni hashes de archivos). | PENDING | APPROVE/REJECT/DEFER |
| 5 | Rust Book (`rust-book-official`) | Ingeniería de software (Rust, libro/documentación oficial) | 2771df165f092a4fbb9f46b5b2e7450f19010adb | Apache-2.0 OR MIT (repository declaration, opción del usuario) | Permitido en general bajo Apache-2.0 o MIT, sujeto a retención de avisos/licenci | EVIDENCE_STRONG_PENDING_OWNER_DECISION (declaración dual y textos fijados; no aprobación legal final). | TECHNICAL_READY_AT_METADATA_INVENTORY_LEVEL (inventario file-level completo no truncado con blob SHA/tamaño/kind en commit fijado; falta extracción/contenido SHA-256 y manifest aprobado post-autorización). | PENDING | APPROVE/REJECT/DEFER |
| 6 | GitHub CodeQL (`github-codeql-query-source`) | Ciberseguridad defensiva / ingeniería de seguridad (consultas y librerías .ql/.qll) | d23bbc4ea27bef2931b40b27158be4aca7694534 | MIT (código del repositorio) | MIT permite uso comercial con retención de aviso de copyright/licencia; no aplic | EVIDENCE_PARTIAL_PENDING_COMPLETE_INVENTORY_AND_OWNER_DECISION. | TECHNICAL_NOT_READY_INCOMPLETE_INVENTORY (commit/licencia fijados; inventario .ql/.qll completo sin truncamiento bloqueado por rate limit API). | PENDING | APPROVE/REJECT/DEFER |

## CISA KEV (`cisa-kev`)
- **Contenido propuesto:** Registros defensivos derivados del snapshot oficial KEV JSON (catalogVersion 2026.11.10, dateReleased 2026-11-10T19:03:29.8375Z, count 1779): CVE, vendor/product, vulnerabilidad, fechas, acción requerida, estado ransomware, notas/CWEs según campos.
- **Snapshot exacto:** `{"feed_url": "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json", "catalogVersion": "2026.11.10", "dateReleased": "2026-11-10T19:03:29.8375Z", "count": 1779, "raw_sha256": "41c8091ad62d508d6f8906ad5cd26b20efe551f7d51b95ecc8a6981fa640b4ea", "candidate_sha256": "02d497d0979e1e2a4d810b7ba60f45fce325edcf05221e46e08ea20514a866c3", "raw_path": "data/domain/staging/initial_sources_v1/cisa_kev_source.json", "candidate_path": "data/domain/staging/initial_sources_v1/cisa_kev_candidate.jsonl", "immutable_identifier": "catalogVersion+dateReleased+SHA256(raw/candidate)"}`
- **Licencia:** `{"id": "CC0-1.0", "evidence_url": "https://www.cisa.gov/sites/default/files/licenses/kev/license.txt", "evidence_sha256": "b0067899536bce972ba5116151e51e10fac9b1e066a8993e2193a9eb9a1791af", "scope": "Datos KEV cubiertos; excluye enlaces/contenido de terceros y sellos/logos CISA/DHS como endorsement."}`
- **Uso comercial:** Permitido en principio para material cubierto por CC0 1.0 (sujeto a alcance y exclusiones).
- **Obligaciones:** Retener procedencia/trazabilidad (fuente, snapshot, hashes). | No usar sellos/logos CISA/DHS como endorsement. | Excluir contenido enlazado de terceros como payload licenciado por CISA.
- **Riesgos:** Metadatos defensivos, no código seguro/mitigaciones completas. | Deriva de esquema en versiones futuras (snapshot actual fijado). | Uso solo tras autorización expresa del propietario.
- **Condiciones:** Autorización expresa owner con referencia verificable. | Uso solo de snapshot/hashes aprobados. | Mantener scope defensivo y separación train/val/test/eval según manifiesto aprobado.
- **Estado legal:** EVIDENCE_COMPLETE_PENDING_OWNER_LEGAL_DECISION (no aprobación legal final emitida).
- **Estado técnico:** TECHNICAL_READY (snapshot/hash/inventario staged completos y verificables).
- **Pendientes técnicos:** Confirmar partición train/validation/test derivada solo tras aprobación (split reproducible con seed/manifest). | Confirmar filtros de normalización/calidad y deduplicación en manifiesto final.
- **Autorización pendiente (expresa, verificable):** referencia owner requerida si APPROVE; registrar en `data/domain/reviews/owner_decisions/source_authorization_status.json` solo con evidencia.
- **Decisión:** [ ] APPROVE  [ ] REJECT  [ ] DEFER  (referencia: __________)

## Python Docs (`python-docs-examples`)
- **Contenido propuesto:** Bloques de ejemplos/recetas de código Python de documentación oficial CPython (Doc) en alcance licenciado documentado (3.8.6+), limitados al inventario staged verificado (49 registros, 17 archivos Doc) en commit fijado.
- **Snapshot exacto:** `{"repository": "https://github.com/python/cpython", "commit": "78a70f862e3b7f28c62bd9352af83920678f399a", "scope": "Doc/**/*.rst ejemplos de código en alcance", "staged_candidate": "data/domain/staging/initial_sources_v1/python_docs_examples_candidate.jsonl", "candidate_sha256": "bee5ec8574619cbda201de47cabd24a201ab6baf2a5ab1d7254d2feaae1bec66", "records": 49, "unique_doc_source_files": 17, "doc_license_file": "Doc/license.rst@78a70f86… sha256 3741d8c611f97b985fa32d4f8ad1757aa059f45cb67ff519e8c9ac6ad8a4debb"}`
- **Licencia:** `{"id": "PSF-2.0 AND 0BSD (ejemplos/recetas en documentación, alcance 3.8.6+)", "evidence_url": "https://raw.githubusercontent.com/python/cpython/78a70f862e3b7f28c62bd9352af83920678f399a/Doc/license.rst", "scope": "Solo ejemplos/recetas en alcance; no todo CPython/Doc."}`
- **Uso comercial:** 0BSD/PSF-2.0 permisivas en alcance aplicable, sujetas a avisos/procedencia; uso comercial del subconjunto incorporable solo tras verificación de alcance y autorización owner.
- **Obligaciones:** Retener avisos copyright/licencia PSF aplicables y procedencia (commit/ruta/líneas). | Limitar a ejemplos en alcance documentado. | Excluir terceros/material no claro.
- **Riesgos:** Cobertura pequeña (49/17). | Posibles avisos de terceros en archivos fuente fuera del extracto staged. | No asumir licencia uniforme para todo Doc/CPython.
- **Condiciones:** Aprobar commit y alcance exacto inventariado. | Cualquier ampliación requiere nuevo inventario/revisión. | Autorización expresa owner con referencia. | Mantener train-only tokenizer y splits aprobados.
- **Estado legal:** EVIDENCE_COMPLETE_FOR_STAGED_SCOPE_PENDING_OWNER_DECISION (no aprobación legal final).
- **Estado técnico:** TECHNICAL_READY_FOR_STAGED_SCOPE (inventario/hash/commit verificables para 49 registros).
- **Pendientes técnicos:** Decidir si se aprueba solo alcance staged actual o se requiere ampliación controlada (nueva extracción+revisión). | Confirmar filtros/dedup y partición reproducible post-aprobación.
- **Autorización pendiente (expresa, verificable):** referencia owner requerida si APPROVE; registrar en `data/domain/reviews/owner_decisions/source_authorization_status.json` solo con evidencia.
- **Decisión:** [ ] APPROVE  [ ] REJECT  [ ] DEFER  (referencia: __________)

## GSM8K (`openai-gsm8k`)
- **Contenido propuesto:** Split train (7473) para entrenamiento/tokenizer solo si aprobado; split test (1319) reservado exclusivamente para evaluación (nunca entrenamiento/tokenizer).
- **Snapshot exacto:** `{"dataset": "openai/gsm8k", "revision": "740312add88f781978c0658806c59bc2815b9866", "config": "main", "train_path": "data/domain/staging/initial_sources_v1/gsm8k_train_candidate.jsonl", "train_sha256": "67fd0a43974654c5f5905bb0d17c56c13fb3ae88cc5ddfde5415b08cbad6156c", "train_records": 7473, "test_path": "data/domain/staging/initial_sources_v1/gsm8k_test_eval_candidate.jsonl", "test_sha256": "c142276488cb6145a3039a38e9c087438cde2bdfa7de481acde92ac7b1d9bfe6", "test_records": 1319, "license_evidence": "README@740312ad sha256 a17e882503578c9e324560630e31017617714ee025c87cf4fea6fd916895f3c1"}`
- **Licencia:** `{"id": "MIT", "evidence_url": "https://huggingface.co/datasets/openai/gsm8k/raw/740312add88f781978c0658806c59bc2815b9866/README.md"}`
- **Uso comercial:** MIT permite uso comercial con preservación de aviso de copyright/licencia.
- **Obligaciones:** Preservar aviso MIT/copyright y cita/procedencia de la revisión fijada. | Mantener separación estricta test/eval fuera de train/tokenizer.
- **Riesgos:** Contaminación si test se usa en entrenamiento/tokenizer. | Cobertura estrecha (matemáticas grado escolar).
- **Condiciones:** Aprobar revisión y plan de splits. | Autorización expresa owner con referencia. | Aplicar gates de aislamiento en manifiesto/tokenizer.
- **Estado legal:** EVIDENCE_COMPLETE_PENDING_OWNER_DECISION (no aprobación legal final).
- **Estado técnico:** TECHNICAL_READY (revisión/hash/splits/inventario verificables).
- **Pendientes técnicos:** Confirmar partición interna train/validation desde split train aprobado (reproducible) manteniendo test oficial como evaluación separada.
- **Autorización pendiente (expresa, verificable):** referencia owner requerida si APPROVE; registrar en `data/domain/reviews/owner_decisions/source_authorization_status.json` solo con evidencia.
- **Decisión:** [ ] APPROVE  [ ] REJECT  [ ] DEFER  (referencia: __________)

## Go official docs (`go-official-docs-examples`)
- **Contenido propuesto:** Material first-party oficial seleccionado de go.dev/golang (prosa CC BY 4.0 y ejemplos/código BSD-style) en snapshot/commit fijado y aprobado, excluyendo terceros/assets con términos separados.
- **Snapshot exacto:** `{"status": "NOT_CAPTURED", "observed_pin": {"repo": "https://go.googlesource.com/go", "commit": "b5ccd001b9db757f219372a304857cd0ae8deff7"}, "website": "go.dev (sin snapshot inmutable de contenido seleccionado)", "inventory": "data/domain/corpus_real/inventories/phase5/go-official-docs-examples.phase5.inventory.json"}`
- **Licencia:** `{"id": "CC-BY-4.0 (prosa sitio) y BSD-style (código), según alcance oficial", "evidence": ["go.dev/copyright sha256 d42d1ab181069b6f3ae83a809cfdb93e1e177fc41854b0dd975c96dc74f47c27", "go.dev/LICENSE sha256 fed2e04306ad8b849963339bb0edf87f3dd51cef7d7561c06d9bd901e9854b9b"], "per_file": "Requiere clasificación por archivo (prosa/código/tercero) en snapshot aprobado."}`
- **Uso comercial:** En general permitido para material first-party en alcance con atribución (CC BY) y retención de avisos (BSD), no para terceros/excluidos.
- **Obligaciones:** Atribución para prosa CC BY 4.0. | Retener avisos copyright/licencia BSD para código. | Excluir terceros/assets/separadamente licenciados hasta clearance.
- **Riesgos:** Sin snapshot inmutable de contenido ni inventario file-level/hashes. | Mezcla de licencias por tipo de archivo. | Riesgo de inclusión de terceros si no se filtra.
- **Condiciones:** Crear snapshot inmutable aprobado (páginas/paths+commit) y inventario file-level con hash/licencia/tipo por archivo. | Separar prosa/código/terceros y documentar exclusiones. | Autorización owner con referencia verificable.
- **Estado legal:** EVIDENCE_PARTIAL_SCOPE_ONLY_PENDING_SNAPSHOT_AND_FILE_LEVEL_REVIEW.
- **Estado técnico:** TECHNICAL_NOT_READY (sin snapshot de contenido, inventario file-level ni hashes de archivos).
- **Pendientes técnicos:** Definir alcance exacto (go.dev páginas y/o paths del repo Go) y capturar snapshot inmutable con hashes. | Generar inventario/clasificación por archivo.
- **Autorización pendiente (expresa, verificable):** referencia owner requerida si APPROVE; registrar en `data/domain/reviews/owner_decisions/source_authorization_status.json` solo con evidencia.
- **Decisión:** [ ] APPROVE  [ ] REJECT  [ ] DEFER  (referencia: __________)

## Rust Book (`rust-book-official`)
- **Contenido propuesto:** Contenido first-party del libro oficial rust-lang/book (prosa markdown/mdbook y ejemplos/código/config en alcance) en commit fijado, excluyendo assets/terceros con aviso separado hasta clearance.
- **Snapshot exacto:** `{"repository": "https://github.com/rust-lang/book", "commit": "2771df165f092a4fbb9f46b5b2e7450f19010adb", "tree_truncated": false, "blob_files": 2653, "inventory": "data/domain/corpus_real/inventories/phase5/rust-book-official.phase5.inventory.json", "inventory_sha256": "daf42bcb7d3a77550fa97a930036d3d888802adda0abac2fcd2012de19479973"}`
- **Licencia:** `{"id": "Apache-2.0 OR MIT (repository declaration, opción del usuario)", "evidence": ["COPYRIGHT sha256 5acc946020b533f2ebfbbc87a35e56ab05dd48c269675cf20e289e0357e27fe8", "LICENSE-MIT sha256 0621878e61f0d0fda054bcbe02df75192c28bde1ecc8289cbd86aeba2dd72720", "LICENSE-APACHE sha256 0f2763086f981043fb18879abfa15e75ecfc188219ef9eba4483f45ce7438e1c"], "per_file": "Cada archivo first-party in-scope hereda declaración dual salvo aviso separado/tercero identificado (excluir)."}`
- **Uso comercial:** Permitido en general bajo Apache-2.0 o MIT, sujeto a retención de avisos/licencia aplicables y condiciones de la opción elegida.
- **Obligaciones:** Retener COPYRIGHT y textos/licencia aplicables (MIT y/o Apache-2.0) según enfoque de cumplimiento elegido y documentado. | Apache-2.0: conservar avisos de copyright, licencia y NOTICE si aplica; cambios marcados si se modifican archivos. | MIT: conservar aviso de copyright y permiso. | Excluir/clearance individual para material de terceros o con avisos separados.
- **Riesgos:** Revisión de avisos por archivo en contenido seleccionado aún no ejecutada sobre texto extraído. | Assets/terceros deben excluirse si no se autorizan. | Sin autorización expresa del propietario.
- **Condiciones:** Aprobar commit/inventario y alcance in-scope (prosa+código/config), excluir assets/terceros marcados. | Registrar enfoque de retención de avisos para dual license. | Autorización owner con referencia verificable. | Adquisición/construcción solo post-aprobación.
- **Estado legal:** EVIDENCE_STRONG_PENDING_OWNER_DECISION (declaración dual y textos fijados; no aprobación legal final).
- **Estado técnico:** TECHNICAL_READY_AT_METADATA_INVENTORY_LEVEL (inventario file-level completo no truncado con blob SHA/tamaño/kind en commit fijado; falta extracción/contenido SHA-256 y manifest aprobado post-autorización).
- **Pendientes técnicos:** Confirmar subconjunto de rutas/tipos a incluir (p.ej. excluir assets binarios). | Ejecutar escaneo de avisos/terceros sobre contenido seleccionado tras autorización para adquisición.
- **Autorización pendiente (expresa, verificable):** referencia owner requerida si APPROVE; registrar en `data/domain/reviews/owner_decisions/source_authorization_status.json` solo con evidencia.
- **Decisión:** [ ] APPROVE  [ ] REJECT  [ ] DEFER  (referencia: __________)

## GitHub CodeQL (`github-codeql-query-source`)
- **Contenido propuesto:** Archivos fuente first-party .ql/.qll in-scope del repositorio github/codeql en commit fijado, excluyendo CLI/engine, vendor/third-party, tests/fixtures, docs/examples, generados y rutas con avisos separados.
- **Snapshot exacto:** `{"repository": "https://github.com/github/codeql", "commit": "d23bbc4ea27bef2931b40b27158be4aca7694534", "inventory_partial": "data/domain/corpus_real/inventories/phase5/github-codeql-query-source.phase5.inventory.json", "inventory_sha256": "544b36cb089f08a4707899375d4faf5ad01da58db10041307d7d6945506d8462", "recursive_tree_observed_truncated": true, "ql_qll_observed_truncated_tree": 8926}`
- **Licencia:** `{"id": "MIT (código del repositorio)", "evidence": ["LICENSE sha256 66056d06b874e3eb6a22f5fff297e1676a23dc43e8c8b81279c1ef33a6a270df", "README.md sha256 c7c20eb910c9b3dee53f194a6c7f2b0882b8a5f7073c68b8046ad36fd4a5717d"], "per_file": "MIT esperado para archivos in-scope first-party, sujeto a avisos de terceros por archivo."}`
- **Uso comercial:** MIT permite uso comercial con retención de aviso de copyright/licencia; no aplica a componentes excluidos o con términos separados.
- **Obligaciones:** Retener aviso MIT/copyright y avisos de terceros en archivos incluidos. | Excluir CLI/engine, vendor/third-party, tests/fixtures, docs/examples, generados.
- **Riesgos:** Inventario completo no truncado no obtenido por limitación de API (403 rate limit) en esta ejecución. | Posibles avisos de terceros por archivo. | Alcance grande requiere filtrado preciso.
- **Condiciones:** Completar inventario recursivo no truncado y revisión de avisos antes de incorporación. | Aprobar lista de rutas in-scope/excluidas. | Autorización owner con referencia verificable.
- **Estado legal:** EVIDENCE_PARTIAL_PENDING_COMPLETE_INVENTORY_AND_OWNER_DECISION.
- **Estado técnico:** TECHNICAL_NOT_READY_INCOMPLETE_INVENTORY (commit/licencia fijados; inventario .ql/.qll completo sin truncamiento bloqueado por rate limit API).
- **Pendientes técnicos:** Obtener inventario completo no truncado en entorno con acceso API suficiente o mediante snapshot público autorizado. | Ejecutar escaneo de avisos/terceros y clasificación por ruta.
- **Autorización pendiente (expresa, verificable):** referencia owner requerida si APPROVE; registrar en `data/domain/reviews/owner_decisions/source_authorization_status.json` solo con evidencia.
- **Decisión:** [ ] APPROVE  [ ] REJECT  [ ] DEFER  (referencia: __________)

## Fuentes bloqueadas (restricciones mantenidas)
- **PySecPatch-72K:** aceptación personal de términos gated por el propietario requerida antes de cualquier acceso/descarga (no aceptados).
- **Code Security Vulnerability Dataset:** derechos/procedencia upstream sin resolver.
- **Cyberset:** licencias mixtas, filtrado/comprobación por fila pendientes; excluir non-commercial/unknown y copyleft separado.

## Control
- No modificar `owner_authorization` ni `incorporation_authorized` sin decisión expresa y verificable.
- Pipeline/tokenizer/corpus definitivos permanecen bloqueados hasta autorización completa y manifiestos verificados.
