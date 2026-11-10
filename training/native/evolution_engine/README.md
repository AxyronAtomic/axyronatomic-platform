# AXYRON ATOMIC — Autonomous Evolution Engine

Official model name: **AXYRON ATOMIC — Autonomous Evolution Engine**. This package defines canonical identity and controlled architecture-growth entry points.

- Official model name: `AXYRON ATOMIC — Autonomous Evolution Engine`
- Hugging Face artifact repository ID (not the model name): `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`
- Hugging Face: https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine
- Architecture and safety contract: [docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md](../../../docs/model-native/AXYRON_AUTONOMOUS_EVOLUTION_ENGINE.md)

Implemented native growth APIs:

- `atomic_native.growth.grow_native_model`: extend context and/or depth while preserving existing tensors and the previous-context function at initialization.
- `atomic_native.growth.save_growth_checkpoint`: verify a parent checkpoint and lineage, preserve parent weights, write a separate resumable child checkpoint, record the parent digest and growth manifest, and reset optimizer/scheduler state for a new stage.

The parent checkpoint is never overwritten. The next explicit training stage can resume from the child checkpoint through the existing `train_native(..., resume=...)` flow.

The package includes an initial deterministic Core coordination planner and a Learning Engine proposal workflow. Both remain approval-gated and non-executing: neither launches jobs, mutates model weights, ingests training data, promotes checkpoints, nor publishes artifacts. No GPU training is started by these APIs.

## Model artifact destination

The source and training system stay in GitHub. Final approved model weights and release artifacts belong in the Hugging Face organization `AxyronAtomic`, repository `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`. Do not publish intermediate checkpoints: architecture completion, the approved training/evaluation campaign, evidence verification and explicit operator release approval are all required first.

See [the artifact and Hugging Face release policy](../../../docs/model-native/MODEL_ARTIFACTS_AND_HUGGINGFACE_RELEASE_POLICY.md).


## Experiment lifecycle contract

`experiment.py` provides deterministic experiment IDs, deeply immutable specifications, strict train/validation split boundaries, immutable lifecycle records, and approval-gated state transitions. It is deliberately a pure contract layer: no persistence, job scheduling, training launch, metric collection, champion promotion, or publication is implemented by this module.

## Persistent experiment registry

`registry.py` adds a local SQLite-backed registry for experiment metadata:

- schema-versioned SQLite database with WAL mode and full synchronous commits;
- deterministic experiment ID as the unique key; duplicate creates are rejected, never overwritten;
- transactional lifecycle transitions with expected-revision compare-and-swap;
- append-only revision/event history, including the separate operator execution grant and evidence digests;
- restart recovery through `get`, filtered/paginated `list`, and `history`;
- each operation opens its own connection, allowing concurrent local processes to serialize writes through SQLite.

The registry stores experiment specifications and audit metadata only. It does not store model weights, datasets, optimizer states, run metrics, or secrets; it does not schedule or launch training. It is a single-database local persistence layer, not a distributed registry or a production multi-host service. Backups, retention, access control, and deployment-specific durability still require an operational design.


## Validation comparison and champion registry

- `evaluation.py` accepts immutable validation-only reports and compares them against a versioned policy with explicit metric direction, minimum improvement, regression tolerance, required metrics, and a fixed evaluation-suite ID.
- Test-split reports are rejected at construction; missing required metrics, suite mismatches, non-finite values, and unacceptable regressions fail closed.
- `champion.py` stores the current champion pointer and append-only promotion history in SQLite. Promotion requires a passing comparison, matching candidate/report digests, an expected revision, and a separate explicit operator approval.
- The champion registry stores hashes and metadata, not checkpoint bytes. It does not independently inspect checkpoint files or prove that an externally supplied report was honestly generated. Evidence verification and policy governance remain upstream requirements.
- The registry is local SQLite, not distributed/high-availability storage. It does not trigger rollback automatically; it preserves the previous champion identity in history for a separately controlled rollback workflow.


## Ten-engine implementation status

See [the ten-engine implementation audit](../../../docs/model-native/AXYRON_AEE_IMPLEMENTATION_AUDIT.md) for the evidence-based status of all ten planned engines, verified local controls, critical gaps and the next implementation sequence. The Autonomous Evolution Engine is not yet a complete autonomous system: Core, Learning, Memory and Research have initial controlled primitives; Optimization, Training, Experiment, Evaluation, Evolution and Recovery remain partial. None of the ten engines is complete. Do not claim full autonomy or production readiness.


## Signed evidence envelopes (initial security primitive)

`evidence.py` defines provenance-bound evidence claims and HMAC-SHA256 envelopes. Verification checks a protected trusted-key map, signature integrity and caller-supplied expected provenance (experiment, checkpoint, source commit, corpus, tokenizer and evaluation policy). Keys are never embedded in the envelope or repository. This is a shared-secret authentication primitive, not an asymmetric digital signature or non-repudiation mechanism. It is not yet wired into `ChampionRegistry.promote`; production promotion must require verified evidence from an authenticated evaluator and an operator-controlled key service.


