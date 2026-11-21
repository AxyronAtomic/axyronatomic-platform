import json
import os

import pytest
import torch

from atomic_native.config import AtomicModelConfig
from atomic_native.parameter_intelligence import (
    STATUS_CHECKPOINT_VERIFIED,
    STATUS_CONFIGURED,
    STATUS_INSTANTIATED,
    STATUS_UNVERIFIED,
    build_parameter_report,
    build_profile_parameter_report,
    config_parameter_breakdown,
    cross_verify_parameter_sources,
    inspect_checkpoint_parameters,
    instantiate_parameter_report,
)
from atomic_native.scaling import get_preset
from atomic_native.torch_model import AtomicTorchDecoder


def tiny_dense_cfg():
    return AtomicModelConfig(
        vocab_size=257, context_length=32, n_layers=2, d_model=64, n_heads=4, d_ff=128,
        dropout=0.0, seed=7, init="random", gradient_checkpointing_every_n_layers=1,
        position_encoding="learned", norm_type="layernorm", mlp_type="gelu",
        n_kv_heads=0, tie_embeddings=False,
    )


def tiny_moe_cfg(**overrides):
    base = dict(
        vocab_size=257, context_length=32, n_layers=2, d_model=64, n_heads=4, d_ff=128,
        dropout=0.0, seed=7, init="random", gradient_checkpointing_every_n_layers=1,
        position_encoding="rope", max_context_length=64, rope_scaling_type="dynamic", rope_scaling_factor=2.0,
        norm_type="rmsnorm", mlp_type="swiglu", n_kv_heads=2, tie_embeddings=True,
        n_routed_experts=4, n_shared_experts=1, n_activated_experts=2,
        moe_router_aux_loss_coef=0.01, moe_router_z_loss_coef=0.0,
    )
    base.update(overrides)
    return AtomicModelConfig(**base)


def test_config_dense_breakdown_matches_formula():
    cfg = tiny_dense_cfg()
    b = config_parameter_breakdown(cfg)
    assert b["status"] == STATUS_CONFIGURED
    assert b["total_parameters"] == cfg.parameter_count()
    assert b["active_parameters_per_token"] == cfg.active_parameter_count()
    assert b["components"]["embeddings"] == 257 * 64 + 32 * 64
    assert b["components"]["lm_head"] == 257 * 64
    assert b["components"]["moe_router"] == 0
    assert b["components"]["routed_experts"] == 0
    assert sum(b["components"].values()) == b["total_parameters"]


def test_config_moe_top2_shared_experts_active_excludes_unselected_routed():
    cfg = tiny_moe_cfg()
    b = config_parameter_breakdown(cfg)
    assert b["total_parameters"] == cfg.parameter_count()
    assert b["active_parameters_per_token"] == cfg.active_parameter_count()
    assert b["active_parameters_per_token"] < b["total_parameters"]
    # routed experts total = n_layers * n_routed_experts * ffn
    ffn = 3 * 64 * 128  # swiglu
    assert b["components"]["routed_experts"] == 2 * 4 * ffn
    assert b["components"]["shared_experts"] == 2 * 1 * ffn
    assert b["components"]["moe_router"] == 2 * 4 * 64
    assert b["components"]["lm_head"] == 0  # tied


def test_instantiated_matches_config_dense_and_moe_tied():
    dense = tiny_dense_cfg()
    dr = instantiate_parameter_report(dense, device="cpu")
    assert dr["status"] == STATUS_INSTANTIATED
    assert dr["total_parameters"] == dense.parameter_count()
    assert dr["active_parameters_per_token"] == dense.active_parameter_count()
    assert dr["tied_embeddings"] is False

    moe = tiny_moe_cfg()
    mr = instantiate_parameter_report(moe, device="cpu")
    assert mr["status"] == STATUS_INSTANTIATED
    assert mr["total_parameters"] == moe.parameter_count()
    assert mr["active_parameters_per_token"] == moe.active_parameter_count()
    assert mr["components"]["embeddings"] == 257 * 64
    assert mr["components"]["lm_head"] == 0


def test_cross_verify_config_vs_instantiated_reports_mismatch():
    cfg = tiny_dense_cfg()
    inst = instantiate_parameter_report(cfg, device="cpu")
    inst["total_parameters"] += 1
    v = cross_verify_parameter_sources(cfg, instantiated=inst)
    assert v["overall_status"] == STATUS_UNVERIFIED
    assert "config_vs_instantiated_total_mismatch" in v["errors"]


