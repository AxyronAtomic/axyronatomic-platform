"""Native PyTorch decoder-only Transformer/MoE for AxyronAtomic-v1.0-APEX-AEE.

Every parameter is initialized locally from a deterministic normal distribution.
This module never loads pretrained weights, adapters, teachers, or external tokenizers.

Architecture options are opt-in; dense defaults reproduce the original v1 model
exactly so existing dense configurations and checkpoints remain compatible:

* position encoding: learned absolute (default) or RoPE (with linear/NTK/dynamic scaling)
* normalization: LayerNorm (default) or RMSNorm
* feed-forward: GELU MLP (default), SwiGLU, or sparse Mixture-of-Experts
* MoE: router top-k over routed experts, optional shared experts, auxiliary
  load-balance/z-loss, and per-forward router metrics (disabled by default)
* attention: multi-head (default) or grouped-query (``n_kv_heads``)
* LM head: untied (default) or tied embeddings
* inference: incremental KV cache (not used during training)

The module records which attention backend was *requested* and *selected* but does
not claim a specific kernel was dispatched; ``attention_backend_effective_verified``
stays ``False`` unless a caller can prove runtime dispatch.
"""
from __future__ import annotations
import math
from contextlib import nullcontext

try:
    import torch
    from torch import nn
    from torch.nn import functional as F
except ImportError as exc:  # pragma: no cover - CI installs the CPU wheel explicitly
    raise ImportError("PyTorch is required: install training/native/requirements-optional.txt") from exc


# ---------------------------------------------------------------------------
# Normalization
# ---------------------------------------------------------------------------
class RMSNorm(nn.Module):
    def __init__(self, d_model: int, eps: float = 1e-6):
        super().__init__()
        self.weight = nn.Parameter(torch.ones(d_model))
        self.eps = eps

    def forward(self, x):
        variance = x.pow(2).mean(dim=-1, keepdim=True)
        return x * torch.rsqrt(variance + self.eps) * self.weight


def initialize_fsdp_meta_module(module: nn.Module, *, device, init_std: float) -> None:
    """Materialize and initialize one module's direct meta parameters for FSDP.

    FSDP calls this per module before sharding. Initializing only direct
    parameters avoids ever materializing the complete 30B model on one GPU.
    """
    direct_parameters = list(module.parameters(recurse=False))
    has_meta_parameters = any(parameter.is_meta for parameter in direct_parameters)
    has_meta_buffers = any(buffer.is_meta for buffer in module.buffers(recurse=False))
    if not has_meta_parameters and not has_meta_buffers:
        return
    module.to_empty(device=torch.device(device), recurse=False)
    if isinstance(module, RotaryEmbedding):
        inv_freq = 1.0 / (
            module.theta ** (
                torch.arange(0, module.head_dim, 2, dtype=torch.float32, device=device)
                / module.head_dim
            )
        )
        module._base_inv_freq = inv_freq
        module.inv_freq = inv_freq
        return
    if not has_meta_parameters:
        return
    with torch.no_grad():
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=init_std)
            if module.bias is not None:
                nn.init.zeros_(module.bias)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=init_std)
        elif isinstance(module, RMSNorm):
            nn.init.ones_(module.weight)
        elif isinstance(module, nn.LayerNorm):
            if module.weight is not None:
                nn.init.ones_(module.weight)
            if module.bias is not None:
                nn.init.zeros_(module.bias)
        else:
            raise RuntimeError(
                "fsdp_meta_initializer_unsupported_module:"
                f"{type(module).__module__}.{type(module).__qualname__}"
            )


def build_norm(config, d_model: int) -> nn.Module:
    if config.norm_type == "layernorm":
        return nn.LayerNorm(d_model)
    if config.norm_type == "rmsnorm":
        return RMSNorm(d_model)
    raise ValueError("invalid_norm_type")


# ---------------------------------------------------------------------------
# Rotary position embeddings
# ---------------------------------------------------------------------------
def _rotate_half(x):
    half = x.shape[-1] // 2
    return torch.cat((-x[..., half:], x[..., :half]), dim=-1)


class RotaryEmbedding(nn.Module):
    """RoPE with optional linear scaling and NTK-aware dynamic scaling."""

    def __init__(self, head_dim: int, theta: float, scaling_type: str,
                 scaling_factor: float, base_context_length: int):
        super().__init__()
        if head_dim % 2 != 0:
            raise ValueError("rope_requires_even_head_dim")
        self.head_dim = head_dim
        self.theta = float(theta)
        self.scaling_type = scaling_type
        self.scaling_factor = float(scaling_factor)
        self.base_context_length = int(base_context_length)
        self._base_inv_freq = 1.0 / (
            self.theta ** (torch.arange(0, head_dim, 2, dtype=torch.float32) / head_dim)
        )
        self.register_buffer("inv_freq", self._base_inv_freq, persistent=False)

    def _inv_freq_for(self, seq_len: int, device):
        if self.scaling_type in ("ntk", "dynamic") and seq_len > self.base_context_length:
            factor = float(seq_len) / float(self.base_context_length)
            if self.scaling_type == "ntk":
                factor = max(factor, self.scaling_factor)
            # NTK-aware theta extension: theta' = theta * factor^(d/(d-2))
            exponent = self.head_dim / max(1, self.head_dim - 2)
            theta_eff = self.theta * (factor ** exponent)
            return 1.0 / (
                theta_eff ** (torch.arange(0, self.head_dim, 2, dtype=torch.float32, device=device) / self.head_dim)
            )
        return self._base_inv_freq.to(device)

    def forward(self, seq_len: int, offset: int = 0, device=None, dtype=None, scale_seq_len: int | None = None):
        device = device or self.inv_freq.device
        inv_freq = self._inv_freq_for(scale_seq_len or (offset + seq_len), device)
        positions = torch.arange(offset, offset + seq_len, device=device, dtype=torch.float32)
        if self.scaling_type == "linear" and self.scaling_factor != 1.0:
            positions = positions / self.scaling_factor
        freqs = torch.outer(positions, inv_freq)
        emb = torch.cat((freqs, freqs), dim=-1)
        cos = emb.cos()
        sin = emb.sin()
        if dtype is not None:
            cos = cos.to(dtype)
            sin = sin.to(dtype)
        return cos.unsqueeze(0).unsqueeze(0), sin.unsqueeze(0).unsqueeze(0)


