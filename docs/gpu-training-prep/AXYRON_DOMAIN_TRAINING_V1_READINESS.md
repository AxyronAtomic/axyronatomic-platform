# AXYRON ATOMIC — Domain Training V1 readiness

## Deliverables committed

- `data/domain/README.md`: canonical corpus JSONL contract, admission rules, privacy/security constraints and required provenance.
- `data/domain/sources.registry.json`: auditable source registry template. It intentionally contains no pre-approved sources.
- `training/native/t4_test/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb`: Colab T4 workflow for corpus validation, compact manifest creation, train-only tokenizer, native from-scratch training, independent domain evaluation and guarded publication to the existing Hugging Face repository.

## Progress accounting (evidence-based)

| Workstream | Code/assets prepared | Actual completion |
|---|---:|---:|
| Corpus intake contract and pipeline notebook | 100% authored | Real corpus: 0% until licensed source data is supplied and audited |
| First real-domain training | Execution path authored | 0% until Colab completes optimizer steps and writes checkpoint |
| Domain evaluation | Evaluation path authored | 0% until evaluation suite runs and report is produced |
| Hugging Face release | Guarded uploader authored; existing repo ID fixed | 0% until candidate passes review and upload is confirmed |

## Required inputs

Place these files in Google Drive under `MyDrive/axyron_atomic_domain_v1/input/`:

1. `axyron_domain_corpus.jsonl` — at least 1,000 unique documents with the six required corpus fields. Every source must have an exact license and independent authorization/provenance reference.
2. `axyron_domain_eval.jsonl` — at least 150 independent cases, 50 per domain: `software_engineering`, `cybersecurity_defensive`, and `reasoning`.

The evaluation file must be independently curated and kept outside the training corpus. The notebook checks structure, uniqueness, a conservative secret-pattern set, and domain coverage; these checks do not replace legal review, PII review, or expert quality review.

## Execution and release

The notebook targets the free Colab Tesla T4 and initializes a compact native MoE model from random weights. It does not claim to instantiate the future 250B/125K target. It saves run artifacts in Google Drive. Publishing is disabled by default and, when explicitly enabled by the operator, first calls `HfApi.repo_info` for `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`; it never calls `create_repo`.

No training, evaluation, or Hugging Face upload is represented as complete by the existence of these files.
