# GPU PROVIDERS — AXYRON ATOMIC

## Current binding decision

**GPU.ai is the only approved GPU provider for AXYRON ATOMIC native-model preparation and the first real training.**

- GPU.ai is the sole provider for the native model's first training; keep all provider selection and provisioning fail-closed until the required live checks and action-specific authorization pass.
- Do not infer GPU availability, VRAM, SSH/API access, persistent storage, price, billing granularity, or instance lifecycle from historical notes. Verify them directly with GPU.ai before any allocation.
- Preserve generic provider adapters used by unrelated platform workloads; this policy applies to the native model training path.

## GPU spending authorization

There is **no fixed cumulative USD 25 cap**. GPU spending is authorized up to the funds actually available under the owner's current instruction. Historical balances, quotes, budget examples, and previous limits are not current caps or evidence of today's balance.

Before allocating compute, verify the funds currently available, the exact GPU.ai offer, the billing unit, minimum charges, storage/egress costs, and all other fees. Do not commit more than the funds available. Stop if the account cannot cover the operation.

## Independent authorization gates

GPU spending authorization does not itself authorize:
- corpus ingestion or tokenizer construction beyond the six approved sources and their specific scopes: CISA KEV, OpenAI GSM8K, Python Docs Examples, Rust Book Official, Go Official Docs Examples and MITRE ATT&CK STIX Data;
- model training execution;
- formal model evaluation;
- checkpoint promotion or model-artifact publication to Hugging Face.

GSM8K test remains evaluation-only and must never be used for training, tokenizer learning, vocabulary selection, or hyperparameter selection. Training, formal evaluation, and publication each require their own explicit approval.

## Operational sequence

1. Prepare and validate code and authorized data locally without paid compute.
2. Verify GPU.ai account access, live catalog, exact hardware, connection method, persistent storage, billing terms, and total estimated cost.
3. Run non-spending preflight and confirm all data, tokenizer, model, security, and recovery gates.
4. Obtain the separate approval required for the intended action.
5. Provision only the verified GPU.ai resource; record actual spend and stop resources after use.
6. Preserve reproducible evidence, checkpoint hashes, and cost records.

## Security and preservation

- Never commit GPU.ai API keys, SSH private keys, payment credentials, or other secrets.
- Do not store corpus snapshots, tokenizer artifacts, weights, or checkpoints in Git.
- Do not publish weights or checkpoints publicly.
- Do not delete or replace existing platform provider adapters merely because the native-model training path is GPU.ai-only.
- Historical provider plans remain historical; they are not current execution instructions.
