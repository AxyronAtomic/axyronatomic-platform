# Source rights review — NIST SSDF and MITRE ATT&CK — 2026-11-12

## Outcome

Both sources have a documented public rights basis that supports continued technical review for AXYRON ATOMIC's defensive-cybersecurity corpus. **Neither source is approved at record level and neither has been acquired into the corpus by this review.** This is a source-screening result, not legal advice or a legal opinion.

The owner's current policy remains unchanged: exact source revision, retained license/notice evidence, item-level provenance and hashes, human approval for every training/evaluation record, and all corpus/evaluation quality gates remain mandatory.

## 1. NIST SP 800-218 — SSDF v1.1

Source: https://csrc.nist.gov/pubs/sp/800/218/final
Publication: https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-218.pdf
Rights guidance: https://www.nist.gov/itl/publications/nist-special-publication-800-series-general-information

### Verified public statements

- NIST's SP 800-series copyright guidance states that NIST SP 800 publications are not subject to copyright in the United States and says attribution is appreciated.
- The SP 800-218 publication itself repeats that it is not subject to copyright in the United States and requests attribution.
- The publication is SSDF v1.1, published February 2022.

### Permitted scope for further review

The primary NIST-authored publication text can proceed to a content-level inventory under this stated U.S. copyright position, while preserving NIST attribution and the publication's notices.

### Exclusions and cautions

- Do not assume every linked supplemental file, cited paper, figure, image, quotation, or third-party work inherits the publication's rights status.
- Exclude third-party content unless its rights are independently established.
- Do not treat NIST recommendations as guarantees of secure implementation or model correctness.
- Pin the exact PDF bytes and publication metadata before extracting any content; record SHA-256 and page/section locators.
- Human review remains required for each resulting corpus record, including accuracy, relevance, duplication, and authorization evidence.

### Screening decision

CANDIDATE_FOR_CONTENT_INVENTORY_ONLY. No records approved; no corpus data acquired.

## 2. MITRE ATT&CK knowledge base

Terms: https://attack.mitre.org/resources/terms-of-use/
Repository license: https://github.com/mitre/cti/blob/master/LICENSE.txt

### Verified public statements

MITRE's current ATT&CK Terms of Use grant a non-exclusive, royalty-free license to use ATT&CK for research, development, and commercial purposes. Copies must reproduce MITRE's copyright designation and license. The terms also state that ATT&CK is not exhaustive and provide the material without warranties.

### Required attribution

For copies made under the terms, preserve the exact copyright designation and license language required by MITRE's terms at the time of acquisition. Do not remove or rewrite the notice. Re-check the live terms when pinning the actual release because the notice may change over time.

### Exclusions and cautions

- ATT&CK objects can contain external references, URLs, citations, software names, and third-party material. The ATT&CK license should not be assumed to sublicense those external works.
- Do not ingest linked third-party pages, screenshots, vendor reports, malware samples, or external indicators unless each item's rights and safety are separately reviewed.
- Keep MITRE attribution intact and do not imply MITRE endorses AXYRON ATOMIC.
- ATT&CK coverage is not exhaustive; a model trained on it cannot claim comprehensive threat coverage.
- Pin a specific ATT&CK release and repository commit; retain the full terms/license bytes and SHA-256.
- Preserve STIX object IDs, modified/version metadata, object-level hashes, source release, and any external-reference fields for audit.
- Human review remains required for every record.

### Screening decision

CANDIDATE_FOR_PINNED_RELEASE_INVENTORY_ONLY. No records approved; no corpus data acquired.

## 3. Next technical steps

1. Select a specific ATT&CK release/tag and resolve it to a full immutable commit SHA.
2. Capture the release archive, LICENSE/terms text, release metadata, and SHA-256 values without transforming source data.
3. Inventory STIX objects and external references. Do not follow or ingest external references automatically.
4. Pin NIST SP 800-218's official final PDF and retain the publication page, PDF bytes, notices, and SHA-256.
5. Build review-only candidate manifests containing immutable locators, exact notices, source hashes, object/page locators, and content hashes.
6. Run a human review on the extracted candidate records. Only records with actual retained evidence can be entered as APPROVED in the existing approval ledger.

## 4. Explicit boundary

This report does not create approval-ledger entries, assert reviewer identity, certify legal sufficiency, modify the approved corpus, alter training code, or start training. It does not authorize use of any external material referenced by NIST or MITRE.
