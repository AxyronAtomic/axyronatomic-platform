# AxyronAtomic-v1.0-APEX-AEE

**Official model name:** `AxyronAtomic-v1.0-APEX-AEE`  
**Private Hugging Face repository:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`

Native model implementation and training engine.

## Architecture and implementation

- Native dense decoder-only Transformer for the 30B target (MoE disabled in this model), plus reusable sparse MoE components in the platform; initialized from random weights.
- Native byte-level BPE tokenizer; the canonical production vocabulary artifact has 32,768 entries.
- Source-aware JSONL ingestion, normalization, deduplication, deterministic split isolation and SHA-256 provenance.
- Protected manifest-based training flow; train data is used for gradient updates, validation for in-training evaluation, and test is reserved for independent evaluation.
- AdamW, scheduling, gradient accumulation/clipping, checkpoint lineage, integrity manifests and resume controls.
- Local inference, split evaluation, resource estimation, DDP/FSDP primitives and GPU pre-flight controls.

No pretrained base model, third-party weights, adapters or distillation source is used.

## Production data boundary

The active approved corpus is maintained under `data/domain/approved/`. Source authorization is governed by the source registry and per-record provenance. Only the currently approved CISA KEV and GSM8K training snapshots may enter the authorized preparation flow. GSM8K test remains evaluation-only and must never be used for training, tokenizer learning, vocabulary selection or tuning.

Candidate, deferred, unapproved and historical corpus copies are not production training inputs. The canonical tokenizer artifact and its own provenance manifest are retained under `data/domain/production_vocab/`; do not rebuild it from a different corpus manifest or replace its recorded hash without explicit authorization.

## Training authorization boundary

Training execution, formal evaluation, paid GPU allocation and publication are separate approval gates. Owner authorization for the 10,000-step 30B training run using the existing available GPU.ai account balance has been recorded; execution remains blocked until source, tokenizer, architecture, hardware, corpus-capacity and budget gates pass. GPU.ai is the sole permitted GPU provider. The hard spending ceiling is the account balance verified immediately before provisioning; top-ups, overdraft, external payment and recurring charges are prohibited.

The 30B production target uses 128K context, 10,000 optimizer steps, batch 1, gradient accumulation 64, BF16, forced Flash SDPA, multi-GPU single-node FSDP and sharded DCP checkpoints. This is a launch contract, not proof of GPU.ai runtime validation. The current approved train split is materially too small for the planned token volume; the preflight rejects the run rather than silently repeating the corpus.

## Data preparation

For authorized source ingestion, use the native corpus tooling and preserve the source registry, permission basis, source snapshot, content hashes and split isolation. Never infer training permission from public availability or a license label alone. Do not ingest deferred or unapproved sources.

## Native training entry point

The protected profile-driven entry point is `atomic_native.train_cli`. It must refuse execution when the authorization, corpus, tokenizer, architecture, hardware or budget preconditions are not satisfied. No GPU is provisioned by a pre-flight or planning operation.

## Status

The native implementation and corpus/tokenizer preparation artifacts exist. This does not mean that a production training run has occurred, that model capabilities have been demonstrated, or that weights are ready for release. Randomly initialized weights do not possess the target specializations.

