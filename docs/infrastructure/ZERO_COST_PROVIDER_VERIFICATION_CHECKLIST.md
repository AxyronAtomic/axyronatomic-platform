# Zero-Cost Provider Verification Checklist (No accounts/deploys created)

**Status:** `CHECKLIST — VERIFICACIÓN PENDIENTE`  
**Target:** USD 0/month recurring infra (operating). Domain renewal, transaction fees, and separately authorized GPU spend are excluded/delimited. GPU spending is authorized up to funds actually available; there is no fixed cumulative USD 25 cap. Training, evaluation and publication remain separate approvals.  
**Rule:** Do not assume free = unlimited or always-on. If uncertain, treat as potential charge and fail closed.

## 1. Global hard-stop controls (apply to every provider)
- [ ] Confirm no credit card required, or explicit owner approval if required (and no auto-charge path).
- [ ] Disable auto-upgrade, auto-scaling to paid, overage billing, pay-as-you-go beyond free where possible.
- [ ] Set app-level quotas below provider limits (requests, CPU, storage, bandwidth, builds, connections).
- [ ] Implement queue/reject/pause behavior at quota exhaustion (no silent paid fallback).
- [ ] Verify data export path, retention, deletion, and account suspension behavior.
- [ ] Document ToS/acceptable use constraints relevant to AXYRON workloads.
- [ ] Record evidence date, URL/docs, observed limits, and reviewer.

## 2. Cloudflare Pages (frontend static) — candidate
- [ ] Free limits verified: builds/month, concurrency, build timeout, files/site, max file size, custom domains, previews.
- [ ] Confirm static requests/bandwidth terms and any abuse/fair-use enforcement.
- [ ] Confirm Pages Functions behavior and coupling to Workers Free daily quota (100k req/day, 10ms CPU, Error 1027 on exceed).
- [ ] Verify no required paid add-on for TLS, CDN, basic DDoS/edge features needed.
- [ ] Hard-stop: disable/avoid Functions or gate traffic; build locally if build quota tight.
- [ ] Fallback: local/static artifact hosting or alternate verified free static host.

## 3. Cloudflare Workers (edge/API gateway) — candidate (limited use)
- [ ] Verify 100k req/day/account reset (00:00 UTC), 10ms CPU/invocation, 128MB, subrequest limits, Worker count/size/startup.
- [ ] Validate fit: unsuitable for long-running/stateful Node API and 30-worker always-on execution.
- [ ] Confirm static assets billing/limits if using Workers assets.
- [ ] Hard-stop: return controlled 429/503 or queue before quota; fail-open/fail-closed route behavior decided explicitly.
- [ ] Fallback: minimal routing only, or local/on-demand gateway.

## 4. Stateful Node/Hono API + AEE runtime — UNSELECTED
- [ ] Identify candidate(s) with genuinely free, persistent-enough runtime (no sleep/idle kill incompatible with requirements) and verify terms.
- [ ] Verify CPU/RAM/disk, request timeout, concurrency, networking, egress, logs, supported Node version, filesystem persistence.
- [ ] Confirm ability to run bounded AEE scheduling (10 engines, 30 logical workers, shared capacity) without 30 permanent processes.
- [ ] Hard-stop: queue jobs, cap concurrency, disable non-essential workers at resource pressure.
- [ ] Fallback: local/on-demand execution on controlled machine; VPS only as temporary until approved cutover.

## 5. Managed PostgreSQL — UNSELECTED (Neon/Supabase candidates to verify)
- [ ] Verify storage limit, compute-hours/CU, autosuspend/sleep/pause policy, wake behavior, and impact on availability.
- [ ] Verify connection limits, pooling, extensions needed, PITR/backup availability, export/dump support.
- [ ] Verify egress limits, project/DB count, inactivity deletion/pause, and any card/upgrade triggers.
- [ ] Test schema migrations and restore from dump in isolated env before selection.
- [ ] Hard-stop: monitor usage, block writes/alert before limit, no auto-upgrade.
- [ ] Fallback: local PostgreSQL/SQLite (dev) + encrypted SQL exports.

## 6. Object storage / artifacts (corpus, backups, non-Git) — UNSELECTED
- [ ] Verify storage GB, Class A/B operations, egress, retention, encryption, lifecycle, and public access controls.
- [ ] Ensure large corpus/checkpoints can be stored/exported within quota or kept local encrypted.
- [ ] Hard-stop: cap uploads, no automatic replication to paid tiers.
- [ ] Fallback: local encrypted archive + verified secondary copy.

## 7. GitHub Actions (CI/CD) — candidate to verify
- [ ] Verify included minutes for account/repo type (public/private), runner types, storage (artifacts/cache), and reset cycle.
- [ ] Ensure workflows avoid macOS/large runners unless necessary; cap runtime; disable expensive model jobs by default.
- [ ] Hard-stop: budget alerts, workflow concurrency limits, avoid paid minutes/overages.
- [ ] Fallback: local `npm test/typecheck/build` and selective CI.

## 8. DNS / domain / perimeter
- [ ] Distinguish free DNS/edge features from paid add-ons; domain renewal is typically annual cost (track separately).
- [ ] Verify TLS cert issuance/renewal path at zero recurring cost.
- [ ] Hard-stop: no paid security products enabled implicitly.

## 9. GPU/model artifacts (separately governed)
- [ ] GPU.ai only; no fixed cumulative GPU spending cap (spend only funds actually available); **no training/evaluation/publication without separate explicit authorization**.
- [ ] HF private repo `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`: verify storage/bandwidth/quota and privacy before any upload (separate approval).
- [ ] Keep large checkpoints local/encrypted until authorized destination verified.

## 10. Selection record (per chosen service)
- Service/layer:
- Decision: selected / rejected / deferred
- Evidence (date, doc/link, screenshot ref if stored locally):
- Limits & reset:
- Billing/overage risks:
- Hard-stop implemented:
- Fallback:
- Owner approval (if required):
