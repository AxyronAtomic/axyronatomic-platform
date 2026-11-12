# NIST SSDF page inventory — review-only runbook

## Purpose

Extract page-level text from the already pinned NIST SP 800-218 SSDF v1.1 PDF. The output is a review queue only. It is not a training corpus and does not create approvals.

## Prerequisite

The source snapshot must already exist at:

`data/domain/staging/pinned_sources_2026-11-12`

The script verifies the PDF byte count and SHA-256 against `source_snapshot_manifest.json` before parsing. It refuses a nonempty output directory and refuses to write inside the source snapshot.

Install the parser in the existing VPS environment if needed:

```bash
python -m pip install pypdf
```

## Run on VPS

From the repository root:

```bash
python training/native/acquisition/inventory_nist_ssdf_pages.py \
  --snapshot-dir data/domain/staging/pinned_sources_2026-11-12 \
  --output-dir data/domain/staging/nist_ssdf_page_review_2026-11-12
```

## Outputs

- `nist_ssdf_page_review.jsonl`: one review-only record per page with extractable text, PDF page number, source PDF SHA-256, normalized text SHA-256, and review flags.
- `nist_ssdf_page_review_manifest.json`: page counts, output hash, empty/image-only page numbers, and explicit non-approval status.

## Boundaries

- No links or cited external sources are followed.
- No third-party figure, table, quotation, or embedded material is presumed cleared.
- No training/evaluation JSONL is modified.
- No approval ledger is created or changed.
- Every page remains `HUMAN_REVIEW_REQUIRED_NOT_APPROVED`.
- Text extraction can omit tables, figures, layout, or scanned content. Inspect the original PDF during human review.
- Page-level chunks are review units only. They must be assessed for quality, relevance, duplication, and third-party rights before any later transformation into examples.

## Evidence to retain

Keep the complete terminal output and both generated files. Do not add generated staging output to Git until it has been inspected for size and sensitive or irrelevant content. Do not create ledger entries unless a real accountable human has reviewed the exact content and retained the actual evidence artifact.
