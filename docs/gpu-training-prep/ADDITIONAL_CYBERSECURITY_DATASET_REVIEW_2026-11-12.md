# Additional cybersecurity dataset review — 2026-11-12

## Decision summary

This review records candidates and exclusions only. It does not approve any source, acquire data, create corpus records, or authorize training.

| Source | Publicly stated scope | Decision | Main blocker |
|---|---:|---|---|
| `ayshajavd/code-security-vulnerability-dataset` | 175,419 labeled code samples; train/validation/test | Candidate only | Dataset card declares Apache-2.0, but source tiers include BigVul and enriched BigVul/PrimeVul; upstream rights and row provenance remain unresolved |
| `scthornton/securecode` | 2,372 secure-code examples | Excluded | CC BY-NC-SA 4.0 is incompatible with current proprietary/commercial corpus policy |
| `TayR-D/patchwork-cve` | 16,597 CVEs with patches and generated root-cause analysis | Excluded pending separate legal review | Analyses generated with Gemini via Vertex AI; publisher says Google's Service Specific Terms restrict use of output to create or improve models similar to a Google model |
| MoreFixes | 26,617 CVEs and fix commits in 2024 release | No bulk ingestion | Publisher explicitly warns mined repositories have different licenses; per-repository/per-file clearance required |

## 1. Code Security Vulnerability Dataset

The Hugging Face dataset card declares Apache-2.0 and reports 175,419 samples, with 140,335 train, 17,542 validation, and 17,542 test records. Its dataset viewer shows source labels including `bigvul` and `enriched_bigvul_primevul`.

**Decision: candidate only; no acquisition.** A dataset-level license label does not independently establish that all embedded upstream code was relicensed or that each source grants rights for proprietary model training.

Required before any acquisition:
- Pin an immutable dataset revision and exact file hashes.
- Inspect the dataset card, license file, data files, and upstream source declarations at that revision.
- Resolve rights separately for every source tier and, where necessary, every record.
- Preserve source, original split, stable ID, code hash, and label provenance.
- Audit duplicates, label correctness, language coverage, train/eval leakage, and vulnerable/fixed pair consistency.

## 2. SecureCode

The publisher describes 2,372 defensive examples pairing vulnerable code with secure alternatives and operational guidance. The dataset card declares **CC BY-NC-SA 4.0**.

**Decision: excluded** under the current proprietary/commercial corpus policy. No acquisition or derived-record creation.

## 3. Patchwork CVE

The repository describes 16,597 CVEs, with 15,107 train and 1,490 evaluation records, patch hashes, CWE labels, and root-cause analysis. It declares CC-BY-4.0 for data and MIT for code.

A material additional restriction appears in the repository's own README: its analysis layer was generated with Google Gemini through Vertex AI, and Google's Service Specific Terms restrict use of that model output to create or improve models similar to a Google model. That restriction is incompatible with assuming these records are freely usable for AXYRON training.

**Decision: excluded from acquisition/training pending a separate legal review.** The public license declarations do not erase incorporated third-party terms.

## 4. MoreFixes

The Zenodo record describes a large CVE/fix-commit collection. The publisher explicitly states that mined repositories have different licenses and that users are responsible for licensing issues.

**Decision: no bulk ingestion.** Any future extraction must be repository/file scoped, with the original license, source URL, commit, patch hash, and training-use clearance recorded per item. The dataset's general availability is not a blanket training license.

## 5. Current action

- Registry updated with one blocked candidate and three exclusions.
- No dataset files downloaded.
- No approval ledger entries created.
- No corpus records promoted.
- No training data or model weights changed.

## Primary references

- Code Security Vulnerability Dataset: https://huggingface.co/datasets/ayshajavd/code-security-vulnerability-dataset
- SecureCode: https://huggingface.co/datasets/scthornton/securecode
- Patchwork CVE: https://github.com/TayR-D/patchwork-cve
- MoreFixes Zenodo record: https://zenodo.org/records/11110595
