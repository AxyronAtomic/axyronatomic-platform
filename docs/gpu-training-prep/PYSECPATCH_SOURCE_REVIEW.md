# PySecPatch-72K source review — AXYRON ATOMIC

## Decision

**Candidate only — not approved, not acquired, not part of the training corpus.**

Dataset: https://huggingface.co/datasets/abkmystery/PySecPatch-72K  
Reviewed revision: `1cd330c` (Hugging Face dataset card commit)  
Declared license: Apache-2.0  
Access: gated; the account owner must review and accept Hugging Face's access conditions before any data-file access.

## What the publisher declares

The dataset card describes 72,000 generated Python defensive-security records in two configurations:

| Configuration | Total | Train | Validation | Test | Holdout |
|---|---:|---:|---:|---:|---:|
| Stage A | 12,000 | 8,400 | 1,200 | 1,200 | 1,200 |
| Stage B | 60,000 | 48,000 | 4,000 | 4,000 | 4,000 |

Stage A reports 35 CWE categories and 40 generator profiles. Stage B reports 43 CWE categories and 50 profiles, with detection, snippet repair, and repository-patch tasks. The publisher says splits are family-disjoint and reports 702 shared abstract structures across stages. These are publisher-reported properties; AXYRON must independently inspect the actual files and reproduce relevant checks.

## Mandatory gates before acquisition

1. The owner personally accepts the gated dataset terms. Do not automate acceptance or reuse another person's credentials.
2. Download the exact `LICENSE` file and verify Apache-2.0 at the pinned revision; preserve its bytes and SHA-256.
3. Preserve the immutable revision, original filenames, config, split, record ID, family, CWE, and source-license fields.
4. Verify counts and schema against the dataset card; reject malformed rows, duplicate IDs, duplicate normalized code/fix pairs, secret-like strings, and unexpected third-party content.
5. Keep all validation, test, and holdout records out of optimization. Keep family groups intact. Do not merge stage splits before a leakage audit.
6. Independently sample vulnerable/fixed pairs and run syntax, tests, and security checks. A generated fix is only a candidate, not proof of remediation.
7. Record each approved row in the AXYRON human approval ledger with exact content hash, evidence hash, reviewer, timestamp, and explicit authorization scope.

## Fit and limitations

This source could materially improve defensive Python vulnerability triage, CWE classification, secure snippet repair, and security-test generation. It does not by itself cover non-Python languages, full application architectures, real-world dependency graphs, production repository intent, cloud/infrastructure security, or all defensive cybersecurity. Generated examples must not be treated as real incident data or proof of generalization.

The associated PySecPatch-7B adapter is based on Qwen2.5-Coder-7B-Instruct. AXYRON must not use that adapter, its weights, or its model outputs as a base, teacher, or training dependency: the AXYRON origin requirement remains native random initialization and independently built training assets.

## Current status

- Registry: `CANDIDATE_NOT_APPROVED`
- Data acquisition: not performed
- License file review at pinned revision: pending
- Gated access terms: owner review required
- Row-level quality and authorization: pending
- Corpus preparation: blocked until every required gate is complete

Primary evidence:
- Dataset card at pinned revision: https://huggingface.co/datasets/abkmystery/PySecPatch-72K/blob/1cd330c/README.md
- Pinned dataset tree: https://huggingface.co/datasets/abkmystery/PySecPatch-72K/tree/1cd330c
- License file to inspect: https://huggingface.co/datasets/abkmystery/PySecPatch-72K/blob/1cd330c/LICENSE
- Dataset DOI: https://doi.org/10.5281/zenodo.21016753
