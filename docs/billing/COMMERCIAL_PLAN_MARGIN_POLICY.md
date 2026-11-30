# Commercial plan and margin policy

Status: proposal / not approved for public activation. This document does not publish plans, set credit quantities, or enable paid inference.

## User-approved price points

All prices are USD. Annual pricing is the equivalent of ten monthly payments (two months discounted).

| Segment | Plan | Monthly | Annual |
|---|---|---:|---:|
| Individual | Starter | $19 | $190 |
| Individual | Professional | $49 | $490 |
| Individual | Advanced | $99 | $990 |
| Business | Business | $299 | $2,990 |
| Business | Business Plus | $699 | $6,990 |
| Enterprise | Enterprise | Custom | Custom |


## Competitive price anchor: Claude Pro

Benchmark checked against Anthropic's official pricing page on 2026-11-28: Claude Pro is USD $20 when billed monthly, or USD $200 billed annually up front (displayed as $17/month). Pro includes access to more Claude models, including Opus, plus Claude Code, Projects and other product features; usage limits still apply. Recheck the official page before any public launch because competitor pricing and packaging can change: https://claude.com/pricing.

Use Claude Pro as a customer-facing price anchor, not as evidence that AXYRON has equivalent model quality, usage capacity, tooling, or reliability. The AXYRON model's current runtime metadata alone does not establish parity with Claude. Do not use phrases such as “better than Claude”, “Claude-level”, “frontier model”, or “unlimited” without independent, reproducible benchmark results and verified product limits.

### Approved price positioning

| AXYRON plan | Monthly | Annual | Position against Claude Pro monthly |
|---|---:|---:|---|
| Starter | $19 | $190 | Entry price: $1 / 5% below Claude Pro |
| Professional | $49 | $490 | Higher-value professional tier; must show concrete additional capabilities/allowance |
| Advanced | $99 | $990 | Intensive-use tier; must show concrete additional capabilities/allowance |
| Business | $299 | $2,990 | Business subscription; not a per-seat comparison |
| Business Plus | $699 | $6,990 | Higher-volume business subscription; not a per-seat comparison |
| Enterprise | Custom | Custom | Individually scoped contract |

The $19 Starter price is intentionally positioned just below Claude Pro's $20 monthly price. Its annual price of $190 is also $10 below Claude Pro's $200 annual payment. Do not lower the other approved prices merely to imitate a competitor: the higher tiers must earn their price through verifiable product value, not marketing adjectives.

### Packaging rules

- Starter ($19): entry access for an individual. State only the platform/model access and functions that are live and available to every paying Starter subscriber.
- Professional ($49): position for recurring professional workflows only after the plan has a clearly enforced higher allowance or additional working capabilities than Starter.
- Advanced ($99): position for heavier workflows only after measured limits, model routing and workload controls support that promise.
- Business ($299) and Business Plus ($699): sell as business-level subscriptions, not seats, until multi-user membership, roles, centralized billing and administration are implemented and tested.
- Enterprise: quote only against a written scope covering users, security, support, service levels, data handling and infrastructure commitments.

Before publishing the tier comparison, implement and test the entitlements that distinguish each tier. If those differences are not yet enforced, show the approved prices only as draft/internal pricing and do not imply that a higher price currently unlocks a specific feature, higher usage, faster execution, or priority.

## Benefit design that does not overpromise

Use one shared product capability set until feature entitlements are implemented and tested. Differentiate tiers by a measured monthly credit allowance and, only when technically enforced, higher concurrency/priority/support commitments.

Customer-facing value proposition:
- Starter: entry tier for occasional individual use; authenticated access to the platform and a recurring credit allowance.
- Professional: regular professional use; a larger recurring credit allowance.
- Advanced: intensive individual workflows; a larger recurring credit allowance than Professional.
- Business: team/business purchasing tier only after team administration and seat controls exist; until then, describe it as a higher-volume business subscription, not team management.
- Business Plus: higher-volume business tier; do not promise dedicated capacity, SLA, or priority execution until those are provisioned and monitored.
- Enterprise: custom scope and quote; do not promise custom SLA, dedicated infrastructure, compliance certifications, or support response times without a signed service definition.

Do not advertise unlimited inference, guaranteed GPU availability, priority execution, team seats, device limits, offline CORE licensing, or support SLAs unless the corresponding entitlement and enforcement are implemented.

## Axyron-Core cost allocation

Axyron-Core is designed to run on the customer's own computer; the platform does not host the Core runtime as a per-request cloud workload. Therefore, do not assign a fictional per-inference server/GPU charge to Core itself. For the platform's direct inference margin calculation, the Core runtime's hosted compute allocation is currently **$0 per request by architecture**, provided Core remains local and does not invoke a separately billable hosted Core service.