def apply_rope(x, cos, sin):
    return (x * cos) + (_rotate_half(x) * sin)


# ---------------------------------------------------------------------------
# Attention
# ---------------------------------------------------------------------------
def _expand_kv(k, v, n_heads):
    if k.size(1) == n_heads:
        return k, v
    if n_heads % k.size(1) != 0:
        raise ValueError("n_heads_must_be_divisible_by_kv_heads")
    repeat = n_heads // k.size(1)
    return (
        k.repeat_interleave(repeat, dim=1),
        v.repeat_interleave(repeat, dim=1),
    )


def _manual_attention(q, k, v, attn_mask, dropout_p):
    k, v = _expand_kv(k, v, q.size(1))
    scale = 1.0 / math.sqrt(q.size(-1))
    scores = torch.matmul(q, k.transpose(-2, -1)) * scale
    if attn_mask is not None:
        scores = scores.masked_fill(~attn_mask, float("-inf"))
    weights = torch.softmax(scores, dim=-1)
    if dropout_p:
        weights = F.dropout(weights, p=dropout_p, training=True)
    return torch.matmul(weights, v)


def _sdpa_context(backend):
    """Force explicit memory-efficient SDPA kernels; never silently fall back to math."""
    if backend in ("flash", "efficient") and torch.cuda.is_available():
        try:
            from torch.backends.cuda import sdp_kernel
            return sdp_kernel(
                enable_flash=backend == "flash",
                enable_math=False,
                enable_mem_efficient=backend == "efficient",
                enable_cudnn=False,
            )
        except Exception as exc:
            raise RuntimeError(f"requested_{backend}_attention_backend_unavailable") from exc
    return nullcontext()


class CausalSelfAttention(nn.Module):
    def __init__(self, d_model: int, n_heads: int, dropout: float,
                 n_kv_heads: int | None = None, attention_backend: str = "sdpa"):
        super().__init__()
        if d_model % n_heads:
            raise ValueError("d_model_must_be_divisible_by_n_heads")
        n_kv_heads = n_kv_heads or n_heads
        if n_heads % n_kv_heads:
            raise ValueError("n_heads_must_be_divisible_by_n_kv_heads")
        self.n_heads = n_heads
        self.n_kv_heads = n_kv_heads
        self.head_dim = d_model // n_heads
        self.q_dim = n_heads * self.head_dim
        self.kv_dim = n_kv_heads * self.head_dim
        self.qkv = nn.Linear(d_model, self.q_dim + 2 * self.kv_dim, bias=False)
        self.proj = nn.Linear(d_model, d_model, bias=False)
        self.dropout = dropout
        self.attention_backend = attention_backend
        self.last_kernel = None

    def _split(self, tensor, heads, batch, length):
        return tensor.view(batch, length, heads, self.head_dim).transpose(1, 2)

    def forward(self, x, cos=None, sin=None, past_kv=None, use_cache=False):
        batch, length, width = x.shape
        qkv = self.qkv(x)
        q = qkv[..., : self.q_dim]
        k = qkv[..., self.q_dim : self.q_dim + self.kv_dim]
        v = qkv[..., self.q_dim + self.kv_dim :]
        q = self._split(q, self.n_heads, batch, length)
        k = self._split(k, self.n_kv_heads, batch, length)
        v = self._split(v, self.n_kv_heads, batch, length)

        if cos is not None and sin is not None:
            # cos/sin are (1, 1, length, head_dim)
            q = apply_rope(q, cos, sin)
            k = apply_rope(k, cos, sin)

        past_len = 0
        if past_kv is not None:
            past_k, past_v = past_kv
            past_len = past_k.size(2)
            k = torch.cat((past_k, k), dim=2)
            v = torch.cat((past_v, v), dim=2)
        present = (k, v) if use_cache else None

        has_past = past_len > 0
        if has_past:
            # Explicit causal mask with the correct offset for cached decoding.
            total = past_len + length
            mask = torch.ones(length, total, dtype=torch.bool, device=x.device)
            mask = torch.tril(mask, diagonal=past_len)
            attn_mask = mask
            is_causal = False
        else:
            attn_mask = None
            is_causal = True

        if self.attention_backend in ("math", "conventional"):
            self.last_kernel = "manual_math"
            manual_mask = attn_mask
            if is_causal:
                manual_mask = torch.ones(length, k.size(2), dtype=torch.bool, device=x.device).tril()
            y = _manual_attention(q, k, v, manual_mask, self.dropout if self.training else 0.0)
        else:
            self.last_kernel = "sdpa_dispatch"
            kwargs = {}
            if attn_mask is not None:
                kwargs["attn_mask"] = attn_mask
            elif is_causal:
                kwargs["is_causal"] = True
            dropout_p = self.dropout if self.training else 0.0
            with _sdpa_context(self.attention_backend):
                if self.n_kv_heads == self.n_heads:
                    y = F.scaled_dot_product_attention(
                        q, k, v, dropout_p=dropout_p, **kwargs,
                    )
                else:
                    # Prefer native grouped-query attention to avoid materializing
                    # repeated K/V heads. Older PyTorch versions may not accept
                    # enable_gqa; only that API-compatibility failure triggers the
                    # expanded-head fallback.
                    try:
                        y = F.scaled_dot_product_attention(
                            q, k, v, dropout_p=dropout_p,
                            enable_gqa=True, **kwargs,
                        )
                    except TypeError as exc:
                        if "enable_gqa" not in str(exc):
                            raise
                        k_expanded, v_expanded = _expand_kv(k, v, self.n_heads)
                        y = F.scaled_dot_product_attention(
                            q, k_expanded, v_expanded,
                            dropout_p=dropout_p, **kwargs,
                        )
        y = y.transpose(1, 2).contiguous().view(batch, length, self.n_heads * self.head_dim)
        return self.proj(y), present

    def tensor_parallelize(self, tp_size: int, tp_rank: int, group=None):
        if tp_size <= 1:
            return self
        from .distributed_train import RowParallelLinear
        if self.n_heads % tp_size != 0 or self.n_kv_heads % tp_size != 0:
            raise ValueError("attention_heads_not_divisible_by_tensor_parallel_size")
        d_model = self.proj.weight.shape[0]
        full_qkv_w = self.qkv.weight.detach().clone()
        full_proj_w = self.proj.weight.detach().clone()
        local_n_heads = self.n_heads // tp_size
        local_n_kv_heads = self.n_kv_heads // tp_size
        local_q_dim = local_n_heads * self.head_dim
        local_kv_dim = local_n_kv_heads * self.head_dim
        local_qkv = _TensorParallelQKV(d_model, local_q_dim, local_kv_dim).to(full_qkv_w.device, dtype=full_qkv_w.dtype)
        local_qkv.weight.data.copy_(_slice_qkv_weight(full_qkv_w, self.n_heads, self.n_kv_heads, self.head_dim, tp_size, tp_rank))
        local_qkv.weight._tensor_parallel_sharded = True
        local_qkv.tp_group = group
        local_qkv.tp_world_size = tp_size
        local_in = local_n_heads * self.head_dim
        proj = RowParallelLinear(d_model, d_model, world_size=tp_size, rank=tp_rank, bias=False, group=group).to(full_proj_w.device, dtype=full_proj_w.dtype)
        col_start = tp_rank * local_in
        proj.weight.data.copy_(full_proj_w[:, col_start:col_start + local_in].contiguous())
        proj.weight._tensor_parallel_sharded = True
        self.qkv = local_qkv
        self.proj = proj
        self.n_heads = local_n_heads
        self.n_kv_heads = local_n_kv_heads
        self.q_dim = local_q_dim
        self.kv_dim = local_kv_dim
        self.tp_size = tp_size
        self.tp_rank = tp_rank
        self.tp_group = group
        return self



