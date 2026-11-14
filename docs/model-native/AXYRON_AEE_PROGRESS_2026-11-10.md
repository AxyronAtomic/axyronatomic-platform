# AXYRON ATOMIC — AEE progress (historical evidence register)

**Document role:** historical technical snapshot, not the current global project dashboard.  
**Canonical current plan:** docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md  
**Current project-wide progress:** docs/PROJECT_PROGRESS.md  
**Alignment correction:** 2026-11-14

## Important status correction

This file originally recorded a technical snapshot dated 2026-11-10 and contained percentages and provider assumptions that are no longer valid as current status. Those figures must not be reused as present-day progress. In particular, all references to Colab/T4, OnlineGPU, or RTX A4000 as a training route are superseded. GPU.ai is the sole provider for the first training, with a total GPU budget ceiling of 25 USD.

The AEE must be evaluated as part of the entire AXYRON ATOMIC project. Its progress percentage is only a subsystem breakdown and must never be presented as the overall project percentage.

## AEE architecture

The AEE baseline consists of ten existing specialized engines:

1. atomic_core
2. memory
3. learning
4. research
5. optimization
6. training
7. experiment
8. evaluation
9. evolution
10. recovery

The approved direction adds a distinct worker-execution layer with thirty initial autonomous workers across ten teams. Workers use engine capabilities; they are not extra engines and must not duplicate or bypass engine contracts.

The thirty-worker design is an architectural target, not evidence that thirty workers or a complete autonomous scheduler are operational.

## Historical implementation evidence (2026-11-10 snapshot)

The earlier review recorded:
- Ten engine descriptors in the registry, each marked base_local.
- Local implementations and tests across several engines.
- A persistent cycle/state-machine foundation with authorization and evidence preflight.
- Limitations in end-to-end orchestration, durable task scheduling, independent evidence trust, production authorization and recovery execution.
- No verified integrated Worker Runtime, Worker Manager, Worker Registry, durable task DAG scheduler, team message bus or dynamic resource scaler at that snapshot.

These are dated observations, not a claim about the current HEAD. Re-check the actual code and current tests before changing any status.

## Worker implementation acceptance

The thirty-worker layer is not complete until the repository contains and validates:
- isolated Worker Runtime and lifecycle;
- Worker Manager and versioned Worker Registry;
- typed, versioned task/message/result contracts;
- durable scheduler with dependencies, leases, fencing, retries and cancellation;
- policy adapter and scoped authorization;
- tiered, versioned memory with provenance;
- independent evaluation and append-only audit evidence;
- resource governor for CPU, RAM, GPU, tokens, concurrency, storage, wall time and spend;
- recovery and replacement of interrupted workers;
- security tests for prompt injection, tool misuse, data exfiltration, poisoned memory and cross-team access.

## Governance invariants

- Deny by default and least privilege.
- Workers cannot grant themselves authority, self-approve, self-promote or publish.
- No ordinary worker directly mutates model weights.
- Training, evaluation, publication, deployment and destructive operations require the appropriate separate human authorization.
- Worker claims remain untrusted until independently verified.
- Memory sharing must be scoped, versioned, attributable and auditable.

## Reporting

Report AEE progress only from current code, tests and recorded evidence. Keep separate columns for implementation, local tests and external/production validation. Do not carry forward the percentages from the 2026-11-10 snapshot without re-auditing and re-measuring.

For the overall project indicator, use docs/PROJECT_PROGRESS.md and include every AXYRON ATOMIC domain: model, AEE, SaaS, backend/API, data, GPU infrastructure, security, commercial system, IP, operations and integration.
