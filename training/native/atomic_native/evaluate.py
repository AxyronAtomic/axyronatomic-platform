from __future__ import annotations

import json
import math
import os

try:
    import torch
except ImportError:  # pure-Python reference helpers remain importable without torch
    torch = None

DOMAINS = ("software_engineering", "cybersecurity_defensive", "reasoning")


def _require_torch():
    if torch is None:
        raise ImportError("PyTorch is required for reproducible model evaluation")


def perplexity(model, tokenizer, texts):
    nll = 0.0; count = 0
    for t in texts:
        ids = tokenizer.encode(t)
        for i in range(1, min(len(ids), model.cfg.context_length)):
            nll += model.loss_next_token(ids[:i], ids[i])
            count += 1
    return math.exp(nll / max(1, count))


def compare_checkpoints(a_metrics: dict, b_metrics: dict):
    a = float(a_metrics.get("loss", 1e9))
    b = float(b_metrics.get("loss", 1e9))
    return {"a_loss": a, "b_loss": b, "delta_b_minus_a": b - a, "regression": b > a}


def _token_tensor(tokenizer, texts):
    _require_torch()
    ids = []
    for index, text in enumerate(texts):
        if index:
            ids.extend(tokenizer.encode("\n\n"))
        ids.extend(tokenizer.encode(text))
    if len(ids) < 2:
        raise ValueError("evaluation_text_too_small")
    return torch.tensor(ids, dtype=torch.long)


@torch.no_grad() if torch is not None else (lambda fn: fn)
def evaluate_splits(model, tokenizer, splits, *, device="cpu", context_length=None,
                    max_windows=None, batch_size=1):
    _require_torch()
    if not isinstance(splits, dict) or not splits:
        raise ValueError("splits_must_be_a_nonempty_mapping")
    if batch_size < 1:
        raise ValueError("batch_size_must_be_positive")
    context_length = context_length or model.config.context_length
    if context_length > model.config.context_length:
        raise ValueError("evaluation_context_exceeds_model_context")
    model.eval()
    result = {}
    for name, texts in splits.items():
        if not texts:
            result[name] = {"loss": None, "perplexity": None, "tokens": 0, "windows": 0}
            continue
        data = _token_tensor(tokenizer, texts)
        if data.numel() <= context_length:
            raise ValueError(f"evaluation_split_too_short_for_context:{name}")
        max_start = data.numel() - context_length
        starts = list(range(0, max_start, context_length))
        if max_windows is not None:
            starts = starts[:max_windows]
        total_loss = 0.0
        windows = 0
        for start in starts:
            x = data[start:start + context_length].unsqueeze(0).to(device)
            y = data[start + 1:start + context_length + 1].unsqueeze(0).to(device)
            _, loss = model(x, y)
            aux = getattr(model, "last_aux_loss", None)
            if aux is not None:
                loss = loss + aux
            total_loss += float(loss.item())
            windows += 1
        mean_loss = total_loss / windows
        result[name] = {
            "loss": mean_loss,
            "perplexity": math.exp(mean_loss),
            "tokens": int(data.numel()),
            "windows": windows,
        }
    return result


def load_eval_suite(path):
    rows = []
    with open(path, "r", encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, start=1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"invalid_eval_jsonl_line:{line_number}") from exc
            if not isinstance(row, dict):
                raise ValueError(f"eval_line_must_be_object:{line_number}")
            for field in ("id", "domain", "prompt", "completion"):
                if not row.get(field):
                    raise ValueError(f"eval_row_missing_{field}:{line_number}")
            if row["domain"] not in DOMAINS:
                raise ValueError(f"unsupported_eval_domain:{row['domain']}")
            rows.append(row)
    if not rows:
        raise ValueError("evaluation_suite_empty")
    return rows


