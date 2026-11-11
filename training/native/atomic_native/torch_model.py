"""Native PyTorch decoder-only Transformer for AXYRON ATOMIC — Autonomous Evolution Engine.

Every parameter is initialized locally from a deterministic normal distribution.
This module never loads pretrained weights, adapters, teachers, or external tokenizers.
"""
from __future__ import annotations
import math

try:
    import torch
    from torch import nn
    from torch.nn import functional as F
except ImportError as exc:  # pragma: no cover - CI installs the CPU wheel explicitly
    raise ImportError("PyTorch is required: install training/native/requirements-optional.txt") from exc


class CausalSelfAttention(nn.Module):
    def __init__(self, d_model: int, n_heads: int, dropout: float):
        super().__init__()
        if d_model % n_heads:
            raise ValueError("d_model_must_be_divisible_by_n_heads")
        self.n_heads = n_heads
        self.head_dim = d_model // n_heads
        self.qkv = nn.Linear(d_model, 3 * d_model, bias=False)
        self.proj = nn.Linear(d_model, d_model, bias=False)
        self.dropout = dropout

    def forward(self, x):
        batch, length, width = x.shape
        q, k, v = self.qkv(x).chunk(3, dim=-1)
        def split(t):
            return t.view(batch, length, self.n_heads, self.head_dim).transpose(1, 2)
        q, k, v = split(q), split(k), split(v)
        y = F.scaled_dot_product_attention(q, k, v, dropout_p=self.dropout if self.training else 0.0, is_causal=True)
        y = y.transpose(1, 2).contiguous().view(batch, length, width)
        return self.proj(y)


class TransformerBlock(nn.Module):
    def __init__(self, d_model, n_heads, d_ff, dropout):
        super().__init__()
        self.norm1 = nn.LayerNorm(d_model)
        self.attn = CausalSelfAttention(d_model, n_heads, dropout)
        self.attention_backend_effective = "scaled_dot_product_attention_dispatch_not_verified"
        self.norm2 = nn.LayerNorm(d_model)
        self.ff = nn.Sequential(nn.Linear(d_model, d_ff), nn.GELU(), nn.Linear(d_ff, d_model))
        self.dropout = nn.Dropout(dropout)

    def forward(self, x):
        x = x + self.dropout(self.attn(self.norm1(x)))
        return x + self.dropout(self.ff(self.norm2(x)))


