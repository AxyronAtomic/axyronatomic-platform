# AXYRON ATOMIC 2 — Native model training

This directory contains two distinct paths. The pure-Python model and `train_tiny` routine are reference-only contract tests, not useful language-model training. The optional PyTorch path provides a decoder-only Transformer and autoregressive next-token training.

## Model specialization

See [ATOMIC 2 specialization](../../docs/model-native/ATOMIC2_SPECIALIZATION.md): cybersecurity engineering, software engineering, and advanced reasoning. These are target capabilities, not yet verified model skills.

## Native lineage and corpus admission

Trainable matrix weights are initialized locally from a deterministic normal distribution; LayerNorm scales use ones and biases use zeros. The trainer does not load, import, distill from, or use ATOMIC 1.1 or any other pretrained model as base, teacher, weights, or corpus. The tokenizer is learned from the authorized training split only.

The PyTorch CLI requires an `atomic-corpus-manifest-v1` JSON. Every document must include source, license, provenance, explicit authorization evidence, and a matching SHA-256. The manifest hash and every document hash are checked before training. Training reads only the `train` and `validation` splits; the `test` split is not loaded by the training CLI. A license label alone is not proof of permission: the authorization field must refer to an actual permission or other documented legal basis.

## Install optional dependencies

    python -m pip install -r training/native/requirements-optional.txt

## Build a manifest

Use the existing manifest CLI with explicit metadata (example values below are test placeholders, not authorization):

    PYTHONPATH=training/native python -m atomic_native.cli manifest --text-file /path/to/approved-documents.txt --out ./authorized-corpus-manifest.json --license 'documented-license' --provenance 'source-record-or-uri' --authorization 'permission-record-reference'

Only use a real permission record or other documented legal basis. Do not put private, confidential, personal, or unlicensed material in the corpus. Do not treat public availability as permission to train.
## Run a small experiment

    PYTHONPATH=training/native python -m atomic_native.torch_cli --manifest /path/to/authorized-corpus-manifest.json --out-dir ./out-atomic2 --vocab-size 2048 --context-length 512 --layers 6 --width 256 --heads 8 --ff-width 1024 --steps 1000 --batch-size 16

The CLI learns a byte-BPE tokenizer from the training split and saves it. To resume, use the same manifest and pass `--resume ./out-atomic2/checkpoint-last.pt`. The CLI deterministically rebuilds the tokenizer from the manifest's training split. Resume rejects mismatched tokenizer/corpus hashes and checkpoints with forbidden lineage.

Defaults are experimental, not a 10B or 250B model. Before selecting a target size, use `atomic_native.resource_estimate.estimate_decoder_resources` to calculate a transparent FP32 AdamW lower bound. A 10B model needs roughly 149 GiB just for weights, gradients, and AdamW moments in FP32, before activations and runtime overhead; a 16 GB T4 cannot full-train that configuration. Mixed precision, sharding, optimizer offload, and other strategies need separate validated measurements. Scale only after measuring GPU memory, tokens/second, validation loss, generalization on the untouched test split, and checkpoint recovery. CI does not launch GPU jobs.
