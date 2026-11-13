# CodeQL metadata-only human review packets

The pinned CodeQL inventory passed its structural integrity audit on the VPS. This next step creates bounded CSV work packets for human review. It does not download source blobs, decide license eligibility, approve records, modify the corpus, or authorize training.

## Generate packets on the VPS

    cd /home/korzadi/axyronatomic-platform
    git switch master
    git pull --ff-only origin master

    python -m py_compile training/native/acquisition/build_codeql_human_review_batches.py

    python training/native/acquisition/build_codeql_human_review_batches.py \
      --inventory-dir data/domain/staging/codeql_file_inventory_2026-11-12_v2 \
      --output-dir data/domain/staging/codeql_human_review_batches_2026-11-12 \
      --batch-size 100

Expected shape for 13,382 candidate paths: 134 CSV files (133 batches of 100 and one batch of 82), plus a JSON manifest. The command prints the actual count and hashes.

## Review constraints

The CSVs intentionally contain metadata only: repository, pinned commit/tree, file path, Git blob SHA, category, and license hash. They do not contain .ql or .qll source text. The reviewer fields are blank by design.

A later, separately controlled acquisition step must retrieve each selected file at the pinned commit, verify its Git blob SHA, inspect file-level notices and third-party material, and retain provenance evidence before any rights decision. The repository-level MIT license alone does not prove that every file is covered.

Do not populate approvals by automation. Only the actual reviewer may complete the review/evidence fields after examining the file and its applicable license evidence. Existing approval-ledger and corpus gates remain unchanged.

## Expected gate state

- Inventory integrity: previously passed on the VPS with zero errors.
- Review packets: created, pending human review.
- Human approvals: none.
- Training authorization: false.
- Corpus modification: false.
