"""Reproducible native PyTorch training with resumable, lineage-checked checkpoints."""
from __future__ import annotations

import json
import os
import random
import hashlib
from dataclasses import asdict

try:
    import torch
except ImportError as exc:  # pragma: no cover
    raise ImportError("PyTorch is required: install training/native/requirements-optional.txt") from exc

from .torch_model import AtomicTorchDecoder
from .config import sha256_text
from .lineage import write_lineage


def seed_everything(seed):
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def encode_texts(tokenizer, texts):
    ids = []
    for index, text in enumerate(texts):
        if index:
            ids.extend(tokenizer.encode("\n\n"))
        ids.extend(tokenizer.encode(text))
    if len(ids) < 2:
        raise ValueError("training_corpus_too_small")
    return torch.tensor(ids, dtype=torch.long)


def sample_batch(data, batch_size, context_length, device):
    if data.numel() <= context_length:
        raise ValueError("token_stream_must_exceed_context_length")
    starts = torch.randint(0, data.numel() - context_length, (batch_size,))
    x = torch.stack([data[i:i+context_length] for i in starts])
    y = torch.stack([data[i+1:i+context_length+1] for i in starts])
    return x.to(device), y.to(device)


@torch.no_grad()
def evaluate_loss(model, train_data, val_data, context_length, batch_size, batches, device):
    model.eval()
    result = {}
    for name, data in (("train", train_data), ("validation", val_data)):
        if data is None or data.numel() <= context_length:
            result[name] = None
            continue
        losses = []
        for _ in range(batches):
            x, y = sample_batch(data, batch_size, context_length, device)
            _, loss = model(x, y)
            losses.append(float(loss.item()))
        result[name] = sum(losses) / len(losses)
    model.train()
    return result


