# Cybersecurity source candidate decision — CodeQL and OWASP Cheat Sheets

Date: 2026-11-12
Status: research inventory only; no source bytes acquired; no corpus records created; no human approval granted.

## 1. GitHub CodeQL query repository — candidate for controlled review

- Project: https://github.com/github/codeql
- Repository-level license statement: MIT for code in this repository.
- License file: https://github.com/github/codeql/blob/main/LICENSE
- Official repository description: CodeQL libraries and queries used by security researchers and code scanning.
- Initial intended scope: first-party query source files and the minimum metadata required to understand and run each query.
- Exclude: CodeQL CLI/engine binaries and dependencies, which are hosted/licensed separately; generated databases; third-party vendored code; examples copied from external advisories; documentation pages until separately reviewed; any content whose per-file provenance or rights are unclear.

### Required acquisition gates

1. Pin an immutable full Git commit SHA; do not acquire from a moving branch.
2. Download and retain the exact repository LICENSE bytes and compute SHA-256.
3. Build a file-level inventory before extraction. Record path, blob SHA, commit SHA, declared license evidence, and whether the file is first-party or vendored.
4. Verify that each selected file is actually covered by the repository MIT license; do not infer that all dependencies or external material share it.
5. Preserve the MIT copyright and permission notice in the provenance/evidence package.
6. Keep the source in staging with training_eligible=false; create no approvals.
7. Human reviewers must assess each candidate query for defensive purpose, correctness, safety, quality, and whether it contains or references third-party material.
8. Transform queries into original defensive explanations or examples only after rights review; retain source-to-derived lineage and hashes.
9. Add only individually approved records to the approval ledger. The independent ledger and corpus gates remain mandatory.

This is a source candidate, not a declaration that the repository is already cleared for AXYRON training.

## 2. OWASP Cheat Sheet Series — do not ingest into the proprietary training corpus at this stage

- Project: https://cheatsheetseries.owasp.org/
- Repository: https://github.com/OWASP/CheatSheetSeries
- Published license: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0).
- The project describes its material as practical application-security guidance.

### Reason for hold

CC BY-SA includes attribution and ShareAlike conditions for adaptations. Whether model training, derived examples, or distribution of model weights would create an adaptation or trigger downstream obligations is a legal question not resolved by the repository license page alone. AXYRON's intended proprietary distribution makes this a material compatibility issue.

Therefore:
- Do not download or ingest the Cheat Sheet text as training data under this plan.
- Do not assume commercial use alone resolves ShareAlike compatibility.
- Do not treat public web availability as permission to bypass the license.
- Reconsider only after qualified legal review provides a documented written basis compatible with the intended model and weight distribution.

## 3. Decision summary

| Source | License signal | Current decision | Training authorized |
|---|---|---|---|
| GitHub CodeQL repository query code | Repository says MIT; per-file and third-party checks still required | CANDIDATE_FOR_PINNED_FILE_LEVEL_REVIEW | No |
| OWASP Cheat Sheet Series | CC BY-SA 4.0 | HOLD — proprietary-model compatibility requires legal review | No |

## 4. Non-negotiable controls

- No source is approved by this document.
- No human approval or approval ledger is created.
- No third-party references are fetched automatically.
- No candidate data is added to train/evaluation JSONL.
- Keep train and evaluation roles separate; never move evaluation examples into training.
- Preserve immutable source revision, exact license text, file-level hashes, provenance, and human evidence.
- If a source's rights are uncertain, exclude it rather than weakening the gate.

## 5. Research references

- CodeQL repository and license statement: https://github.com/github/codeql
- CodeQL MIT license text: https://github.com/github/codeql/blob/main/LICENSE
- OWASP Cheat Sheet Series project and license: https://owasp.org/projects/cheat-sheet-series
- OWASP Cheat Sheet Series license file: https://github.com/OWASP/CheatSheetSeries/blob/master/LICENSE.md
