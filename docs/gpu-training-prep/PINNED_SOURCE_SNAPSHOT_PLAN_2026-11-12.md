# Pinned source snapshot plan — 2026-11-12

Status: REVIEW / ACQUISITION PLAN ONLY. No source records are approved for training by this document. No corpus approvals are created or implied.

## Non-negotiable corpus policy

Keep the existing legal and provenance gates unchanged:
- Human approval per individual record, with reviewer, timestamp, decision, approval reference, and evidence.
- Preserve source identity, exact license/terms, provenance locator, retrieval timestamp, and SHA-256.
- Exclude third-party material unless its rights are independently established.
- Keep train, validation, and test splits isolated.
- Do not fabricate approvals, reviewer identities, or evidence.
- Do not use Qwen, DeepSeek, or prior ATOMIC model artifacts as base, teacher, corpus, or dependency.

## Candidate A — NIST SSDF

- Source: NIST SP 800-218, *Secure Software Development Framework (SSDF) Version 1.1*.
- Version: Final v1.1, published 2022-02-03.
- Canonical publication: https://csrc.nist.gov/pubs/sp/800/218/final
- PDF: https://nvlpubs.nist.gov/nistpubs/SpecialPublications/NIST.SP.800-218.pdf
- Rights note: The publication itself states it is not subject to copyright in the United States and that NIST attribution is appreciated.
- Candidate use: cybersecurity defensive and secure software engineering concepts, after content-level inventory and human approval.
- Exclusions: supplemental spreadsheets, cited works, figures, embedded third-party material, and any other content whose rights are not separately established.
- Acquisition state: NOT ACQUIRED in this workflow. PDF SHA-256, byte length, retrieval timestamp, page-level extraction manifest, and per-record hashes remain to be captured from the actual downloaded bytes.
- Decision: CANDIDATE ONLY; not approved for training.

Note: NIST lists SP 800-218 Rev. 1 / SSDF v1.2 as a draft dated 2025-12-17. This plan deliberately selects the final v1.1 publication, not the draft, unless a later documented review changes the selection.

## Candidate B — MITRE ATT&CK STIX

- Source repository: https://github.com/mitre-attack/attack-stix-data
- Candidate release: ATT&CK v20.1.
- Release date: 2026-11-05.
- Versioned Enterprise collection: https://raw.githubusercontent.com/mitre-attack/attack-stix-data/master/enterprise-attack/enterprise-attack-20.1.json
- Versioned Mobile collection: https://raw.githubusercontent.com/mitre-attack/attack-stix-data/master/mobile-attack/mobile-attack-20.1.json
- Versioned ICS collection: https://raw.githubusercontent.com/mitre-attack/attack-stix-data/master/ics-attack/ics-attack-20.1.json
- Repository notice: Copyright 2020-2025 The MITRE Corporation; approved for public release; Case No. 19-3504. Preserve the exact notice and applicable ATT&CK Terms of Use with any permitted use.
- Candidate use: defensive threat knowledge, detection context, and security reasoning; transformation into training examples requires separate review to avoid reproducing unlicensed external references or third-party content.
- Exclusions: external references and linked third-party content unless independently licensed; trademarks/logos; any statement implying MITRE endorsement.
- Pinning rule: use the versioned v20.1 collection filenames, never the moving latest-version JSON or master branch as the training source. During acquisition, record the resolved immutable Git commit SHA, exact license/terms bytes and SHA-256, each collection's byte length and SHA-256, and retrieval timestamp. The Git commit SHA is intentionally left unresolved here rather than guessed.
- Acquisition state: NOT ACQUIRED in this workflow.
- Decision: CANDIDATE ONLY; not approved for training.

## Required acquisition record before content can enter staging

For each source artifact, capture:
1. Canonical source URL and immutable version identifier.
2. Resolved Git commit SHA where applicable.
3. Exact license / terms text, its URL, and SHA-256.
4. Download timestamp (UTC), byte length, and SHA-256 of the downloaded artifact.
5. Parser/extractor version and deterministic extraction settings.
6. Stable locator for every extracted record (document page/section or STIX object ID).
7. Record-level content SHA-256 and source linkage.
8. Third-party-content exclusion result.
9. Human approval-ledger entry for every candidate record.

A missing field, unresolved rights question, or absent human approval keeps the record excluded.

## Current training impact

These candidates do not resolve the existing staging blockers by themselves. The latest known staging audit reported:
- 9,301 training candidate rows and 1,319 evaluation candidate rows.
- Missing human approvals.
- Software-engineering training below its minimum.
- No software-engineering evaluation records.
- No cybersecurity evaluation records.
- `ready_for_corpus_preparation: false`.

Therefore the corpus remains NOT READY. No training bundle may be produced and no real training may start until the unchanged approval, provenance, quality, quantity, and split gates pass.

## Source references

- NIST SP 800-218 final publication: https://csrc.nist.gov/pubs/sp/800/218/final
- NIST SSDF publications page (shows Rev. 1 / v1.2 as draft): https://csrc.nist.gov/Projects/ssdf/publications
- MITRE ATT&CK v20.1 collection index: https://github.com/mitre-attack/attack-stix-data/blob/master/index.md
- MITRE ATT&CK changelog: https://attack.mitre.org/resources/changelog
- MITRE ATT&CK STIX repository notice and terms entry point: https://github.com/mitre-attack/attack-stix-data
