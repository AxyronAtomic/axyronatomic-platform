#!/usr/bin/env bash
# Read-only Git sync safety/preflight for AXYRON ATOMIC.
# Purpose: detect local changes, untracked files, divergence with origin/master,
# potential secret-like staged patterns, and active-work risk signals.
# DOES NOT modify working tree, index, refs, or remote state (except optional
# read-only fetch check is NOT performed automatically here; see output hints).

set -u
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT" || exit 1

section() { printf '\n===== %s =====\n' "$1"; }

section "REPO"
printf 'root=%s\n' "$ROOT"
printf 'branch='; git branch --show-current 2>/dev/null || true
printf 'head='; git rev-parse --short HEAD 2>/dev/null || true
printf 'upstream='; git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || printf 'UNSET\n'

section "WORKING TREE (do not auto-stage/commit if other AI active)"
git status --porcelain=v1 -uall 2>/dev/null || true

section "DIFF STAT (tracked, unstaged)"
git diff --stat 2>/dev/null || true
section "DIFF STAT (staged)"
git diff --cached --stat 2>/dev/null || true

section "RECENT LOCAL COMMITS"
git log --oneline -10 2>/dev/null || true

section "DIVERGENCE HINTS"
printf 'local_vs_origin_master (if fetched):\n'
git rev-list --left-right --count HEAD...origin/master 2>/dev/null || printf 'origin/master not known locally; run: git fetch origin --prune (read refs) when safe\n'
printf 'remote_heads_cached:\n'
git branch -r 2>/dev/null | sed -n '1,20p' || true

section "LOCKS / RISK SIGNALS"
if [ -f .git/index.lock ]; then echo "WARNING: .git/index.lock exists"; else echo "index.lock: none"; fi
ls .git/*.lock 2>/dev/null || echo "other_git_locks: none"

section "POTENTIAL SENSITIVE NAMES IN WORKTREE CHANGES"
git status --porcelain=v1 -uall 2>/dev/null | awk '{print $2}' | grep -Ei '(^|/)(\.env($|\.|/)|.*secret.*|.*credential.*|.*token.*|.*\.pem$|.*\.key$|id_rsa|id_ed25519)' || echo "none_detected_by_name"

section "SAFE NEXT STEPS (manual)"
cat <<'EOF'
- If changes may belong to another active AI/process: STOP and do not modify/commit them.
- Before push: fetch when safe, verify no remote divergence/conflicts, validate tests for the specific batch, scan for secrets, commit only complete intended files.
- Never use: git reset --hard, git restore, git clean, git checkout ., git push --force.
- Record evidence: status, diffstat, commit hashes, validation results (no secrets).
EOF
