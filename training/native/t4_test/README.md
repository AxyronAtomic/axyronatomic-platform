# T4 GPU manual test preparation (audited)

- Audited commit: `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20` (branch `feat/phase11-native-completion`, PR #16 open, not merged)
- Purpose: prepare a **manual** Colab NVIDIA T4 (16 GB) validation of the native engine. **Not executed here.**
- Entry point: `AXYRON_ATOMIC2_T4_manual_test.ipynb` (does not auto-run training).
- Scripts: `check_t4_gpu.py`, `generate_tiny_corpus.py`, `make_t4_experiment.py`, `run_t4_experiment.py`.
- Config: `t4_safe_config.json` (small experimental, not 10B).
- See `docs/model-native/T4_GPU_TEST_PLAN.md`.