## Recovery planning (non-executing)

The initial `recovery.py` module provides deterministic recovery recommendations from experiment state and an externally supplied checkpoint-integrity observation. It does not inspect or repair checkpoints, restart jobs, change registry state, roll back champions or authorize execution. Every recommendation remains subject to operator approval. See the [AEE implementation audit](../../../docs/model-native/AXYRON_AEE_IMPLEMENTATION_AUDIT.md) for remaining recovery-engine work.


## Memory Engine — initial controlled implementation

`memory.py` adds a local SQLite-backed memory store for experiment observations,
lessons and decisions. It is deliberately **not** model-weight learning and does
not silently inject entries into training data.

- Entries are created as `pending`; only an explicit operator-approved transition
  makes them eligible for retrieval.
- Every entry binds its content to a source type/reference, experiment ID and
  SHA-256 evidence digest.
- Payload fields are immutable; status changes use revision checks and an
  append-only event history.
- Retrieval is deterministic lexical token overlap and returns only approved,
  unexpired entries. This is not semantic/vector retrieval.
- Revocation removes an entry from retrieval.
- Expiry is enforced at retrieval time. Physical expiry purge requires a
  separate explicit operator approval and retains a digest-only tombstone plus
  status history.
- This component does not access the network, launch experiments, alter model
  weights, modify corpus manifests, or change safety policy.

This is the first local memory primitive, not a complete Memory Engine service.
Authentication/authorization integration, encrypted-at-rest deployment,
multi-process operational controls, backup/restore, semantic retrieval evaluation,
and a governed memory-to-learning proposal workflow remain future work.


## Research Engine — initial source-evidence registry

`research.py` adds a local registry for source-grounded research records. It
stores a task ID, canonical HTTPS source URL, publisher/author metadata, a
captured excerpt, source and excerpt SHA-256 digests, rights/authorization
status, human review status and append-only review history.

- New records are pending and cannot be retrieved for approved research use.
- Approval requires an explicit operator action, an authorized source, and a
  rights status of open license, public domain, or documented permission.
- Unknown, pending, restricted or unauthorized sources fail closed.
- Excerpts are integrity-checked when retrieved.
- URL capture is metadata-only: this module does not fetch pages, crawl, bypass
  access controls, or infer rights from public availability.
- No research record is automatically added to training data or model memory.

This is an initial evidence registry, not a complete research agent. Source
discovery/fetching, citation extraction, claim verification, multi-source
synthesis, access-control integration, rights review workflow, and a governed
research-to-experiment proposal path remain future work.


## Core Orchestrator — initial coordination kernel

`core.py` adds a deterministic, read-only work planner over the persistent experiment registry:

- proposed experiments are queued for explicit operator approval;
- approved experiments are queued for a separate execution grant;
- running experiments are flagged for execution-status review, never auto-resumed;
- completed experiments are queued for evaluation review;
- evaluated experiments are queued for promotion review;
- terminal experiments are never reopened automatically;
- output ordering and action counts are deterministic, and the planner does not mutate registry state.

This is the first Core coordination kernel, not a complete autonomous supervisor. It does not launch workers, schedule GPU capacity, fetch research, ingest memory into training, execute evaluation, promote a champion, or perform recovery. Those actions remain separate, explicitly authorized workflows.


## Learning Engine — controlled proposal workflow

`learning.py` creates immutable, content-addressed learning proposals from explicitly selected source records:

- only approved, unexpired Memory entries can be referenced;
- Research records must be approved, authorized, and have an accepted rights status (`open_license`, `public_domain`, or `permission_granted`);
- excerpt integrity is checked against the recorded SHA-256;
- proposals start pending and require explicit operator approval;
- all sources are revalidated when a proposal is approved, preventing stale approval after source revocation or expiry;
- review transitions use optimistic revision checks and append-only evidence history;
- approved proposals are records for a separately governed learning workflow, **not** training examples and are never automatically injected into a corpus.

This is an initial Learning Engine governance primitive. It does not generate lessons, infer gradients, update model weights, alter datasets, or launch training. A future, separately reviewed adapter must transform approved proposals into versioned dataset candidates with license/provenance manifests and independent evaluation.


## Evolution Engine — evidence-bound evaluation coordination

`evolution.py` connects the experiment registry, current champion record, and validation comparison policy:

- accepts only completed candidate experiments;
- requires the incumbent validation report to match the active champion's experiment, checkpoint, and report hashes;
- requires the candidate and policy to use the champion's evaluation suite and policy;
- compares validation-only metrics using the existing fixed policy;
- records the canonical comparison SHA-256 in the experiment event history and transitions the candidate to `EVALUATED`;
- reports promotion eligibility without promoting the candidate or changing champion state.

Champion promotion remains a separate explicit operation requiring its own operator approval. The coordinator does not launch training, access test-split metrics, alter weights, or deploy models.