class AtomicTorchDecoder(nn.Module):
    """Native causal decoder initialized from random normal weights."""

    def __init__(self, config, attention_backend="sdpa"):
        super().__init__()
        config.validate()
        self.config = config
        self.gradient_checkpointing = False
        self.attention_backend_requested = attention_backend
        self.attention_backend_selected = attention_backend
        self.attention_backend_effective = "sdpa_internal_not_verified"
        self.attention_backend_effective_verified = False
        rng_state = torch.random.get_rng_state()
        try:
            self.token_embedding = nn.Embedding(config.vocab_size, config.d_model)
            self.position_embedding = nn.Embedding(config.context_length, config.d_model)
            self.blocks = nn.ModuleList([
                TransformerBlock(config.d_model, config.n_heads, config.d_ff, config.dropout)
                for _ in range(config.n_layers)
            ])
            self.final_norm = nn.LayerNorm(config.d_model)
            self.lm_head = nn.Linear(config.d_model, config.vocab_size, bias=False)
            torch.manual_seed(config.seed)
            self.apply(self._init_weights)
            nn.init.normal_(self.token_embedding.weight, mean=0.0, std=0.02)
            nn.init.normal_(self.position_embedding.weight, mean=0.0, std=0.02)
            nn.init.normal_(self.lm_head.weight, mean=0.0, std=0.02)
        finally:
            torch.random.set_rng_state(rng_state)
        self.native_random_init = True

    @staticmethod
    def _init_weights(module):
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)
            if module.bias is not None:
                nn.init.zeros_(module.bias)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=0.02)

    def parameter_count(self) -> int:
        return sum(parameter.numel() for parameter in self.parameters())

    def forward(self, input_ids, targets=None):
        if input_ids.ndim != 2 or input_ids.shape[1] < 1:
            raise ValueError("input_ids_must_be_nonempty_2d")
        if input_ids.shape[1] > self.config.context_length:
            raise ValueError("sequence_exceeds_context_length")
        if input_ids.dtype not in (torch.int64, torch.int32):
            raise ValueError("input_ids_must_be_integer_tensor")
        if input_ids.numel() and (int(input_ids.min()) < 0 or int(input_ids.max()) >= self.config.vocab_size):
            raise ValueError("input_ids_out_of_vocab_range")
        if targets is not None and targets.shape != input_ids.shape:
            raise ValueError("targets_shape_must_match_input_ids")
        positions = torch.arange(input_ids.shape[1], device=input_ids.device)
        x = self.token_embedding(input_ids) + self.position_embedding(positions)[None, :, :]
        for block in self.blocks:
            if self.gradient_checkpointing and self.training:
                x = torch.utils.checkpoint.checkpoint(block, x, use_reentrant=False)
            else:
                x = block(x)
        logits = self.lm_head(self.final_norm(x))
        loss = None
        if targets is not None:
            loss = F.cross_entropy(logits.reshape(-1, logits.size(-1)), targets.reshape(-1))
        return logits, loss

    @torch.no_grad()
    def generate(self, input_ids, max_new_tokens=64, temperature=1.0, top_k=None,
                 top_p=None, eos_token_id=None):
        if not isinstance(max_new_tokens, int) or isinstance(max_new_tokens, bool) or not 0 <= max_new_tokens <= 4096:
            raise ValueError("max_new_tokens_must_be_nonnegative_integer")
        if not isinstance(temperature, (int, float)) or not math.isfinite(float(temperature)) or float(temperature) <= 0:
            raise ValueError("temperature_must_be_finite_and_positive")
        if top_k is not None and (not isinstance(top_k, int) or isinstance(top_k, bool) or top_k < 1):
            raise ValueError("top_k_must_be_positive_integer")
        if top_p is not None and (not isinstance(top_p, (int, float)) or not math.isfinite(float(top_p)) or not 0.0 < float(top_p) <= 1.0):
            raise ValueError("top_p_must_be_in_open_closed_unit_interval")
        if eos_token_id is not None and (not isinstance(eos_token_id, int) or not 0 <= eos_token_id < self.config.vocab_size):
            raise ValueError("invalid_eos_token_id")
        if input_ids.ndim != 2 or input_ids.shape[1] < 1:
            raise ValueError("input_ids_must_be_nonempty_2d")
        if input_ids.dtype not in (torch.int64, torch.int32):
            raise ValueError("input_ids_must_be_integer_tensor")
        if input_ids.numel() and (int(input_ids.min()) < 0 or int(input_ids.max()) >= self.config.vocab_size):
            raise ValueError("input_ids_out_of_vocab_range")
        was_training = self.training
        self.eval()
        try:
            return self._generate_loop(input_ids, max_new_tokens, temperature, top_k, top_p, eos_token_id)
        finally:
            self.train(was_training)

    def _generate_loop(self, input_ids, max_new_tokens, temperature, top_k, top_p, eos_token_id):
        for _ in range(max_new_tokens):
            context = input_ids[:, -self.config.context_length:]
            logits, _ = self(context)
            logits = logits[:, -1, :] / float(temperature)
            if top_k is not None:
                values, _ = torch.topk(logits, min(top_k, logits.size(-1)))
                logits[logits < values[:, [-1]]] = -float("inf")
            if top_p is not None:
                sorted_logits, sorted_indices = torch.sort(logits, descending=True, dim=-1)
                cumulative = torch.cumsum(torch.softmax(sorted_logits, dim=-1), dim=-1)
                remove = cumulative - torch.softmax(sorted_logits, dim=-1) > float(top_p)
                sorted_logits[remove] = -float("inf")
                logits = torch.full_like(logits, -float("inf")).scatter(1, sorted_indices, sorted_logits)
            next_id = torch.multinomial(torch.softmax(logits, dim=-1), num_samples=1)
            input_ids = torch.cat((input_ids, next_id), dim=1)
            if eos_token_id is not None and torch.all(next_id == eos_token_id):
                break
        return input_ids