def completion_loss(model, tokenizer, prompt, completion, *, device="cpu",
                    context_length=None, max_completion_tokens=4096):
    """Cross-entropy on completion tokens only, using the prompt as context.

    Each completion token is scored from the preceding up to ``context_length``
    tokens. Prompt targets are never included in the loss. A prompt that does not
    fit in the context window is rejected rather than silently truncated.
    """
    _require_torch()
    if not isinstance(prompt, str) or not prompt:
        raise ValueError("evaluation_prompt_must_be_nonempty_string")
    if not isinstance(completion, str) or not completion:
        raise ValueError("evaluation_completion_must_be_nonempty_string")
    context_length = context_length or model.config.context_length
    if not isinstance(context_length, int) or isinstance(context_length, bool) or context_length < 2:
        raise ValueError("evaluation_context_length_must_be_at_least_two")
    if context_length > model.config.context_length:
        raise ValueError("evaluation_context_exceeds_model_context")
    if not isinstance(max_completion_tokens, int) or isinstance(max_completion_tokens, bool) or max_completion_tokens < 1:
        raise ValueError("evaluation_max_completion_tokens_must_be_positive_integer")

    prompt_ids = tokenizer.encode(prompt)
    completion_ids = tokenizer.encode(completion)
    if not prompt_ids:
        raise ValueError("evaluation_prompt_has_no_tokens")
    if not completion_ids:
        raise ValueError("evaluation_completion_has_no_tokens")
    if len(prompt_ids) > context_length:
        raise ValueError("evaluation_prompt_exceeds_context_limit")
    if len(completion_ids) > max_completion_tokens:
        raise ValueError("evaluation_completion_exceeds_limit")

    sequence = prompt_ids + completion_ids
    prompt_length = len(prompt_ids)
    losses = []
    was_training = model.training
    model.eval()
    try:
        with torch.no_grad():
            for target_index in range(prompt_length, len(sequence)):
                start = max(0, target_index - context_length)
                x = torch.tensor([sequence[start:target_index]], dtype=torch.long, device=device)
                logits, _ = model(x)
                log_probabilities = torch.log_softmax(logits[0, -1], dim=-1)
                losses.append(float(-log_probabilities[sequence[target_index]].item()))
    finally:
        model.train(was_training)
    if not losses:
        raise ValueError("evaluation_sample_has_no_evaluable_completion_tokens")
    mean_loss = sum(losses) / len(losses)
    return {
        "metric": "completion_token_cross_entropy",
        "loss": mean_loss,
        "perplexity": math.exp(mean_loss),
        "prompt_tokens": prompt_length,
        "completion_tokens": len(completion_ids),
        "evaluated_completion_tokens": len(losses),
        "context_length": context_length,
        "prompt_truncated": False,
        "completion_truncated": False,
    }


@torch.no_grad() if torch is not None else (lambda fn: fn)
def run_domain_suite(model, tokenizer, suite, *, device="cpu", max_new_tokens=16,
                     temperature=1.0, top_k=None, top_p=None, seed=None,
                     context_length=None, max_completion_tokens=4096):
    _require_torch()
    from .inference import generate_text

    aggregates = {domain: {"count": 0, "loss_sum": 0.0, "completion_tokens": 0,
                           "prompt_tokens": 0, "sample_loss_sum": 0.0}
                  for domain in DOMAINS}
    samples = []
    for row in suite:
        try:
            score = completion_loss(
                model, tokenizer, row["prompt"], row["completion"], device=device,
                context_length=context_length, max_completion_tokens=max_completion_tokens,
            )
        except ValueError as exc:
            raise ValueError(f"evaluation_sample:{row['id']}:{exc}") from exc
        generation = generate_text(model, tokenizer, row["prompt"],
                                   max_new_tokens=max_new_tokens,
                                   temperature=temperature, top_k=top_k,
                                   top_p=top_p, device=device, seed=seed)
        domain = row["domain"]
        evaluated = score["evaluated_completion_tokens"]
        aggregates[domain]["count"] += 1
        aggregates[domain]["loss_sum"] += score["loss"] * evaluated
        aggregates[domain]["completion_tokens"] += evaluated
        aggregates[domain]["prompt_tokens"] += score["prompt_tokens"]
        aggregates[domain]["sample_loss_sum"] += score["loss"]
        samples.append({
            "id": row["id"], "domain": domain, "prompt": row["prompt"],
            "reference_completion": row["completion"],
            "metric": score["metric"],
            "completion_loss": score["loss"],
            "completion_perplexity": score["perplexity"],
            "prompt_tokens": score["prompt_tokens"],
            "completion_tokens": score["completion_tokens"],
            "evaluated_completion_tokens": evaluated,
            "context_length": score["context_length"],
            "generated_text": generation["text"],
        })
    domains = {}
    for domain, aggregate in aggregates.items():
        count = aggregate["count"]
        evaluated = aggregate["completion_tokens"]
        token_weighted_loss = (aggregate["loss_sum"] / evaluated) if evaluated else None
        domains[domain] = {
            "metric": "completion_token_cross_entropy",
            "count": count,
            "completion_tokens": evaluated,
            "prompt_tokens": aggregate["prompt_tokens"],
            "mean_loss": token_weighted_loss,
            "mean_perplexity": math.exp(token_weighted_loss) if token_weighted_loss is not None else None,
            "mean_sample_loss": (aggregate["sample_loss_sum"] / count) if count else None,
        }
    return {
        "metric": "completion_token_cross_entropy",
        "domains": domains,
        "samples": samples,
        "prompt_tokens_included_in_loss": False,
        "disclaimer": "Completion-only scores are descriptive measurements of an experimental checkpoint, not evidence of acquired specialization.",
    }


def write_evaluation_report(path, report):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2, sort_keys=True)
    return path
