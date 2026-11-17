# DCP S6 torchrun validation (experimental)

## Environment
```json
{
  "backend": "gloo",
  "cuda_available": false,
  "log_dir": "/home/korzadi/axyronatomic-platform/docs/model-native/reports/dcp_s6_logs",
  "platform": "Linux-6.8.0-147-generic-x86_64-with-glibc2.39",
  "python": "3.12.3 (main, Aug 31 2026, 10:18:26) [GCC 13.3.0]",
  "rank": 0,
  "torch": "2.15.0+cpu",
  "world_size": 2
}
```

## Results by rank
```json
[
  {
    "env": {
      "backend": "gloo",
      "cuda_available": false,
      "log_dir": "/home/korzadi/axyronatomic-platform/docs/model-native/reports/dcp_s6_logs",
      "platform": "Linux-6.8.0-147-generic-x86_64-with-glibc2.39",
      "python": "3.12.3 (main, Aug 31 2026, 10:18:26) [GCC 13.3.0]",
      "rank": 0,
      "torch": "2.15.0+cpu",
      "world_size": 2
    },
    "log_file": "/home/korzadi/axyronatomic-platform/docs/model-native/reports/dcp_s6_logs/rank_0.jsonl",
    "published_path": "/tmp/dcp_s6_shared_koscop1r/pub/2e482c94032244388c90949d8c1a4757",
    "rank": 0,
    "seconds_load": 0.0251,
    "seconds_save": 0.9472,
    "seconds_verify": 0.0013,
    "status": "PASS",
    "tmpdir": "/tmp/dcp_s6_shared_koscop1r"
  },
  {
    "env": {
      "backend": "gloo",
      "cuda_available": false,
      "log_dir": "/home/korzadi/axyronatomic-platform/docs/model-native/reports/dcp_s6_logs",
      "platform": "Linux-6.8.0-147-generic-x86_64-with-glibc2.39",
      "python": "3.12.3 (main, Aug 31 2026, 10:18:26) [GCC 13.3.0]",
      "rank": 1,
      "torch": "2.15.0+cpu",
      "world_size": 2
    },
    "log_file": "/home/korzadi/axyronatomic-platform/docs/model-native/reports/dcp_s6_logs/rank_1.jsonl",
    "published_path": "/tmp/dcp_s6_shared_koscop1r/pub/2e482c94032244388c90949d8c1a4757",
    "rank": 1,
    "seconds_load": 0.0251,
    "seconds_save": 0.9479,
    "seconds_verify": 0.0016,
    "status": "PASS",
    "tmpdir": "/tmp/dcp_s6_shared_koscop1r"
  }
]
```

## Notes
- Experimental DCP API only (atomic_native.dcp_experimental).
- No training/eval/model publish actions performed.
- Torchrun env://, gloo, 2 ranks. Logs under docs/model-native/reports/dcp_s6_logs/rank_*.jsonl.
- TORCH_DISTRIBUTED_DEBUG may be set by caller for extra diagnostics (not enforced here).
- All gathered ranks reported PASS for C1.

## Status summary
- S6 C1 (2 ranks, gloo, env://, torchrun): see results above.
- `distributed_resume_not_verified`: remains unchanged (no production integration).