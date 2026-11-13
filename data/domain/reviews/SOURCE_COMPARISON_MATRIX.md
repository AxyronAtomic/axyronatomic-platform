# Matriz comparativa y priorización de fuentes (Candidatas C)

Generado: 2026-11-13. **Ninguna fuente aprobada.** Priorización condicionada a aprobación legal/técnica y autorización explícita del propietario.

## Prioridad global (utilidad y viabilidad, si se autoriza)

| Pri | Fuente | Dominio | Evidencia derechos | Snapshot/inventario preparado | Utilidad principal | Riesgo principal | Recomendación |
|---:|---|---|---|---|---|---|---|
| 1 | `cisa-kev` | cybersecurity_defensive | CC0-1.0 | staged/hash presente | software_engineering | Using third-party linked content beyond KEV record data without separate clearance | CANDIDATE_FOR_OWNER_AUTHORIZATION (highest priority) |
| 2 | `python-docs-examples` | software_engineering | PSF-2.0 AND 0BSD (examples/recipes from Python 3.8.6 onward) | staged/hash presente | advanced_reasoning | Including Doc prose/files outside examples/recipes 3.8.6+ scope | CANDIDATE_FOR_OWNER_AUTHORIZATION (high priority, conditional) |
| 3 | `openai-gsm8k` | reasoning | MIT | staged/hash presente | cybersecurity_defensive | Using test split for training (contamination) | CANDIDATE_FOR_OWNER_AUTHORIZATION (high priority for reasoning baseline) |
| 4 | `go-official-docs-examples` | software_engineering | CC-BY-4.0 prose; BSD-style code (per official copyright and Go repository statements) | pendiente | advanced_reasoning | Mixing CC-BY prose and BSD-style code without per-file tracking | CANDIDATE_FOR_OWNER_AUTHORIZATION (conditional) |
| 4 | `rust-book-official` | software_engineering | Apache-2.0 OR MIT (repository-level declaration) | pendiente | advanced_reasoning | Third-party assets under different terms | CANDIDATE_FOR_OWNER_AUTHORIZATION (conditional) |
| 6 | `pysecpatch-72k` | cybersecurity_defensive | Apache-2.0 (dataset card and repository metadata; gated terms still require owner review) | commit pin parcial | cybersecurity_defensive | Accepting gated terms without owner action (prohibited) | HOLD_PENDING_OWNER_GATED_ACCESS_AND_LEGAL_REVIEW |
| 7 | `github-codeql-query-source` | cybersecurity_defensive | MIT for code in repository; per-file third-party notices still apply | commit pin parcial | software_engineering | Including files outside MIT scope or with third-party notices | HOLD_PENDING_COMPLETE_INVENTORY_AND_FILE_LEVEL_REVIEW |
| 8 | `cyberset-code-filtered` | cybersecurity_defensive | MIXED_PER_ROW | pendiente | cybersecurity_defensive | Accidental inclusion of NF-UQ-NIDS-v2/non-commercial/research-only material | DEFER/LOW PRIORITY |
| 9 | `code-security-vulnerability-dataset` | cybersecurity_defensive | Apache-2.0 declared by dataset card; upstream rights unresolved | pendiente | cybersecurity_defensive | Dataset-level Apache-2.0 does not clear upstream code rights | DO NOT PRIORITIZE / BLOCKED PENDING UPSTREAM RIGHTS RESOLUTION |

## Prioridad por especialidad

### Ciberseguridad defensiva

- **high** — `cisa-kev`: CC0-1.0 (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **high** — `github-codeql-query-source`: MIT for code in repository; per-file third-party notices still apply (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `pysecpatch-72k`: Apache-2.0 (dataset card and repository metadata; gated terms still require owner review) (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `cyberset-code-filtered`: MIXED_PER_ROW (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium_potential** — `code-security-vulnerability-dataset`: Apache-2.0 declared by dataset card; upstream rights unresolved (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `python-docs-examples`: PSF-2.0 AND 0BSD (examples/recipes from Python 3.8.6 onward) (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `openai-gsm8k`: MIT (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `go-official-docs-examples`: CC-BY-4.0 prose; BSD-style code (per official copyright and Go repository statements) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `rust-book-official`: Apache-2.0 OR MIT (repository-level declaration) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.

### Ingeniería de software

- **high** — `python-docs-examples`: PSF-2.0 AND 0BSD (examples/recipes from Python 3.8.6 onward) (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **high** — `go-official-docs-examples`: CC-BY-4.0 prose; BSD-style code (per official copyright and Go repository statements) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **high** — `rust-book-official`: Apache-2.0 OR MIT (repository-level declaration) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `cisa-kev`: CC0-1.0 (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `pysecpatch-72k`: Apache-2.0 (dataset card and repository metadata; gated terms still require owner review) (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `github-codeql-query-source`: MIT for code in repository; per-file third-party notices still apply (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `cyberset-code-filtered`: MIXED_PER_ROW (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `openai-gsm8k`: MIT (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `code-security-vulnerability-dataset`: Apache-2.0 declared by dataset card; upstream rights unresolved (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.

### Razonamiento avanzado

- **high** — `openai-gsm8k`: MIT (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `cisa-kev`: CC0-1.0 (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `python-docs-examples`: PSF-2.0 AND 0BSD (examples/recipes from Python 3.8.6 onward) (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `go-official-docs-examples`: CC-BY-4.0 prose; BSD-style code (per official copyright and Go repository statements) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `rust-book-official`: Apache-2.0 OR MIT (repository-level declaration) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **medium** — `github-codeql-query-source`: MIT for code in repository; per-file third-party notices still apply (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `pysecpatch-72k`: Apache-2.0 (dataset card and repository metadata; gated terms still require owner review) (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `cyberset-code-filtered`: MIXED_PER_ROW (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `code-security-vulnerability-dataset`: Apache-2.0 declared by dataset card; upstream rights unresolved (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.

### AEE y sistemas autónomos

- **low** — `cisa-kev`: CC0-1.0 (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `python-docs-examples`: PSF-2.0 AND 0BSD (examples/recipes from Python 3.8.6 onward) (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `openai-gsm8k`: MIT (preparable; staged). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `go-official-docs-examples`: CC-BY-4.0 prose; BSD-style code (per official copyright and Go repository statements) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `rust-book-official`: Apache-2.0 OR MIT (repository-level declaration) (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `pysecpatch-72k`: Apache-2.0 (dataset card and repository metadata; gated terms still require owner review) (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `github-codeql-query-source`: MIT for code in repository; per-file third-party notices still apply (preparable; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `cyberset-code-filtered`: MIXED_PER_ROW (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.
- **low** — `code-security-vulnerability-dataset`: Apache-2.0 declared by dataset card; upstream rights unresolved (no preparable ahora; sin snapshot). Condición: autorización owner + aprobaciones legal/técnica.

## Criterios aplicados

- Prioridad a fuentes oficiales, reproducibles, con derechos claros y compatibilidad comercial potencial.
- No se sacrifica calidad ni derechos por volumen.
- `pysecpatch-72k` bloqueada para adquisición por términos gated (aceptación exclusiva del propietario).
- `code-security-vulnerability-dataset` bloqueada por derechos/procedencia upstream no resueltos.
- Fuentes D/excluidas no priorizadas para incorporación.

