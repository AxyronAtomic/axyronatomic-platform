#!/usr/bin/env python3
"""30B (29,998,454,784) memory/viability scenario calculator. Evidence-only, no GPU/provisioning."""
from __future__ import annotations
import argparse, json, datetime as dt
from pathlib import Path

PARAMS=29998454784
CONFIG_HASH="30663ddb9db093fad8f8413cb7ad63e84019e8dd0a509b7bc780d32c8cd56c86"
GiB=1024**3

def static_gib():
    w=PARAMS*2/GiB; g=PARAMS*2/GiB; opt=PARAMS*12/GiB
    return {"weights_bf16_gib":w,"grads_bf16_gib":g,"optimizer_fp32_master_m_v_gib":opt,"total_gib":w+g+opt}

def scenarios():
    st=static_gib()["total_gib"]
    L,D,S=64,6144,8192
    act_models={
        "efficient_ckpt_low_12GiB": 12.0,
        "efficient_ckpt_mid_24GiB": 24.0,
        "efficient_ckpt_high_60GiB": 60.0,
        "repo_conservative_materialized_est_8gpu_ref": 609.086, # from resource_estimate, not measured
    }
    vrams=[24,40,48,80,94,141,192]; Ns=[4,8,12,16,24,32,64]
    out={}
    for name,act in act_models.items():
        rows=[]
        for N in Ns:
            for v in vrams:
                static_pg=st/N
                overhead=0.10*(static_pg+act)+2.5
                total=static_pg+act+overhead
                req=total*1.10
                rows.append({"gpus":N,"vram_gib":v,"static_sharded_gib":round(static_pg,3),"activation_gib":act,"overhead_gib":round(overhead,3),"total_gib":round(total,3),"required_with_margin_gib":round(req,3),"fits":req<=v})
        fits=sorted([r for r in rows if r["fits"]], key=lambda x:(x["gpus"]*x["vram_gib"],x["gpus"]))
        out[name]={"scenarios":rows,"min_feasible":fits[:8]}
    return out

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--out', default='artifacts/gpuai-prep/30b_viability_scenarios.json')
    args=ap.parse_args()
    st=static_gib()
    report={
      "generated_utc": dt.datetime.utcnow().isoformat()+"Z",
      "params": PARAMS,
      "config_hash": CONFIG_HASH,
      "architecture": {"layers":64,"d_model":6144,"n_heads":48,"n_kv_heads":8,"d_ff":20480,"vocab_size":32768,"train_context":8192,"type":"dense decoder-only RoPE/RMSNorm/SwiGLU/GQA tied"},
      "static_components_gib": st,
      "assumptions": ["bf16 weights+grads, fp32 AdamW master+m+v (12B/param)", "FSDP/ZeRO-3-style sharding of W,G,O across DP ranks", "grad checkpointing enabled", "overhead=10%*(static_per_gpu+act)+2.5GiB, margin=10%", "activations model-dependent; repo estimator is conservative/materialized (not measured)"],
      "models": scenarios(),
    }
    out=Path(args.out); out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, indent=2, sort_keys=True))
    mins={k:(v["min_feasible"][0] if v["min_feasible"] else None) for k,v in report["models"].items()}
    print(json.dumps({"out":str(out),"static_total_gib":st["total_gib"],"min_feasible":mins}, indent=2))

if __name__=='__main__':
    main()
