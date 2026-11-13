# Acquire selected CodeQL files for human review

The 13,382 metadata-only review records are ready. This step deliberately does **not** acquire all 13,382 source files. It retrieves only a small allowlist that a human reviewer explicitly selects from the CSV packets.

## Selection CSV

Create a separate CSV file with exactly these required columns:

    path,git_blob_sha

Copy the exact \`path\` and \`git_blob_sha\` values from the generated review packet. The tool accepts only paths categorized as \`CORE_QUERY_OR_LIBRARY_CANDIDATE\` in the pinned inventory. Test/example and non-core candidates remain excluded from this acquisition path.

Default safeguards:
- Maximum 25 files per run (hard maximum 100).
- Maximum 2 MiB per file (hard maximum 2 MiB).
- Exact pinned repository and commit.
- Exact match against the inventory's Git blob SHA.
- Git blob identity rechecked after retrieval.
- Path traversal and duplicate selections rejected.
- Existing non-empty output directories rejected.
- No source is added to the training corpus.

## Run on the VPS

    cd /home/korzadi/axyronatomic-platform
    git switch master
    git pull --ff-only origin master

    python -m py_compile \
      training/native/acquisition/acquire_selected_codeql_review_files.py

Prepare your own selection CSV, for example:

    data/domain/staging/codeql_selected_review_paths_2026-11-12.csv

Then run:

    python training/native/acquisition/acquire_selected_codeql_review_files.py \
      --inventory-dir data/domain/staging/codeql_file_inventory_2026-11-12_v2 \
      --selection-csv data/domain/staging/codeql_selected_review_paths_2026-11-12.csv \
      --output-dir data/domain/staging/codeql_selected_source_review_2026-11-12

The output contains only selected source files under \`files/\` and a manifest with each Git blob SHA, content SHA-256, byte count, and pending-review flags.

## Human review and legal gate

Acquisition is not approval. Review each actual file, its header/notices, applicable repository license scope, vendored or third-party content, provenance, and intended use. Also assess defensive relevance, correctness, safety, duplication, and quality.

The tool intentionally cannot create approvals. No approval ledger is created, no corpus files are changed, and training remains unauthorized. Do not fill review or evidence fields unless a real human reviewer has examined the source and supporting rights evidence.