class _TensorParallelQKV(nn.Module):
    """Local QKV projection for tensor parallel attention.

    Stores local query heads and local KV heads for this rank so the output
    layout is [q_local | k_local | v_local], matching CausalSelfAttention's
    split logic with local head counts.
    """

    def __init__(self, d_model: int, local_q_dim: int, local_kv_dim: int):
        super().__init__()
        self.weight = nn.Parameter(torch.empty(local_q_dim + 2 * local_kv_dim, d_model))
        self.tp_group = None
        self.tp_world_size = 1

    def forward(self, x):
        if self.tp_world_size > 1:
            from .distributed_train import copy_to_tensor_parallel_region
            x = copy_to_tensor_parallel_region(x, self.tp_group, self.tp_world_size)
        return F.linear(x, self.weight)


def _slice_qkv_weight(full_weight: torch.Tensor, n_heads: int, n_kv_heads: int, head_dim: int,
                      tp_size: int, tp_rank: int) -> torch.Tensor:
    q_dim = n_heads * head_dim
    kv_dim = n_kv_heads * head_dim
    q_local = (n_heads // tp_size) * head_dim
    kv_local = (n_kv_heads // tp_size) * head_dim
    q_start = tp_rank * q_local
    k_start = q_dim + tp_rank * kv_local
    v_start = q_dim + kv_dim + tp_rank * kv_local
    return torch.cat((
        full_weight[q_start:q_start + q_local, :],
        full_weight[k_start:k_start + kv_local, :],
        full_weight[v_start:v_start + kv_local, :],
    ), dim=0).contiguous()


class SwiGLUMLP(nn.Module):
    def __init__(self, d_model, d_ff):
        super().__init__()
        self.gate = nn.Linear(d_model, d_ff, bias=False)
        self.up = nn.Linear(d_model, d_ff, bias=False)
        self.down = nn.Linear(d_ff, d_model, bias=False)

    def forward(self, x):
        return self.down(F.silu(self.gate(x)) * self.up(x))

    def tensor_parallelize(self, tp_size: int, tp_rank: int, group=None):
        if tp_size <= 1:
            return self
        from .distributed_train import ColumnParallelLinear, RowParallelLinear
        d_model = self.gate.weight.shape[1]
        d_ff = self.gate.weight.shape[0]
        if d_ff % tp_size != 0:
            raise ValueError("d_ff_not_divisible_by_tensor_parallel_size")
        local_d_ff = d_ff // tp_size
        row_start = tp_rank * local_d_ff
        device, dtype = self.gate.weight.device, self.gate.weight.dtype
        gate = ColumnParallelLinear(d_model, d_ff, world_size=tp_size, rank=tp_rank, bias=False, group=group).to(device=device, dtype=dtype)
        up = ColumnParallelLinear(d_model, d_ff, world_size=tp_size, rank=tp_rank, bias=False, group=group).to(device=device, dtype=dtype)
        down = RowParallelLinear(d_ff, d_model, world_size=tp_size, rank=tp_rank, bias=False, group=group).to(device=device, dtype=dtype)
        gate.weight.data.copy_(self.gate.weight.data[row_start:row_start + local_d_ff, :].contiguous())
        up.weight.data.copy_(self.up.weight.data[row_start:row_start + local_d_ff, :].contiguous())
        down.weight.data.copy_(self.down.weight.data[:, row_start:row_start + local_d_ff].contiguous())
        gate.weight._tensor_parallel_sharded = True
        up.weight._tensor_parallel_sharded = True
        down.weight._tensor_parallel_sharded = True
        self.gate, self.up, self.down = gate, up, down
        return self


def build_mlp(config, d_model, d_ff, dropout):
    if config.mlp_type == "gelu":
        # Sequential layout preserved for checkpoint/growth compatibility (index 2 = down projection).
        return nn.Sequential(nn.Linear(d_model, d_ff), nn.GELU(), nn.Linear(d_ff, d_model))
    if config.mlp_type == "swiglu":
        return SwiGLUMLP(d_model, d_ff)
    raise ValueError("invalid_mlp_type")


class MoeFeedForward(nn.Module):
    """Sparse MoE FFN with top-k routed experts and optional shared experts."""

    def __init__(self, config):
        super().__init__()
        if not config.uses_moe:
            raise ValueError("moe_feed_forward_requires_routed_experts")
        self.n_routed_experts = int(config.n_routed_experts)
        self.n_shared_experts = int(getattr(config, "n_shared_experts", 0) or 0)
        self.n_activated_experts = int(config.n_activated_experts)
        self.aux_loss_coef = float(getattr(config, "moe_router_aux_loss_coef", 0.01))
        self.z_loss_coef = float(getattr(config, "moe_router_z_loss_coef", 0.0))
        self.jitter_noise = float(getattr(config, "moe_jitter_noise", 0.0))
        self.capacity_factor = float(getattr(config, "moe_expert_capacity_factor", 0.0))
        self.normalize_expert_weights = bool(getattr(config, "moe_normalize_expert_weights", True))
        self.router = nn.Linear(config.d_model, self.n_routed_experts, bias=bool(getattr(config, "moe_router_bias", False)))
        self.routed_experts = nn.ModuleList([
            build_mlp(config, config.d_model, config.d_ff, config.dropout)
            for _ in range(self.n_routed_experts)
        ])
        self.shared_experts = nn.ModuleList([
            build_mlp(config, config.d_model, config.d_ff, config.dropout)
            for _ in range(self.n_shared_experts)
        ])
        self.last_aux_loss = None
        self.last_router_metrics = None

    def _init_metrics(self, device, dtype):
        zero = torch.zeros((), device=device, dtype=dtype)
        return {
            "router_aux_loss": zero,
            "router_z_loss": zero,
            "router_tokens": torch.zeros((), device=device, dtype=torch.float32),
            "router_dropped_tokens": torch.zeros((), device=device, dtype=torch.float32),
            "routed_expert_counts": torch.zeros(self.n_routed_experts, device=device, dtype=torch.float32),
            "routed_expert_prob_mass": torch.zeros(self.n_routed_experts, device=device, dtype=torch.float32),
        }

    def forward(self, x):
        flat = x.reshape(-1, x.shape[-1])
        token_count = flat.shape[0]
        dtype = x.dtype
        if token_count == 0:
            self.last_aux_loss = x.new_zeros(())
            self.last_router_metrics = self._init_metrics(x.device, dtype)
            return x

        router_input = flat
        if self.training and self.jitter_noise > 0.0:
            low = 1.0 - self.jitter_noise
            high = 1.0 + self.jitter_noise
            router_input = router_input * (low + (high - low) * torch.rand_like(router_input))

        logits = self.router(router_input.float())
        probs = torch.softmax(logits, dim=-1)
        topk_probs, topk_indices = torch.topk(probs, k=self.n_activated_experts, dim=-1)
        if self.normalize_expert_weights:
            weights = topk_probs / topk_probs.sum(dim=-1, keepdim=True).clamp_min(1e-9)
        else:
            weights = topk_probs
        weights = weights.to(dtype)

        combined = x.new_zeros(flat.shape)
        if self.n_shared_experts:
            for expert in self.shared_experts:
                combined = combined + expert(flat).to(dtype)

        expert_counts = torch.zeros(self.n_routed_experts, device=x.device, dtype=torch.float32)
        dropped = torch.zeros((), device=x.device, dtype=torch.float32)
        capacity = None
        if self.capacity_factor > 0.0:
            capacity = max(1, int(math.ceil(self.capacity_factor * token_count * self.n_activated_experts / self.n_routed_experts)))

        for expert_index, expert in enumerate(self.routed_experts):
            token_positions, slot_positions = torch.where(topk_indices == expert_index)
            if token_positions.numel() == 0:
                continue
            if capacity is not None and token_positions.numel() > capacity:
                # Keep the strongest router assignments for this expert instead
                # of dropping an arbitrary random subset. This makes capacity
                # overflow reproducible for fixed router outputs and preserves
                # the highest-confidence routes.
                assignment_weights = weights[token_positions, slot_positions].float()
                keep = torch.topk(assignment_weights, k=capacity, sorted=False).indices
                dropped = dropped + float(token_positions.numel() - capacity)
                token_positions = token_positions.index_select(0, keep)
                slot_positions = slot_positions.index_select(0, keep)
            if token_positions.numel() == 0:
                continue
            expert_counts[expert_index] = float(token_positions.numel())
            expert_input = flat.index_select(0, token_positions)
            expert_output = expert(expert_input).to(dtype)
            expert_weight = weights[token_positions, slot_positions].unsqueeze(-1)
            combined.index_add_(0, token_positions, expert_output * expert_weight)

        importance = probs.mean(dim=0)
        # Normalize assignment frequency over all top-k routing slots. Without
        # the top-k divisor, the auxiliary balancing objective is inflated by k.
        assignment_slots = token_count * self.n_activated_experts
        load = expert_counts / max(1.0, float(assignment_slots))
        aux_loss = (float(self.n_routed_experts) * (importance * load).sum()).to(dtype)
        z_loss = torch.logsumexp(logits, dim=-1).pow(2).mean().to(dtype)
        total_aux = aux_loss * self.aux_loss_coef + z_loss * self.z_loss_coef

        self.last_aux_loss = total_aux
        self.last_router_metrics = {
            "router_aux_loss": aux_loss.detach(),
            "router_z_loss": z_loss.detach(),
            "router_tokens": torch.tensor(float(token_count), device=x.device),
            "router_dropped_tokens": dropped.detach(),
            "routed_expert_counts": expert_counts.detach(),
            "routed_expert_prob_mass": importance.detach() * float(token_count),
        }
        return combined.view_as(x)

    def tensor_parallelize(self, tp_size: int, tp_rank: int, group=None):
        if tp_size <= 1:
            return self
        for i, expert in enumerate(self.routed_experts):
            self.routed_experts[i] = tensor_parallelize_mlp(expert, tp_size, tp_rank, group)
        for i, expert in enumerate(self.shared_experts):
            self.shared_experts[i] = tensor_parallelize_mlp(expert, tp_size, tp_rank, group)
        return self


def build_feed_forward(config):
    if config.uses_moe:
        return MoeFeedForward(config)
    return build_mlp(config, config.d_model, config.d_ff, config.dropout)


def tensor_parallelize_mlp(module, tp_size: int, tp_rank: int, group=None):
    if tp_size <= 1:
        return module
    if isinstance(module, SwiGLUMLP):
        return module.tensor_parallelize(tp_size, tp_rank, group)
    if isinstance(module, nn.Sequential):
        # Expected gelu layout: Linear(d_model,d_ff), GELU, Linear(d_ff,d_model)
        if len(module) < 3 or not isinstance(module[0], nn.Linear) or not isinstance(module[2], nn.Linear):
            return module
        from .distributed_train import ColumnParallelLinear, RowParallelLinear
        fc1, fc2 = module[0], module[2]
        d_ff, d_model = fc1.weight.shape
        if d_ff % tp_size != 0:
            raise ValueError("d_ff_not_divisible_by_tensor_parallel_size")
        local_d_ff = d_ff // tp_size
        row_start = tp_rank * local_d_ff
        device, dtype = fc1.weight.device, fc1.weight.dtype
        col = ColumnParallelLinear(d_model, d_ff, world_size=tp_size, rank=tp_rank, bias=fc1.bias is not None, group=group).to(device=device, dtype=dtype)
        row = RowParallelLinear(d_ff, d_model, world_size=tp_size, rank=tp_rank, bias=fc2.bias is not None, group=group).to(device=device, dtype=dtype)
        col.weight.data.copy_(fc1.weight.data[row_start:row_start + local_d_ff, :].contiguous())
        if fc1.bias is not None and col.bias is not None:
            col.bias.data.copy_(fc1.bias.data[row_start:row_start + local_d_ff].contiguous())
            col.bias._tensor_parallel_sharded = True
        row.weight.data.copy_(fc2.weight.data[:, row_start:row_start + local_d_ff].contiguous())
        if fc2.bias is not None and row.bias is not None:
            row.bias.data.copy_(fc2.bias.data.contiguous())
        col.weight._tensor_parallel_sharded = True
        row.weight._tensor_parallel_sharded = True
        module[0] = col
        module[2] = row
        return module
    if isinstance(module, MoeFeedForward):
        return module.tensor_parallelize(tp_size, tp_rank, group)
    return module


class TransformerBlock(nn.Module):
    def __init__(self, config, d_model, n_heads, d_ff, dropout, attention_backend="sdpa"):
        super().__init__()
        self.norm1 = build_norm(config, d_model)
        self.attn = CausalSelfAttention(
            d_model, n_heads, dropout,
            n_kv_heads=config.effective_n_kv_heads,
            attention_backend=attention_backend,
        )
        self.attention_backend_effective = "scaled_dot_product_attention_dispatch_not_verified"
        self.norm2 = build_norm(config, d_model)
        self.ff = build_feed_forward(config)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x, cos=None, sin=None, past_kv=None, use_cache=False):
        attn_out, present = self.attn(self.norm1(x), cos=cos, sin=sin, past_kv=past_kv, use_cache=use_cache)
        x = x + self.dropout(attn_out)
        x = x + self.dropout(self.ff(self.norm2(x)))
        return x, present

    def tensor_parallelize(self, tp_size: int, tp_rank: int, group=None):
        self.attn.tensor_parallelize(tp_size, tp_rank, group)
        tensor_parallelize_mlp(self.ff, tp_size, tp_rank, group)
        return self


class KVCache(list):
    """Layer KV tensors plus the fixed RoPE context used to encode their keys."""

    def __init__(self, rope_context_length: int | None = None):
        super().__init__()
        self.rope_context_length = rope_context_length


class AtomicPipelineStage(nn.Module):
    """Manual pipeline stage for AtomicTorchDecoder.

    Stage 0 owns embeddings and the first contiguous block range.
    Middle stages own block ranges only. The last stage owns the final block
    range, final norm, and logits/loss. For tied embeddings, the last stage
    materializes a local LM head copy so each stage has disjoint parameters.
    """

    def __init__(self, full_model: "AtomicTorchDecoder", stage_index: int, stage_count: int,
                 start_layer: int, end_layer: int):
        super().__init__()
        self.config = full_model.config
        self.gradient_checkpointing = bool(getattr(full_model, "gradient_checkpointing", False))
        self.stage_index = int(stage_index)
        self.stage_count = int(stage_count)
        self.start_layer = int(start_layer)
        self.end_layer = int(end_layer)
        self.is_first_stage = self.stage_index == 0
        self.is_last_stage = self.stage_index == self.stage_count - 1
        self.tensor_parallel_size = int(getattr(full_model, "tensor_parallel_size", 1))
        self.tensor_parallel_rank = int(getattr(full_model, "tensor_parallel_rank", 0))
        for attr in ("attention_backend_requested", "attention_backend_selected",
                     "attention_backend_effective", "attention_backend_effective_verified"):
            if hasattr(full_model, attr):
                setattr(self, attr, getattr(full_model, attr))

        if self.is_first_stage:
            self.token_embedding = full_model.token_embedding
            self.position_embedding = getattr(full_model, "position_embedding", None)
            self.rotary = getattr(full_model, "rotary", None)
        else:
            self.token_embedding = None
            self.position_embedding = None
            self.rotary = None
        self.blocks = nn.ModuleList([full_model.blocks[i] for i in range(self.start_layer, self.end_layer)])
        if self.is_last_stage:
            self.final_norm = full_model.final_norm
            if getattr(full_model, "lm_head", None) is not None:
                self.lm_head = full_model.lm_head
            elif self.config.tie_embeddings:
                head = nn.Linear(self.config.d_model, self.config.vocab_size, bias=False)
                head.weight.data.copy_(full_model.token_embedding.weight.data)
                self.lm_head = head
            else:
                self.lm_head = None
        else:
            self.final_norm = None
            self.lm_head = None
        self.last_aux_loss = None
        self.last_router_metrics = None

    def pipeline_stage_ranges(self, stage_count: int):
        if not isinstance(stage_count, int) or stage_count < 1:
            raise ValueError("invalid_pipeline_stage_count")
        n = len(self.blocks)
        if n % stage_count != 0:
            raise ValueError("n_layers_must_be_divisible_by_pipeline_parallel_size")
        per = n // stage_count
        return [(i * per, (i + 1) * per) for i in range(stage_count)]

    def build_pipeline_stage(self, stage_index: int, stage_count: int):
        ranges = self.pipeline_stage_ranges(stage_count)
        if stage_index < 0 or stage_index >= stage_count:
            raise ValueError("invalid_pipeline_stage_index")
        start, end = ranges[stage_index]
        return AtomicPipelineStage(self, stage_index, stage_count, start, end)

    def parameter_count(self) -> int:
        return sum(parameter.numel() for parameter in self.parameters())

    def router_metrics(self):
        if not self.config.uses_moe:
            return None
        metrics = []
        for local_index, block in enumerate(self.blocks):
            ff = getattr(block, "ff", None)
            data = getattr(ff, "last_router_metrics", None)
            if data is None:
                continue
            row = {"layer": self.start_layer + local_index}
            for key, value in data.items():
                if isinstance(value, torch.Tensor):
                    if value.numel() == 1:
                        row[key] = float(value.detach().float().cpu().item())
                    else:
                        row[key] = [float(v) for v in value.detach().float().cpu().tolist()]
                else:
                    row[key] = value
            metrics.append(row)
        return metrics or None

    def _embed_local(self, input_ids):
        length = input_ids.shape[1]
        x = self.token_embedding(input_ids)
        cos = sin = None
        if self.position_embedding is not None:
            positions = torch.arange(0, length, device=input_ids.device)
            if positions.numel() and int(positions.max()) >= self.position_embedding.num_embeddings:
                raise ValueError("sequence_exceeds_context_length")
            x = x + self.position_embedding(positions)[None, :, :]
        else:
            cos, sin = self.rotary(length, offset=0, device=input_ids.device, dtype=x.dtype)
        return x, cos, sin

    def _logits_local(self, hidden):
        if self.lm_head is not None:
            return self.lm_head(hidden)
        raise RuntimeError("pipeline_last_stage_missing_lm_head")

    def forward(self, *args):
        if self.is_first_stage:
            if not args:
                raise ValueError("pipeline_first_stage_requires_input_ids")
            input_ids = args[0]
            x, cos, sin = self._embed_local(input_ids)
        else:
            if not args:
                raise ValueError("pipeline_stage_requires_hidden_input")
            x = args[0]
            cos = sin = None
            if self.config.position_encoding != "learned":
                rotary = RotaryEmbedding(
                    self.config.head_dim, self.config.rope_theta, self.config.rope_scaling_type,
                    self.config.rope_scaling_factor, self.config.context_length,
                )
                cos, sin = rotary(x.shape[1], offset=0, device=x.device, dtype=x.dtype)
        aux = None
        for block in self.blocks:
            x, _present = block(x, cos=cos, sin=sin, past_kv=None, use_cache=False)
            block_aux = getattr(block.ff, "last_aux_loss", None)
            if block_aux is not None:
                aux = block_aux if aux is None else (aux + block_aux)
        if aux is not None:
            self.last_aux_loss = aux
            self.last_router_metrics = self.router_metrics()
        elif self.config.uses_moe:
            self.last_aux_loss = x.new_zeros(())
            self.last_router_metrics = self.router_metrics()
        else:
            self.last_aux_loss = None
            self.last_router_metrics = None
        if not self.is_last_stage:
            return x
        hidden = self.final_norm(x)
        logits = self._logits_local(hidden)
        targets = args[1] if len(args) > 1 else None
        if targets is None:
            return logits
        loss = F.cross_entropy(logits.reshape(-1, logits.size(-1)), targets.reshape(-1))
        if self.last_aux_loss is not None:
            loss = loss + self.last_aux_loss
        return logits, loss


class AtomicTorchDecoder(nn.Module):
    """Native causal decoder initialized from random normal weights."""

    def __init__(self, config, attention_backend="sdpa"):
        super().__init__()
        config.validate()
        self.config = config
        self.gradient_checkpointing = False
        self.gradient_checkpointing_every_n_layers = 1
        self.gradient_checkpointing_last_n_layers = 0
        self.attention_backend_requested = attention_backend
        self.attention_backend_selected = attention_backend
        self.attention_backend_effective = "sdpa_internal_not_verified"
        self.attention_backend_effective_verified = False
        rng_state = torch.random.get_rng_state()
        try:
            self.token_embedding = nn.Embedding(config.vocab_size, config.d_model)
            if config.position_encoding == "learned":
                self.position_embedding = nn.Embedding(config.effective_max_context_length, config.d_model)
            else:
                self.position_embedding = None
                self.rotary = RotaryEmbedding(
                    config.head_dim, config.rope_theta, config.rope_scaling_type,
                    config.rope_scaling_factor, config.context_length,
                )
            self.blocks = nn.ModuleList([
                TransformerBlock(config, config.d_model, config.n_heads, config.d_ff,
                                config.dropout, attention_backend=attention_backend)
                for _ in range(config.n_layers)
            ])
            self.final_norm = build_norm(config, config.d_model)
            if config.tie_embeddings:
                self.lm_head = None
            else:
                self.lm_head = nn.Linear(config.d_model, config.vocab_size, bias=False)
            # Parameters are initialized on CPU; avoid mutating CUDA RNG state.
            torch.random.default_generator.manual_seed(config.seed)
            self.apply(self._init_weights)
            nn.init.normal_(self.token_embedding.weight, mean=0.0, std=config.init_std)
            if self.position_embedding is not None:
                nn.init.normal_(self.position_embedding.weight, mean=0.0, std=config.init_std)
            if self.lm_head is not None:
                nn.init.normal_(self.lm_head.weight, mean=0.0, std=config.init_std)
        finally:
            torch.random.set_rng_state(rng_state)
        self.native_random_init = True
        self.last_aux_loss = None
        self.last_router_metrics = None
        self.tensor_parallel_size = 1
        self.tensor_parallel_rank = 0

    def pipeline_stage_ranges(self, stage_count: int):
        if not isinstance(stage_count, int) or stage_count < 1:
            raise ValueError("invalid_pipeline_stage_count")
        n = len(self.blocks)
        if n % stage_count != 0:
            raise ValueError("n_layers_must_be_divisible_by_pipeline_parallel_size")
        per = n // stage_count
        return [(i * per, (i + 1) * per) for i in range(stage_count)]

    def build_pipeline_stage(self, stage_index: int, stage_count: int):
        ranges = self.pipeline_stage_ranges(stage_count)
        if stage_index < 0 or stage_index >= stage_count:
            raise ValueError("invalid_pipeline_stage_index")
        start, end = ranges[stage_index]
        return AtomicPipelineStage(self, stage_index, stage_count, start, end)

    def parameter_count(self) -> int:
        return sum(parameter.numel() for parameter in self.parameters())

    def total_parameter_count(self) -> int:
        return self.parameter_count()

    def active_parameter_count(self) -> int:
        return int(self.config.active_parameter_count())

    def parameter_accounting(self) -> dict:
        accounting = self.config.parameter_accounting()
        accounting["realized_total_parameters"] = int(self.parameter_count())
        return accounting

    def tensor_parallelize(self, tp_size: int, tp_rank: int, group=None):
        if tp_size <= 1:
            return self
        for block in self.blocks:
            block.tensor_parallelize(tp_size, tp_rank, group)
        self.tensor_parallel_size = int(tp_size)
        self.tensor_parallel_rank = int(tp_rank)
        return self

    def router_metrics(self):
        if not self.config.uses_moe:
            return None
        metrics = []
        for index, block in enumerate(self.blocks):
            ff = getattr(block, "ff", None)
            data = getattr(ff, "last_router_metrics", None)
            if data is None:
                continue
            row = {"layer": index}
            for key, value in data.items():
                if isinstance(value, torch.Tensor):
                    if value.numel() == 1:
                        row[key] = float(value.detach().float().cpu().item())
                    else:
                        row[key] = [float(v) for v in value.detach().float().cpu().tolist()]
                else:
                    row[key] = value
            metrics.append(row)
        return metrics or None

    def _init_weights(self, module):
        std = self.config.init_std
        if isinstance(module, nn.Linear):
            nn.init.normal_(module.weight, mean=0.0, std=std)
            if module.bias is not None:
                nn.init.zeros_(module.bias)
        elif isinstance(module, nn.Embedding):
            nn.init.normal_(module.weight, mean=0.0, std=std)

    def _logits(self, hidden):
        if self.lm_head is not None:
            return self.lm_head(hidden)
        return F.linear(hidden, self.token_embedding.weight)

    def _embed(self, input_ids, past_len=0, rope_context_length=None):
        length = input_ids.shape[1]
        x = self.token_embedding(input_ids)
        cos = sin = None
        if self.position_embedding is not None:
            positions = torch.arange(past_len, past_len + length, device=input_ids.device)
            if int(positions.max()) >= self.position_embedding.num_embeddings:
                raise ValueError("sequence_exceeds_context_length")
            x = x + self.position_embedding(positions)[None, :, :]
        else:
            cos, sin = self.rotary(length, offset=past_len, device=input_ids.device, dtype=x.dtype,
                                  scale_seq_len=rope_context_length)
        return x, cos, sin

    def _validate_input_ids(self, input_ids):
        if input_ids.ndim != 2 or input_ids.shape[1] < 1:
            raise ValueError("input_ids_must_be_nonempty_2d")
        if input_ids.dtype not in (torch.int64, torch.int32):
            raise ValueError("input_ids_must_be_integer_tensor")
        if input_ids.numel() and (int(input_ids.min()) < 0 or int(input_ids.max()) >= self.config.vocab_size):
            raise ValueError("input_ids_out_of_vocab_range")

    def _collect_aux_loss(self, device, dtype):
        aux = None
        if not self.config.uses_moe:
            self.last_aux_loss = None
            self.last_router_metrics = None
            return None
        for block in self.blocks:
            ff = getattr(block, "ff", None)
            value = getattr(ff, "last_aux_loss", None)
            if value is None:
                continue
            aux = value if aux is None else (aux + value)
        if aux is None:
            aux = torch.zeros((), device=device, dtype=dtype)
        self.last_aux_loss = aux
        self.last_router_metrics = self.router_metrics()
        return aux

    def forward_with_cache(self, input_ids, past_key_values=None, use_cache=False,
                           rope_context_length: int | None = None):
        self._validate_input_ids(input_ids)
        past_len = 0
        if past_key_values:
            past_len = past_key_values[0][0].size(2)
        total_length = past_len + input_ids.shape[1]
        if total_length > self.config.effective_max_context_length:
            raise ValueError("sequence_exceeds_context_length")

        # Dynamic/NTK RoPE must use one scale for every key stored in a cache.
        # Changing the scale mid-generation would make cached keys inconsistent
        # with newly encoded queries/keys.
        dynamic_rope = (
            self.position_embedding is None
            and self.config.rope_scaling_type in ("ntk", "dynamic")
        )
        cached_rope_context = getattr(past_key_values, "rope_context_length", None)
        if dynamic_rope and past_len > 0:
            if cached_rope_context is None:
                raise ValueError("cached_dynamic_rope_requires_fixed_context_length")
            if rope_context_length is None:
                rope_context_length = cached_rope_context
            elif rope_context_length != cached_rope_context:
                raise ValueError("cached_dynamic_rope_context_length_mismatch")
        elif dynamic_rope and use_cache and rope_context_length is None:
            raise ValueError("cached_dynamic_rope_requires_fixed_context_length")

        if rope_context_length is not None:
            if (not isinstance(rope_context_length, int) or isinstance(rope_context_length, bool)
                    or rope_context_length < total_length
                    or rope_context_length > self.config.effective_max_context_length):
                raise ValueError("invalid_rope_context_length")

        x, cos, sin = self._embed(
            input_ids, past_len=past_len, rope_context_length=rope_context_length
        )
        present = KVCache(rope_context_length) if use_cache else None
        aux = None
        checkpoint_every_n = int(getattr(self, "gradient_checkpointing_every_n_layers", 1) or 1)
        if checkpoint_every_n < 1:
            checkpoint_every_n = 1
        checkpoint_last_n = int(getattr(self, "gradient_checkpointing_last_n_layers", 0) or 0)
        total_blocks = len(self.blocks)
        for index, block in enumerate(self.blocks):
            past = past_key_values[index] if past_key_values is not None else None
            selective = bool(self.gradient_checkpointing)
            if selective and (past is not None or use_cache or not self.training):
                selective = False
            if selective and checkpoint_every_n > 1 and (index % checkpoint_every_n) != 0:
                selective = False
            if selective and checkpoint_last_n > 0 and index < max(0, total_blocks - checkpoint_last_n):
                # when last_n is set, prefer checkpointing only tail blocks unless every_n also matched
                if checkpoint_every_n <= 1:
                    selective = False
            if selective:
                def _run_block(hidden, _block=block):
                    out, _present = _block(hidden, cos=cos, sin=sin, past_kv=None, use_cache=False)
                    block_aux = getattr(_block.ff, "last_aux_loss", None)
                    if block_aux is None:
                        block_aux = hidden.new_zeros(())
                    return out, block_aux
                x, block_aux = torch.utils.checkpoint.checkpoint(_run_block, x, use_reentrant=False)
                aux = block_aux if aux is None else (aux + block_aux)
                layer_present = None
            else:
                x, layer_present = block(x, cos=cos, sin=sin, past_kv=past, use_cache=use_cache)
                block_aux = getattr(block.ff, "last_aux_loss", None)
                if block_aux is not None:
                    aux = block_aux if aux is None else (aux + block_aux)
            if use_cache:
                present.append(layer_present)
        hidden = self.final_norm(x)
        logits = self._logits(hidden)
        if self.config.uses_moe:
            if aux is None:
                aux = hidden.new_zeros(())
            self.last_aux_loss = aux
            self.last_router_metrics = self.router_metrics()
        else:
            self.last_aux_loss = None
            self.last_router_metrics = None
        return logits, present

    def forward(self, input_ids, targets=None):
        if targets is not None and targets.shape != input_ids.shape:
            raise ValueError("targets_shape_must_match_input_ids")
        logits, _ = self.forward_with_cache(input_ids)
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
        if top_p is not None and (not isinstance(top_p, (int, float)) or isinstance(top_p, bool) or not math.isfinite(float(top_p)) or not 0.0 < float(top_p) <= 1.0):
            raise ValueError("top_p_must_be_in_open_closed_unit_interval")
        if eos_token_id is not None and (not isinstance(eos_token_id, int) or isinstance(eos_token_id, bool) or not 0 <= eos_token_id < self.config.vocab_size):
            raise ValueError("invalid_eos_token_id")
        self._validate_input_ids(input_ids)
        if input_ids.shape[1] > self.config.effective_max_context_length:
            raise ValueError("sequence_exceeds_context_length")
        was_training = self.training
        self.eval()
        try:
            return self._generate_loop(input_ids, max_new_tokens, temperature, top_k, top_p, eos_token_id)
        finally:
            self.train(was_training)

    def _generate_loop(self, input_ids, max_new_tokens, temperature, top_k, top_p, eos_token_id):
        past = None
        next_input = input_ids
        rope_context_length = min(
            self.config.effective_max_context_length,
            input_ids.shape[1] + max_new_tokens,
        )
        for _ in range(max_new_tokens):
            if next_input.shape[1] + (0 if past is None else past[0][0].size(2)) > self.config.effective_max_context_length:
                break
            logits, past = self.forward_with_cache(
                next_input, past_key_values=past, use_cache=True,
                rope_context_length=rope_context_length,
            )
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
            next_input = next_id
            if eos_token_id is not None and torch.all(next_id == eos_token_id):
                break
        return input_ids
