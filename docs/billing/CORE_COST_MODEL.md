# CORE cost allocation for subscription economics

## Architecture facts

- Axyron-Core is installed and executed on the customer's own computer.
- The local runtime is not deployed as a hosted workload on Railway.
- The documented baseline minimum is 2 CPU cores, 4 GB RAM, and 2 GB free disk; 8 GB RAM is recommended for local scanning workloads.
- CORE connects outbound to Axyron Platform over HTTPS for model inference and separately approved dataset exchange.
- NanoGPT/provider inference spend is metered by the Platform integration and must be allocated to inference consumption, not counted again as a CORE runtime-hosting charge.
- The current CORE repository describes its installer, OS-native credential storage, signing, production acceptance and several security integrations as incomplete. CORE must not be represented as a production-complete licensed product until those gates are closed.

## Cost categories

Because CORE runs locally, there is no evidence in the repository for a per-customer hosted CPU/GPU runtime bill. The customer's local hardware and electricity are not AXYRON's operating expenses.

AXYRON's CORE-related cost must instead be measured from actual company expenses:

1. Engineering and maintenance allocated to CORE.
2. Security review, vulnerability remediation and release validation.
3. Build, code-signing, installer, artifact storage and distribution services.
4. License issuance, verification and support infrastructure, once implemented.
5. Customer support and incident handling attributable to CORE.
6. Any explicitly measured third-party services used by CORE itself.

Do not add NanoGPT inference spend to these categories; meter it separately from provider receipts to avoid double counting.

## Allocation formula

For a reporting month:

`CORE_cost_per_active_account = (CORE_engineering_allocation + CORE_security_and_release_cost + CORE_distribution_cost + CORE_license_operations_cost + CORE_support_cost + CORE_third_party_cost) / active_paid_accounts`

Only include actual costs supported by invoices, payroll allocation, usage reports or other accounting evidence. If a category is not measured, mark it unknown rather than assigning a zero or invented estimate.

For plan `p`:

`available_inference_budget_p = plan_revenue_p - payment_fees_p - CORE_cost_per_active_account - other_measured_fixed_costs_p - target_profit_p`

The inference budget is then converted into a credit allowance using the measured provider cost and the approved margin policy. With dynamic model routing, use actual USD provider receipts or a conservative model-specific ceiling; do not assume one token price applies to every model.

## Release gate

Do not publish or sell a plan with a positive inference allowance until all of the following are approved and measured:

- CORE monthly cost allocation and evidence period.
- Payment processor fee assumptions.
- NanoGPT/provider cost conversion and maximum per-request reservation.
- Credit denomination and target gross margin.
- Monthly and annual credit-grant semantics (annual grants must be periodized before annual plans are activated).
- CORE licensing, secure local persistence, supported-OS acceptance and release-signing gates.

The approved commercial list prices are maintained separately. This document does not set plan credit quantities, internal CORE costs, per-credit price, or margin targets.