def test_checkpoint_verified_and_detects_missing_unexpected_shape(tmp_path):
    cfg = tiny_moe_cfg()
    model = AtomicTorchDecoder(cfg)
    ck = tmp_path / "ck.pt"
    torch.save({"format": "test-ckpt", "config": cfg.to_dict(), "config_hash": cfg.config_hash(), "model_state": model.state_dict()}, ck)
    r = inspect_checkpoint_parameters(str(ck), expected_config=cfg)
    assert r["status"] == STATUS_CHECKPOINT_VERIFIED
    assert r["total_parameters"] == cfg.parameter_count()
    assert not r["errors"]

    # missing key
    sd = model.state_dict()
    k = next(iter(sd.keys()))
    del sd[k]
    ck2 = tmp_path / "missing.pt"
    torch.save({"format": "test-ckpt", "config": cfg.to_dict(), "config_hash": cfg.config_hash(), "model_state": sd}, ck2)
    r2 = inspect_checkpoint_parameters(str(ck2), expected_config=cfg)
    assert r2["status"] == STATUS_UNVERIFIED
    assert "checkpoint_missing_keys" in r2["errors"]

    # unexpected key
    sd3 = model.state_dict()
    sd3["unexpected.tensor"] = torch.zeros(1)
    ck3 = tmp_path / "unexpected.pt"
    torch.save({"format": "test-ckpt", "config": cfg.to_dict(), "config_hash": cfg.config_hash(), "model_state": sd3}, ck3)
    r3 = inspect_checkpoint_parameters(str(ck3), expected_config=cfg)
    assert r3["status"] == STATUS_UNVERIFIED
    assert "checkpoint_unexpected_keys" in r3["errors"]

    # shape mismatch
    sd4 = model.state_dict()
    anyk = next(iter(sd4.keys()))
    sd4[anyk] = torch.zeros(1, 1)
    ck4 = tmp_path / "shape.pt"
    torch.save({"format": "test-ckpt", "config": cfg.to_dict(), "config_hash": cfg.config_hash(), "model_state": sd4}, ck4)
    r4 = inspect_checkpoint_parameters(str(ck4), expected_config=cfg)
    assert r4["status"] == STATUS_UNVERIFIED
    assert "checkpoint_shape_mismatches" in r4["errors"]


def test_report_is_deterministic_and_marks_unverified_on_mismatch(tmp_path):
    cfg = tiny_dense_cfg()
    r1 = build_parameter_report(profile="tiny", config=cfg, instantiate=True, device="cpu")
    r2 = build_parameter_report(profile="tiny", config=cfg, instantiate=True, device="cpu")
    r1c = dict(r1); r2c = dict(r2)
    r1c.pop("generated_at", None); r1c.pop("report_sha256", None)
    r2c.pop("generated_at", None); r2c.pop("report_sha256", None)
    assert r1c == r2c
    assert r1["status"] == STATUS_INSTANTIATED

    # checkpoint mismatch causes UNVERIFIED
    model = AtomicTorchDecoder(cfg)
    sd = model.state_dict()
    k = next(iter(sd.keys()))
    sd[k] = torch.zeros_like(sd[k])
    sd.pop(next(iter(sd.keys())))  # make it obviously broken by shape/count? easier add unexpected
    sd["bad"] = torch.zeros(1)
    ck = tmp_path / "bad.pt"
    torch.save({"format": "test", "config": cfg.to_dict(), "config_hash": cfg.config_hash(), "model_state": sd}, ck)
    r3 = build_parameter_report(profile="tiny", config=cfg, instantiate=True, device="cpu", checkpoint_path=str(ck))
    assert r3["status"] == STATUS_UNVERIFIED
    assert r3["errors"]


def test_scaling_profiles_config_counts_match_presets():
    for name in ["small_model", "first_training_moe", "1B", "1.5B", "3B"]:
        preset = get_preset(name)
        b = config_parameter_breakdown(preset.config)
        assert b["total_parameters"] == preset.realized_parameters
        assert b["active_parameters_per_token"] == preset.config.active_parameter_count()
        assert sum(b["components"].values()) == b["total_parameters"]
