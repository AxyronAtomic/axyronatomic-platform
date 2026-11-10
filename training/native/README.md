# AXYRON ATOMIC 2 — Native model training

This directory contains two distinct paths. The pure-Python model and train_tiny routine are reference-only contract tests, not useful language-model training. The optional PyTorch path provides a decoder-only Transformer and autoregressive next-token training.

## Native lineage
All model parameters are initialized randomly. The trainer does not load, import, distill from, or use ATOMIC 1.1 or any other pretrained model as base, teacher, weights, or corpus. The tokenizer is learned from supplied training text. Use only authorized data and preserve license/provenance in a corpus manifest. Keep validation and test data separate from training.

## Install optional dependencies

    python -m pip install -r training/native/requirements-optional.txt

## Run a small experiment
Prepare UTF-8 text files with one document per line, then run:

    PYTHONPATH=training/native python -m atomic_native.torch_cli --train-file /path/to/train.txt --validation-file /path/to/validation.txt --out-dir ./out-atomic2 --vocab-size 2048 --context-length 512 --layers 6 --width 256 --heads 8 --ff-width 1024 --steps 1000 --batch-size 16

The CLI learns a byte-BPE tokenizer from the training split and saves it. To resume, reuse the same tokenizer and corpus and pass --tokenizer plus --resume ./out-atomic2/checkpoint-last.pt. Resume rejects mismatched tokenizer/corpus hashes and checkpoints with forbidden lineage.

Defaults are experimental, not a 10B or 250B model. Scale only after measuring GPU memory, tokens/second, validation loss, and checkpoint recovery. CI does not launch GPU jobs.