This does **not** mean Core has zero business cost. Engineering, release signing, distribution, license verification, support, security maintenance and any hosted control-plane services are separate fixed/operating costs. Their allocation cannot be quantified until actual labor, infrastructure and support data are recorded. Keep those costs as an explicit fixed-cost/risk reserve rather than silently adding an invented amount to NanoGPT inference cost. Model-provider inference and platform API/payment costs remain chargeable cost components even when Core executes locally.

Do not include a Core entitlement in a paid plan until the local verifier, secure lease persistence, revocation, installer activation and end-to-end tests meet the release gates below. Core runs locally; it must not be deployed as a Railway service.

## Credit allowance and margin formula

Do not copy the admin form's default of 100 credits. A credit is not a cost unit until it is calibrated against actual provider usage.

For each verified workload class, record:
- provider invoice and currency;
- billable runtime/units;
- compute, storage, network, taxes and provider fees;
- successful output and actual credits consumed/refunded.

Calculate the fully loaded cost per billable credit from measured production/test workloads:
`C = (compute + storage + network + taxes + provider fees) / net billable credits`

For a target gross margin `M` and payment fee rate `F`, the maximum safe credit allowance for a plan price `P` is bounded by:
`allowance <= P * (1 - F) * (1 - M) / C`

This is an upper bound before fixed operating costs, refunds, chargebacks, support, taxes not included in C, and risk reserve. Subtract those costs before approving an allowance. Calculate separate caps for each workload class if their cost differs. Use a conservative percentile or worst-case budget, not only the average.

No credit quantity is approved until C and F are evidenced with real invoices/settlement data. Do not expose a credit allowance for sale until this evidence exists. If internal paid execution is enabled before that point, treat it as an explicitly budgeted operational risk; do not mistake the provider's estimated credits for a measured cost.

## NanoGPT routing and request-cost ceiling

The API currently defaults to the NanoGPT model ID `auto-model`. NanoGPT's official support documentation describes Auto Model as selecting a suitable model within a Basic, Standard or Premium tier; model prices differ by model, token direction, context tier and optional routing/provider-selection choices. Therefore, a generic Auto Model setting is not a defensible fixed per-token cost assumption. Before enabling paid customer inference, explicitly decide the routing tier or pin a model, then calculate a conservative request ceiling from the allowed prompt/output bounds and the provider's current rates. Continue recording the exact USD receipt on every completed request.

NanoGPT's pricing page states that Chat Completions/Responses charges may be estimates or omitted while billing is pending, and that the request-billing lookup is available within 24 hours for the recorded primary charge. Preserve the response `X-Request-ID` and reconcile ambiguous or missing receipts; do not release a reservation merely because a response body or pricing receipt was missing. **Production configuration inventory checked 2026-11-30:** the API service now contains the `NANOGPT_MAX_COST_USD_PER_REQUEST` variable name, but the connected Railway view redacts its value. Its presence is not proof that the value is positive, valid, or calibrated to the selected model and token limits. Verify the actual value and provider rate assumptions through an authorized configuration review before treating NanoGPT as commercially enabled; the adapter itself remains fail-closed when the value is absent or invalid.

Official references: https://nano-gpt.com/support (Auto Model tiers); https://nano-gpt.com/pricing (token billing and request billing lookup); https://docs.nano-gpt.com (API reference).

## GPU.ai cost evidence and current runtime findings

GPU.ai publishes live per-GPU prices and bills GPU instances by the second. Its usage API exposes per-bucket `gpu_seconds` and `cost_cents`; use the actual account usage records and invoice/balance history, not a copied public price snapshot, as the cost source. Join each worker instance/session to the inference jobs it served, include startup/idle/termination time that is actually billed, and reconcile the sum against provider usage before calibrating credits. The GPU.ai serverless model-token catalog is a different billing product and must not be substituted for this native-model GPU-worker path.

At the 2026-11-28 production check, `/api/system/live` returned HTTP 200 and `/api/inference/status` reported `paidExecutionAuthorized=true`, a real GPU worker adapter wired, and no simulated responses; streaming remained `not_validated`. The GPU.ai gateway uses Functions (not the hosted token-priced Inference API): the A100 80GB function declares `max_price_per_hour=2.00`, a 1,800-second function-body timeout, `idle_timeout=60`, and one concurrent call. GPU.ai documents that Functions are billed for machine time from start to release, including cold-start/setup and the warm idle period; per-run `cost_usd` is available from the function handle's `info()`, while aggregate machine usage is exposed through `GET /v1/usage`. The body timeout alone therefore does **not** establish a hard maximum total cost per request because startup/setup time is billed separately. Never treat the $2/hour rate or 1,800-second body timeout as a complete per-request cost ceiling.