def save_training_checkpoint(path, model, optimizer, *, step, config, tokenizer_hash, corpus_hash, metrics):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    payload = {
        "format": "axyron-atomic2-torch-checkpoint-v1",
        "model_name": "AXYRON-ATOMIC-2",
        "architecture": "transformer-decoder-only",
        "step": int(step),
        "config": asdict(config),
        "model_state": model.state_dict(),
        "optimizer_state": optimizer.state_dict(),
        "tokenizer_hash": tokenizer_hash,
        "corpus_hash": corpus_hash,
        "metrics": metrics,
        "lineage": {
            "initialization": "random_normal",
            "base_weights": None,
            "teacher_model": None,
            "atomic_1_1_used": False,
            "pretrained_weights_used": False,
        },
    }
    torch.save(payload, path)
    with open(path, "rb") as checkpoint_file:
        digest = hashlib.sha256(checkpoint_file.read()).hexdigest()
    manifest = {
        "format": payload["format"], "model_name": payload["model_name"],
        "step": step, "tokenizer_hash": tokenizer_hash, "corpus_hash": corpus_hash,
        "checkpoint_sha256": digest, "metrics": metrics, "lineage": payload["lineage"],
    }
    with open(path + ".manifest.json", "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2, sort_keys=True)
    return digest


def load_training_checkpoint(path, model, optimizer, *, tokenizer_hash, corpus_hash, config, device):
    manifest_path = path + ".manifest.json"
    if not os.path.exists(manifest_path):
        raise ValueError("checkpoint_manifest_missing")
    with open(path, "rb") as checkpoint_file:
        actual_digest = hashlib.sha256(checkpoint_file.read()).hexdigest()
    with open(manifest_path, "r", encoding="utf-8") as manifest_file:
        checkpoint_manifest = json.load(manifest_file)
    if checkpoint_manifest.get("checkpoint_sha256") != actual_digest:
        raise ValueError("checkpoint_digest_mismatch")
    payload = torch.load(path, map_location=device, weights_only=True)
    if payload.get("format") != "axyron-atomic2-torch-checkpoint-v1":
        raise ValueError("unsupported_checkpoint_format")
    lineage = payload.get("lineage") or {}
    if lineage.get("initialization") != "random_normal" or lineage.get("base_weights") is not None:
        raise ValueError("checkpoint_lineage_not_native")
    if lineage.get("teacher_model") is not None or lineage.get("atomic_1_1_used") is not False or lineage.get("pretrained_weights_used") is not False:
        raise ValueError("checkpoint_contains_forbidden_model_lineage")
    if payload.get("tokenizer_hash") != tokenizer_hash or payload.get("corpus_hash") != corpus_hash:
        raise ValueError("resume_artifact_hash_mismatch")
    if asdict(config) != payload.get("config"):
        raise ValueError("resume_model_config_mismatch")
    expected_manifest = {
        "format": payload.get("format"),
        "model_name": payload.get("model_name"),
        "step": payload.get("step"),
        "tokenizer_hash": payload.get("tokenizer_hash"),
        "corpus_hash": payload.get("corpus_hash"),
        "lineage": payload.get("lineage"),
    }
    for key, value in expected_manifest.items():
        if checkpoint_manifest.get(key) != value:
            raise ValueError(f"checkpoint_manifest_payload_mismatch:{key}")
    model.load_state_dict(payload["model_state"])
    optimizer.load_state_dict(payload["optimizer_state"])
    return int(payload["step"]), payload.get("metrics") or {}


def train_native(config, tokenizer, train_texts, validation_texts, *, output_dir,
                 steps=1000, batch_size=16, learning_rate=3e-4, eval_interval=100,
                 eval_batches=10, checkpoint_interval=500, resume=None, device=None, corpus_manifest_hash=None):
    if steps < 1 or batch_size < 1 or learning_rate <= 0:
        raise ValueError("steps_batch_size_and_learning_rate_must_be_positive")
    if eval_interval < 1 or eval_batches < 1:
        raise ValueError("evaluation_intervals_must_be_positive")
    if checkpoint_interval < 0:
        raise ValueError("checkpoint_interval_must_not_be_negative")
    config.validate()
    if not validation_texts:
        raise ValueError("validation_corpus_required")
    train_data = encode_texts(tokenizer, train_texts)
    val_data = encode_texts(tokenizer, validation_texts)
    if train_data.numel() <= config.context_length:
        raise ValueError("training_tokens_must_exceed_context_length")
    if val_data.numel() <= config.context_length:
        raise ValueError("validation_tokens_must_exceed_context_length")
    seed_everything(config.seed)
    device = device or ("cuda" if torch.cuda.is_available() else "cpu")
    model = AtomicTorchDecoder(config).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=learning_rate, betas=(0.9, 0.95), weight_decay=0.1)
    corpus_hash = sha256_text((corpus_manifest_hash or "unmanifested") + "\n" + "\n".join(train_texts) + "\n--VALIDATION--\n" + "\n".join(validation_texts or []))
    tokenizer_hash = tokenizer.hash()
    start_step = 0
    if resume:
        start_step, _ = load_training_checkpoint(resume, model, optimizer,
            tokenizer_hash=tokenizer_hash, corpus_hash=corpus_hash, config=config, device=device)
    os.makedirs(output_dir, exist_ok=True)
    history = []
    for step in range(start_step + 1, start_step + steps + 1):
        model.train()
        x, y = sample_batch(train_data, batch_size, config.context_length, device)
        _, loss = model(x, y)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        if step % eval_interval == 0 or step == start_step + steps:
            metrics = evaluate_loss(model, train_data, val_data, config.context_length,
                                    batch_size, eval_batches, device)
            metrics.update({"step": step, "train_batch_loss": float(loss.item())})
            history.append(metrics)
            save_training_checkpoint(os.path.join(output_dir, "checkpoint-last.pt"), model, optimizer,
                step=step, config=config, tokenizer_hash=tokenizer_hash, corpus_hash=corpus_hash, metrics=metrics)
        elif checkpoint_interval and step % checkpoint_interval == 0:
            save_training_checkpoint(os.path.join(output_dir, f"checkpoint-{step}.pt"), model, optimizer,
                step=step, config=config, tokenizer_hash=tokenizer_hash, corpus_hash=corpus_hash,
                metrics={"train_batch_loss": float(loss.item())})
    write_lineage(os.path.join(output_dir, "lineage.json"), config_hash=config.config_hash(),
        tokenizer_hash=tokenizer_hash, corpus_manifest_hash=corpus_manifest_hash or corpus_hash,
        notes=f"native PyTorch decoder; device={device}; steps={start_step+steps}")
    return {"model": model, "history": history, "step": start_step + steps, "device": device,
            "parameters": sum(p.numel() for p in model.parameters())}
