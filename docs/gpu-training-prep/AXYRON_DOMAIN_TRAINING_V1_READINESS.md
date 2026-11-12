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

1. `axyron_domain_corpus.jsonl` — at least 1,000 unique documents with all eight required fields: `id`, `text`, `source`, `license`, `provenance`, `authorization`, `domain`, and `group_id`. Every source must have an exact license and independent authorization/provenance reference.
2. `axyron_domain_eval.jsonl` — at least 150 independent cases, 50 per domain: `software_engineering`, `cybersecurity_defensive`, and `reasoning`. Each evaluation row also carries its own source, license, provenance, authorization reference and a `group_id` absent from the training corpus.

The evaluation file must be independently curated and kept outside the training corpus. The notebook checks structure, uniqueness, a conservative secret-pattern set, and domain coverage; these checks do not replace legal review, PII review, or expert quality review.

## Execution and release

The notebook targets the free Colab Tesla T4 and initializes a compact native MoE model from random weights. It does not claim to instantiate the future 250B/125K target. It saves run artifacts in Google Drive. Publishing is disabled by default and, when explicitly enabled by the operator, first calls `HfApi.repo_info` for `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`; it never calls `create_repo`.

No training, evaluation, or Hugging Face upload is represented as complete by the existence of these files.

## Source acquisition candidates (review required)

A first source inventory has been added to `data/domain/sources.registry.json`. It records candidate material for software engineering, defensive cybersecurity and reasoning, but **none is pre-approved or yet incorporated**. In particular, the `cyberset` code configuration is mixed-license and must be filtered per record and upstream repository; the CodeSearchNet mirror is excluded until per-record upstream rights are resolved. Python documentation examples have a limited dual-license scope, CISA KEV is defensive metadata rather than secure-code instruction, and GSM8K is only a narrow mathematics baseline.

The registry is a candidate inventory, not a legal determination. Before ingestion, pin immutable revisions, verify current license terms and any attribution/share-alike obligations, preserve source-level provenance, and have the intended training and model redistribution use reviewed. No source is counted toward corpus completion merely because it appears in this list.

## Notebook consistency correction

The source registry now uses the canonical domain key `reasoning` for advanced-reasoning material. This matches `training/native/atomic_native/evaluate.py` and the Colab notebook's evaluation schema, avoiding a domain-key mismatch during evaluation.

## Validation hardening completed

The Colab notebook now requires each training record to declare one canonical domain key (`software_engineering`, `cybersecurity_defensive`, or `reasoning`), requires at least 100 records in each domain, and reports per-domain counts. The independent evaluation suite checks both ID overlap and exact prompt-plus-completion content overlap against the training corpus. The source registry's reasoning key was aligned with the evaluator. These are authored safeguards; they do not mean corpus records have been acquired or reviewed.
## Notebook syntax repair

The domain-membership assertion in the training-corpus validation cell was corrected to use valid Python quoting inside its f-string. The notebook JSON was parsed and the exact malformed expression was confirmed and replaced before committing. This is a source-level repair only; it does not represent a Colab execution, corpus ingestion, training step, evaluation result, or model publication.
## Corpus acquisition procedure

Added `data/domain/ACQUISITION_GUIDE.md` with a source-by-source legal review gate, immutable provenance requirements, the canonical JSONL schema (including domain and group_id), normalization/deduplication/privacy checks, evaluation separation, and the Colab input handoff. Linked it from `data/domain/README.md`. This advances process readiness only: the source registry still has no approved sources, no real corpus/evaluation JSONL has been ingested, and training/evaluation/release remain unexecuted.
## Domain metadata preservation

The compact JSONL ingester now retains the optional `domain` value in each compact split record when present, alongside `group_id`. The T4 notebook requires both values on training rows and requires independently sourced evaluation rows to include license/provenance/authorization metadata and a distinct `group_id`; it rejects ID, group and exact-content overlap. These changes are code-level safeguards only; no dataset has been ingested and no runtime test or training run is claimed.
## Canonical domain and evaluation provenance corrections

Corrected the registry's defensive-cybersecurity key from `defensive_cybersecurity` to the evaluator's canonical `cybersecurity_defensive`. The Colab evaluation validator now requires per-row rights/provenance metadata and a separate group ID, rejects duplicate or overlapping IDs/groups, checks exact prompt+completion overlap and scans evaluation text for the same conservative secret patterns. The compact manifest writer preserves the optional `domain` field in split rows. The README and this readiness document now describe the eight-field training schema. No runtime tests, Colab execution, corpus ingestion, training, evaluation, or release are claimed.
## Notebook entrypoint and split audit

Verified against the current native trainer that `train_from_manifest` exists in `atomic_native.torch_train`, accepts the compact manifest and supplied train-only tokenizer, and marks corpus verification only through the protected manifest flow. The compact ingester assigns records using `group_id` (or document ID when absent), and its verifier recomputes that assignment. Updated the notebook introduction to match the enforced eight-field training schema and nine-field independent evaluation schema. This is source inspection and documentation alignment, not a Colab runtime execution.
## Per-split domain coverage gate

After compact-manifest creation and integrity verification, the Colab notebook now streams each split and confirms every record retains a canonical domain and non-empty group ID. It requires at least 70 training records per domain and at least one validation and test record per domain before proceeding. This catches hash-based group assignment imbalance before tokenizer fitting or GPU training. No runtime execution or corpus acquisition is claimed.

## Reproducible initial acquisition staging

- Added `training/native/acquisition/acquire_initial_sources.py`.
- CISA KEV is downloaded from the official JSON feed; the raw snapshot and SHA-256 are retained, and defensive records are written to a review-only candidate JSONL.
- GSM8K revision is resolved from the Hugging Face dataset API and pinned before loading. Only its `train` split is written as a training candidate; its `test` split is written separately as an evaluation candidate.
- Candidate outputs are stored in Google Drive under `axyron_atomic_domain_v1/source_staging`, never in `input`.
- The Colab notebook invokes this staging acquisition after cloning the repository. It does not automatically promote candidate records, certify legal rights, or start training.
- Python documentation examples and CyberSet remain pending their narrower per-file/per-record review.
- No acquisition run has been executed in Colab yet; no approved corpus exists yet.


## CPython documentation example staging

The acquisition script now resolves and pins the current CPython commit, scans only `Doc/**/*.rst`, and extracts explicitly labelled `code-block:: python` examples. Every candidate retains its exact source file, line range, immutable commit URL, per-file grouping key, and the documented PSF-2.0 + Zero-Clause BSD scope (Python 3.8.6 onward). Files containing copyright, third-party, or license-notice indicators are separately flagged for manual review. Outputs remain in `source_staging`; no candidate is approved or promoted automatically. This extractor has been authored but has not yet been executed in Colab, and the legal scope still requires human review.