A protected admin endpoint is now available at `GET /api/admin/provider-usage/gpuai?days=30` (1–90 days; requires admin and `billing:manage`). It reads provider-metered GPU seconds and cents from GPU.ai's `GET /v1/usage` API, follows pagination, and marks truncated results incomplete. It requires the API service's `GPUAI_API_KEY` to have the provider's `billing:read` scope. The endpoint is deployed, but its authenticated live response has not yet been verified; do not treat an empty/unavailable response as zero spend. The API adapter currently falls back to `GPU_AI_ESTIMATED_CREDITS=1` and `GPU_AI_ESTIMATED_SECONDS=120` when those variables are absent. Those are defaults, not measured provider costs, and must not be treated as a commercial cost model. The API service variable-name inventory did not contain explicit overrides for either estimate. Before publishing plans, replace that placeholder with reconciled provider usage/metering or keep new commercial credit allowances unpublished. The production runtime's paid-execution flag is already true; do not describe it as disabled.

### GPU.ai Functions attribution and per-request cost

The current runtime preflight registers/deploys a GPU.ai Function (/health/function-deploy). This is distinct from GPU.ai's serverless Inference API: Functions execute our own runtime code on metered GPU machines. GPU.ai documents a per-run cost_usd available from the function handle's info() after completion. The machine's billable lifetime also includes startup and warm-idle time; those idle costs are not fully represented by summing per-run costs. Use the account usage endpoint (GET /v1/usage, grouped by instance_id) to reconcile total instance charges, and capture per-run cost_usd plus the function run/instance identity from the inference runtime to allocate request-level costs. Official docs: https://gpu.ai/docs/functions and https://install.gpu.ai/docs/api/reference.

The admin API exposes read-only account usage at /api/admin/provider-usage/gpuai, grouped by instance_id; the admin panel displays account-metered totals, instance buckets and the sum of fully measured receipts in the latest 100 jobs. This is account-wide usage and may include other workloads on the same GPU.ai account. It is not, by itself, a per-request cost ledger.

The inference gateway now uses the GPU.ai Function handle's spawn/result/info flow and captures both the generation run's cost_usd and the preceding warmup run's cost_usd, with run and instance IDs where the SDK exposes them. GPU.ai explicitly distinguishes per-run cost from machine cost: run receipts cover time spent executing the function, while the billable machine total also includes cold start/setup and the warm idle period after calls. The admin metric is therefore labelled as measured run cost, not fully loaded inference cost; use account-level instance usage to reconcile the additional machine overhead. The inference agent persists this as providerBilling metadata in each successfully completed job's result_json. The admin panel counts only receipts where both generation and warmup costs are present and validated. Failed or ambiguous runs are not yet fully reconciled at per-run granularity; account usage remains the authoritative cross-check for their charges and for startup/idle overhead.

Important: customer credit settlement still consumes the reserved credit amount; it does not yet convert the recorded GPU.ai cost_usd into customer credits. Therefore, per-run cost capture is now available for measurement and calibration, but no commercial credit allowance is approved until provider totals reconcile, payment fees and operating costs are included, and the credit conversion policy is approved. Do not claim the account average is the cost of an AXYRON request or use it alone to approve plan credit allowances.

## Billing and annual-plan safety gates

The current subscription invoice path grants `included_credits` when a subscription payment is settled. A fail-closed API guard now rejects creation of annual subscription invoices/intents when `included_credits > 0` (`annual_credit_allocation_not_implemented`); plans with zero included credits are now blocked from public listing and subscription checkout; annual plans with positive allowances remain blocked until monthly grant scheduling exists. This prevents a future admin credit value from being accidentally granted as a full-year lump sum. Monthly grant scheduling is still not implemented. Confirm the intended semantics before setting annual plan credits: if the value is granted once at annual purchase, it must represent the entire annual allowance, not a monthly allowance. Prefer monthly credit grants across an annual subscription term, with idempotent period keys, expiry/rollover policy, and cancellation/refund handling, before selling annual plans with recurring monthly allowances.

Trust Wallet payments are customer-initiated transfers, not automatic recurring debits. Do not describe them as automatic renewal. QvaPay recurring collection must also not be advertised until an actual recurring mandate/charge integration is verified.

## Release gates

1. Verify the provider's actual price schedule and obtain a real test/production invoice without starting unapproved paid work.
2. Verify inference usage metering, reservation, settlement, refunds, failed jobs, and maximum-loss caps end to end.
3. Set a credit unit price and per-plan allowance from measured cost and payment fees; document the evidence.
4. Implement and test monthly allowance grants for annual subscriptions, or clearly define one-time annual credit grants.
5. Implement and test any tier-specific feature/seat/concurrency/priority entitlements before advertising them.
6. Create plans inactive first, validate public display and checkout in a non-production/test path, then publish only after a separate release review.
7. Keep CORE entitlements disabled until CORE's local license verifier, secure lease persistence, revocation, installer activation, and E2E checks are production-ready.

## Annual discount

Annual prices are exactly ten times the monthly price. The public UI may state “2 months included” / “equivalent to 16.7% off” only if the annual credit allowance and service period are delivered consistently over the full year.
