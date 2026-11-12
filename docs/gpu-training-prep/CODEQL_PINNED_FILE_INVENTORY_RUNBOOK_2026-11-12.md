# CodeQL pinned file inventory — VPS runbook

This workflow creates a review-only inventory for the GitHub CodeQL repository. It downloads the exact LICENSE file and queries GitHub's Git tree for paths, blob IDs, and sizes. It does not download query source files, run CodeQL, create corpus records, approve rights, or start training.

Pinned repository commit:
`d1caf2a1b4e8f0209fa7af81be129278e6dd8f56`

## Run on VPS

```bash
cd /home/korzadi/axyronatomic-platform
git switch master
git pull --ff-only origin master

python training/native/acquisition/inventory_codeql_pinned_files.py \
  --output-dir data/domain/staging/codeql_file_inventory_2026-11-12
```

The output directory must be absent or empty. The tool refuses a truncated Git tree so the inventory cannot silently claim completeness when GitHub omits entries.

## Review outputs

- `LICENSE`: exact license bytes at the pinned commit.
- `codeql_file_inventory.json`: candidate paths, Git blob IDs, sizes, and review-only classifications.
- `manifest.json`: inventory and license SHA-256 values.

The commit is immutable: `d1caf2a1b4e8f0209fa7af81be129278e6dd8f56`. GitHub's repository page states that code in github/codeql is MIT-licensed, while the CodeQL CLI and engine are hosted separately and licensed separately. The repository-level statement is only a starting point; file headers, vendored content, dependencies, and third-party notices still require review.

No candidate is training-eligible. Human approval and the independent approval ledger remain mandatory. Do not run a bulk source download or ingest the inventory into train/evaluation data.
