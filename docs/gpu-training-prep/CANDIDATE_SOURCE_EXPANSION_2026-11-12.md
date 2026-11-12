# Candidate source expansion — 2026-11-12

## Status and governing decision

**Candidate research only. No source in this document is approved, acquired, or promoted into the training corpus.**

The owner selected the existing approval and provenance policy. Do not weaken source licensing, rights review, per-record human approval, provenance, hashes, train/evaluation separation, or the minimum corpus quality gates to accelerate training.

A public webpage, repository, dataset-card license badge, or permissive code license is not by itself proof that every embedded item is cleared for model training. Preserve immutable revisions, exact license text, file hashes, notices, and third-party provenance. Escalate ambiguous rights for human/legal review. Never fabricate approval-ledger entries.

## Priority candidate sources

| Domain | Candidate | Public rights evidence | Candidate use | Required checks before acquisition |
|---|---|---|---|---|
| Cybersecurity defensive | NIST SP 800-218, SSDF v1.1 | NIST states SP 800 publications are not subject to copyright in the United States; the publication itself repeats that it is not subject to U.S. copyright and requests attribution | Secure development practices, vulnerability prevention, secure SDLC, remediation governance | Pin final publication and supplemental files; retain publication notice; exclude quoted third-party material, references, figures, and externally authored content unless independently cleared; convert to original, traceable examples only after review |
| Cybersecurity defensive | MITRE ATT&CK knowledge base | MITRE grants a non-exclusive, royalty-free license for research, development, and commercial purposes, with required copyright/license notice | Defensive detection engineering, technique mapping, threat-informed defense, coverage analysis | Pin a release; preserve MITRE notice exactly; review object-level external references and embedded third-party content; keep ATT&CK-derived facts separate from independently authored explanations; retain source IDs and object hashes |
| Software engineering | Official Go documentation and code examples | Go website states prose is CC BY 4.0 and code is BSD; Go project LICENSE is BSD-style | Go language, APIs, testing, concurrency, diagnostics, fuzzing, profiling | Pin repository/site snapshot; distinguish prose from code; preserve attribution and BSD notices; exclude third-party packages, examples, images, and imported material without separate clearance |
| Software engineering | The Rust Programming Language book | Official repository reports Apache-2.0 and MIT license files; Rust project notes some portions use other BSD-like licenses | Systems programming, ownership, error handling, testing, tooling, concurrency | Pin repository commit; inspect LICENSE-MIT, LICENSE-APACHE, COPYRIGHT and per-file notices; exclude third-party or separately licensed content until individually cleared |

## Reasoning source already staged

- `openai/gsm8k` declares MIT and has separate train and test splits (7,473 train; 1,319 test in the reviewed card).
- It remains **candidate / human review required** in the current staging workflow. The test split must remain evaluation-only.
- Do not treat a dataset card as a substitute for reviewing the exact pinned revision, license file, attribution, and original source provenance.

## Immediate implementation sequence

1. Resolve and pin immutable revisions for NIST SP 800-218, MITRE ATT&CK, Go documentation, and the Rust book.
2. Download only the exact license/notice files and source manifests first; hash and preserve them.
3. Build a per-file/per-object inventory. Exclude all items with unclear or incompatible rights.
4. Acquire only the individually cleared content into a separate review-only staging directory.
5. Normalize into candidate records while preserving source URL, revision, file/object ID, license, notices, and content SHA-256.
6. Run duplicate, secret, split-leakage, quality, and domain-coverage audits.
7. Have an accountable human review every record and retain the actual review evidence.
8. Only then create matching approval-ledger entries and run the existing corpus preparation gate.

## Explicit non-approvals

- This document is not legal advice or a legal clearance.
- It does not approve NIST, MITRE, Go, Rust, or GSM8K records for AXYRON training.
- It does not authorize gated dataset access or acceptance of third-party terms.
- It does not change the existing minimums: at least 1,000 training records (at least 100 per domain) and at least 150 evaluation records (at least 50 per domain), all with complete human approvals and metadata.
- It does not authorize training, create an approval ledger, or change model weights.

## Primary rights and source references

- NIST SP 800-series copyright guidance: https://www.nist.gov/itl/publications/nist-special-publication-800-series-general-information
- NIST SP 800-218 publication: https://csrc.nist.gov/pubs/sp/800/218/final
- NIST SP 800-218 PDF and its rights notice: https://nvlpubs.nist.gov/nistpubs/specialpublications/nist.sp.800-218.pdf
- MITRE ATT&CK terms: https://attack.mitre.org/resources/terms-of-use/
- MITRE ATT&CK repository license: https://github.com/mitre/cti/blob/master/LICENSE.txt
- Go documentation copyright terms: https://go.dev/copyright
- Go license: https://go.dev/LICENSE
- Official Go documentation: https://go.dev/doc/
- Rust book repository: https://github.com/rust-lang/book
- Rust project license overview: https://github.com/rust-lang/rust#license
- GSM8K dataset card: https://huggingface.co/datasets/openai/gsm8k
