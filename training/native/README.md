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

Candidate, deferred, unapproved and historical corpus copies are not production training inputs. The canonical tokenizer artifact and provenance sidecar already exist at the root of the private Hugging Face repository as `axyron_byte_bpe_32768.json` and `axyron_byte_bpe_32768.manifest.json`; reuse them without rebuilding, replacing or re-uploading. The approved training/validation files and manifest are under `corpus/`.

## Training authorization boundary

Training execution is authorized for 10,000 steps on GPU.ai with a total GPU spending ceiling of USD 25. This authorization does not authorize formal evaluation, deployment or publication. Execution remains blocked until source, existing-tokenizer integrity, architecture, hardware, data-pipeline and budget-control gates pass. GPU.ai is the sole permitted GPU provider. Do not provision or continue billable resources unless an enforceable stop mechanism can keep total GPU spend at or below USD 25; top-ups, overdraft, external payment and recurring charges are prohibited. The USD 25 ceiling applies to GPU spend, not to the separately authorized storage/transfer of checkpoints and weights.

The 30B production target uses 128K context, 10,000 optimizer steps, batch 1, gradient accumulation 64, BF16, forced Flash SDPA, multi-GPU single-node FSDP and sharded DCP checkpoints. This is a launch contract, not proof of GPU.ai runtime validation. Corpus capacity is NOT YET ESTABLISHED. Do not infer insufficiency from file bytes or theoretical sequence positions. Before launch, measure actual tokenized train volume with the existing tokenizer and validate the explicit data-reuse/epoch policy against the 10,000-step schedule. The test split remains excluded from training and tokenizer operations.

## Data preparation

For authorized source ingestion, use the native corpus tooling and preserve the source registry, permission basis, source snapshot, content hashes and split isolation. Never infer training permission from public availability or a license label alone. Do not ingest deferred or unapproved sources.

## Native training entry point

The protected profile-driven entry point is `atomic_native.train_cli`. It must refuse execution when the authorization, corpus, tokenizer, architecture, hardware or budget preconditions are not satisfied. No GPU is provisioned by a pre-flight or planning operation.

## Status

The native implementation and corpus/tokenizer preparation artifacts exist. This does not mean that a production training run has occurred, that model capabilities have been demonstrated, or that weights are ready for release. Randomly initialized weights do not possess the target specializations.

