import test, { after } from "node:test";
import assert from "node:assert/strict";
import type { AuthorizationService } from "../authorization/service.ts";
import { EvidenceService, hmacAttestationVerifier } from "../evidence/service.ts";
import { canonicalJson, hashCanonical } from "../governance/canonical.ts";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { users } from "@axyron/db";
import { createGovernanceHarness, type GovernanceHarness } from "../governance/test-support.ts";
import { CycleError, CycleService, activeCycleStates, cycleStateMachine, type AdvanceCycleInput } from "./service.ts";

const harnesses: GovernanceHarness[] = [];
const commit = "1".repeat(40);
function fakeAuthorization(consumed = true): AuthorizationService {
  return {
    consumeForActionInTransaction: async (_tx: unknown, input: { requestId: string }) => ({
      consumed,
      requestId: input.requestId,
      reason: consumed ? "authorization_consumed" : "authorization_not_consumed",
    }),
  } as unknown as AuthorizationService;
}
const ATTESTATION_SECRET = "cycle-attestation-secret";
function advance(service: CycleService, input: AdvanceCycleInput) {
  return service.advance({
    ...input,
    authorizationRequestId: input.authorizationRequestId ?? `auth-${input.stepKey}`,
    authorizationNonce: input.authorizationNonce ?? `nonce-${input.stepKey}`,
  });
}
function setup(consumed = true) {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const evidenceService = new EvidenceService(harness.store, {
    now: harness.now,
    attestationVerifier: hmacAttestationVerifier(ATTESTATION_SECRET),
  });
  const service = new CycleService(harness.store, {
    now: harness.now,
    authorization: fakeAuthorization(consumed),
    evidence: evidenceService,
  });
  return { harness, service, evidenceService };
}
async function verifiedEvidence(evidenceService: EvidenceService, verifierSession = "session-verifier-cycle") {
  const command = "node --test cycle";
  const rawResult = { passed: true };
  const expectedHash = hashCanonical({
    artifactId: "artifact-cycle",
    artifactType: "model_checkpoint",
    commitSha: commit,
    artifactHash: "2".repeat(64),
    command,
    rawResult,
  });
  const payload = { executorIdentity: "trusted-runner-cycle", runId: "cycle-run-1" };
  const signature = createHmac("sha256", ATTESTATION_SECRET).update(canonicalJson({
    expectedHash, payload, origin: "ci-runner", version: "v1",
  })).digest("hex");
  const evidence = await evidenceService.create({
    artifactId: "artifact-cycle",
    artifactType: "model_checkpoint",
    commitSha: commit,
    artifactHash: "2".repeat(64),
    fileHashes: { "model.bin": "3".repeat(64) },
    declaredProvenance: { source: "cycle-test" },
    declaredExecutorIdentity: "runner-cycle",
    environment: { os: "linux", gpu: "not_used" },
    command,
    rawResult,
    evidenceClass: "integration",
    declaredGeneratedBy: "generator-cycle",
    attestation: { origin: "ci-runner", version: "v1", payload, signature },
    createdByActorId: "generator-cycle",
    createdBySessionId: "session-generator-cycle",
  });
  await evidenceService.verify({
    evidenceId: evidence.id,
    targetArtifactId: "artifact-cycle",
    targetCommitSha: commit,
    verifierActorId: "verifier-cycle",
    verifierSessionId: verifierSession,
    minimumClass: "integration",
  });
  return evidence;
}
const sequence = [
  ["start_research", "research"],
  ["complete_research", "memory"],
  ["request_authorization", "atomic_core"],
  ["authorize", "experiment"],
  ["complete_experiment", "experiment"],
  ["complete_execution", "training"],
  ["complete_evaluation", "evaluation"],
  ["complete_learning", "learning"],
  ["finalize", "evolution"],
] as const;

test("the complete controlled cycle runs through all required engines and completes with verified evidence", async () => {
  const { harness, service, evidenceService } = setup();
  const admin = harness.addUser(undefined, "admin");
  const evidence = await verifiedEvidence(evidenceService);
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin, idempotencyKey: "cycle-create-0001", maxSteps: 20, maxCost: 20, timeoutMs: 60_000,
  });
  let current = cycle;
  for (const [action] of sequence) {
    const stepKey = `step-${action}-0001`;
    const result = await advance(service, {
      cycleId: cycle.id,
      actorId: admin,
      action,
      stepKey,
      authorizationRequestId: action === "authorize" ? "auth-request-1" : undefined,
      authorizationNonce: action === "authorize" ? "auth-nonce-0001" : undefined,
      evidenceId: action === "finalize" ? evidence.id : undefined,
      artifactId: action === "finalize" ? "artifact-cycle" : undefined,
      commitSha: action === "finalize" ? commit : undefined,
      minimumEvidenceClass: action === "finalize" ? "integration" : undefined,
    });
    current = result.cycle;
    assert.equal(result.idempotent, false);
  }
  assert.equal(current.state, "completed");
  assert.equal(current.status, "completed");
  const record = await service.get(cycle.id);
  assert.equal(record.transitions.length, sequence.length);
  const engines = new Set(record.transitions.map((entry) => entry.engine));
  for (const engine of ["research", "memory", "atomic_core", "experiment", "training", "evaluation", "learning", "evolution"]) {
    assert.equal(engines.has(engine as never), true, `missing engine ${engine}`);
  }
});

test("cycle advance requires and consumes an exact scoped governance authorization", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  let captured: { engine: string; action: string; resource: { type: string; id: string }; payload?: Record<string, unknown>; allowConsumedReplay?: boolean } | undefined;
  const authorization = {
    consumeForActionInTransaction: async (_tx: unknown, input: any) => {
      captured = input;
      return { consumed: true, requestId: input.requestId, reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const service = new CycleService(harness.store, { now: harness.now, authorization });
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin, idempotencyKey: "cycle-auth-scope-0001", maxSteps: 10, maxCost: 10, timeoutMs: 60_000,
  });
  await assert.rejects(
    service.advance({ cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-auth-scope-0001" }),
    (error: unknown) => error instanceof CycleError && error.code === "authorization_required",
  );
  await service.advance({
    cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-auth-scope-0001",
    authorizationRequestId: "auth-cycle-scope-0001", authorizationNonce: "nonce-cycle-scope-0001",
  });
  assert.equal(captured?.engine, "atomic_core");
  assert.equal(captured?.action, "cycle_advance");
  assert.deepEqual(captured?.resource, { type: "aee_core", id: "core" });
  assert.deepEqual(captured?.payload, {
    cycleId: cycle.id, action: "start_research", stepKey: "step-auth-scope-0001", cost: 1,
  });
  assert.equal(captured?.allowConsumedReplay, true);
});

test("cycle transitions are idempotent by step key and reject invalid transitions", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0002", maxSteps: 10, maxCost: 10, timeoutMs: 60_000 });
  const first = await advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-idem-0001" });
  const retry = await advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-idem-0001" });
  assert.equal(first.idempotent, false);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.cycle.state, "researching");
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-idem-0001", cost: 2 }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
  const otherAdmin = harness.addUser(undefined, "admin");
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: otherAdmin, action: "start_research", stepKey: "step-idem-0001" }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: admin, action: "complete_research", stepKey: "step-idem-0001" }),
    (error: unknown) => error instanceof CycleError && error.code === "invalid_transition",
  );
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: admin, action: "finalize", stepKey: "step-invalid-0001" }),
    (error: unknown) => error instanceof CycleError && error.code === "invalid_transition",
  );
});

test("cycle creation idempotency rejects changed budgets and timeout before authorization", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const input = { actorId: admin, idempotencyKey: "cycle-create-payload-01", maxSteps: 10, maxCost: 20, timeoutMs: 60_000, authorizationRequestId: "auth-cycle-create-payload", authorizationNonce: "nonce-cycle-create-payload" };
  const first = await service.create(input);
  const retry = await service.create(input);
  assert.equal(retry.id, first.id);
  await assert.rejects(
    service.validateCreate({ ...input, maxCost: 21 }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
  await assert.rejects(
    service.create({ ...input, authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", maxSteps: 11 }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
  await assert.rejects(
    service.create({ ...input, authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", timeoutMs: 90_000 }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
});

test("pause blocks advancement and resume restores the same state", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0003", maxSteps: 10, maxCost: 10, timeoutMs: 60_000 });
  await advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-pause-0001" });
  const paused = await service.pause({ authorizationRequestId: "auth-cycle-pause", authorizationNonce: "nonce-cycle-pause", cycleId: cycle.id, actorId: admin, reason: "operator pause" });
  assert.equal(paused.status, "paused");
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: admin, action: "complete_research", stepKey: "step-pause-0002" }),
    (error: unknown) => error instanceof CycleError && error.code === "cycle_paused",
  );
  const resumed = await service.resume({ authorizationRequestId: "auth-cycle-resume", authorizationNonce: "nonce-cycle-resume", cycleId: cycle.id, actorId: admin, reason: "operator resume" });
  assert.equal(resumed.status, "active");
  assert.equal(resumed.state, "researching");
});

test("invalid lifecycle controls are rejected during preflight before authorization is consumed", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  let consumptions = 0;
  const authorization = {
    consumeForActionInTransaction: async () => {
      consumptions += 1;
      return { consumed: true, requestId: "auth", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const service = new CycleService(harness.store, { now: harness.now, authorization });
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin, idempotencyKey: "cycle-control-preflight-01", maxSteps: 10, maxCost: 10, timeoutMs: 60_000,
  });
  assert.equal(consumptions, 1);
  consumptions = 0;
  await assert.rejects(
    service.validateControl({
      cycleId: cycle.id, actorId: admin, reason: "cannot resume active", idempotencyKey: "control-invalid-resume-01",
    }, "cycle_resume"),
    (error: unknown) => error instanceof CycleError && error.code === "invalid_transition",
  );
  await assert.rejects(
    service.validateControl({
      cycleId: "missing-cycle", actorId: admin, reason: "missing cycle", idempotencyKey: "control-missing-cycle-01",
    }, "cycle_cancel"),
    (error: unknown) => error instanceof CycleError && error.code === "cycle_not_found",
  );
  assert.equal(consumptions, 0);
});

test("cycle control authorization failure leaves the cycle unchanged", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  const authorization = {
    consumeForActionInTransaction: async (_tx: unknown, input: { action: string; requestId: string }) => ({
      consumed: input.action === "cycle_create",
      requestId: input.requestId,
      reason: input.action === "cycle_create" ? "authorization_consumed" : "request_not_pending",
    }),
  } as unknown as AuthorizationService;
  const service = new CycleService(harness.store, { now: harness.now, authorization });
  const cycle = await service.create({
    actorId: admin, idempotencyKey: "cycle-control-atomic-01", maxSteps: 10, maxCost: 10, timeoutMs: 60_000,
    authorizationRequestId: "auth-cycle-create-atomic", authorizationNonce: "nonce-cycle-create-atomic",
  });
  await assert.rejects(
    service.pause({
      cycleId: cycle.id, actorId: admin, reason: "operator pause", idempotencyKey: "control-atomic-01",
      authorizationRequestId: "auth-cycle-pause-atomic", authorizationNonce: "nonce-cycle-pause-atomic",
    }),
    (error: unknown) => error instanceof CycleError && error.code === "authorization_not_consumed",
  );
  const unchanged = await service.get(cycle.id);
  assert.equal(unchanged.cycle.status, "active");
  assert.equal(unchanged.transitions.length, 0);
});

test("pause, resume and cancel controls are idempotent and reject changed request payloads", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin, idempotencyKey: "cycle-control-idem-01", maxSteps: 10, maxCost: 10, timeoutMs: 60_000,
  });
  const paused = await service.pause({ authorizationRequestId: "auth-cycle-pause", authorizationNonce: "nonce-cycle-pause",
    cycleId: cycle.id, actorId: admin, reason: "operator pause", idempotencyKey: "control-pause-request-01",
  });
  assert.equal(paused.status, "paused");
  const pauseRetry = await service.pause({ authorizationRequestId: "auth-cycle-pause", authorizationNonce: "nonce-cycle-pause",
    cycleId: cycle.id, actorId: admin, reason: "operator pause", idempotencyKey: "control-pause-request-01",
  });
  assert.equal(pauseRetry.status, "paused");
  await assert.rejects(
    service.pause({ authorizationRequestId: "auth-cycle-pause", authorizationNonce: "nonce-cycle-pause",
      cycleId: cycle.id, actorId: admin, reason: "different pause reason", idempotencyKey: "control-pause-request-01",
    }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
  const resumed = await service.resume({ authorizationRequestId: "auth-cycle-resume", authorizationNonce: "nonce-cycle-resume",
    cycleId: cycle.id, actorId: admin, reason: "operator resume", idempotencyKey: "control-resume-request-01",
  });
  assert.equal(resumed.status, "active");
  const resumeRetry = await service.resume({ authorizationRequestId: "auth-cycle-resume", authorizationNonce: "nonce-cycle-resume",
    cycleId: cycle.id, actorId: admin, reason: "operator resume", idempotencyKey: "control-resume-request-01",
  });
  assert.equal(resumeRetry.status, "active");
  await assert.rejects(
    service.resume({ authorizationRequestId: "auth-cycle-resume", authorizationNonce: "nonce-cycle-resume",
      cycleId: cycle.id, actorId: admin, reason: "changed resume", idempotencyKey: "control-resume-request-01",
    }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
  const canceled = await service.cancel({ authorizationRequestId: "auth-cycle-cancel", authorizationNonce: "nonce-cycle-cancel",
    cycleId: cycle.id, actorId: admin, reason: "operator cancel", idempotencyKey: "control-cancel-request-01",
  });
  assert.equal(canceled.status, "canceled");
  const cancelRetry = await service.cancel({ authorizationRequestId: "auth-cycle-cancel", authorizationNonce: "nonce-cycle-cancel",
    cycleId: cycle.id, actorId: admin, reason: "operator cancel", idempotencyKey: "control-cancel-request-01",
  });
  assert.equal(cancelRetry.status, "canceled");
  await assert.rejects(
    service.cancel({ authorizationRequestId: "auth-cycle-cancel", authorizationNonce: "nonce-cycle-cancel",
      cycleId: cycle.id, actorId: admin, reason: "changed cancel", idempotencyKey: "control-cancel-request-01",
    }),
    (error: unknown) => error instanceof CycleError && error.code === "idempotency_conflict",
  );
  const transitions = (await service.get(cycle.id)).transitions;
  assert.equal(transitions.length, 3);
  for (const transition of transitions) {
    assert.equal(transition.output?._cycleControlRequestHash, undefined);
    assert.equal(transition.output?._cycleControlAction, undefined);
  }
});

test("cancellation and non-creator access are controlled", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const user = harness.addUser(undefined, "user");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0004", maxSteps: 10, maxCost: 10, timeoutMs: 60_000 });
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: user, action: "start_research", stepKey: "step-user-0001" }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
  const canceled = await service.cancel({ authorizationRequestId: "auth-cycle-cancel", authorizationNonce: "nonce-cycle-cancel", cycleId: cycle.id, actorId: admin, reason: "operator cancel" });
  assert.equal(canceled.status, "canceled");
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-cancel-0002" }),
    (error: unknown) => error instanceof CycleError && error.code === "cycle_terminal",
  );
});

test("suspended cycle creators cannot advance, pause, resume or cancel", async () => {
  const { harness, service } = setup();
  const creator = harness.addUser(undefined, "user");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: creator, idempotencyKey: "cycle-suspended-creator-01", maxSteps: 10, maxCost: 10, timeoutMs: 60_000,
  });
  harness.db.update(users).set({ status: "suspended" }).where(eq(users.id, creator)).run();
  await assert.rejects(
    advance(service, { cycleId: cycle.id, actorId: creator, action: "start_research", stepKey: "step-suspended-creator-01" }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
  await assert.rejects(
    service.pause({ authorizationRequestId: "auth-cycle-pause", authorizationNonce: "nonce-cycle-pause", cycleId: cycle.id, actorId: creator, reason: "suspended actor" }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
  await assert.rejects(
    service.resume({ authorizationRequestId: "auth-cycle-resume", authorizationNonce: "nonce-cycle-resume", cycleId: cycle.id, actorId: creator, reason: "suspended actor" }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
  await assert.rejects(
    service.cancel({ authorizationRequestId: "auth-cycle-cancel", authorizationNonce: "nonce-cycle-cancel", cycleId: cycle.id, actorId: creator, reason: "suspended actor" }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
  await assert.rejects(
    service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
      actorId: creator, idempotencyKey: "cycle-suspended-creator-01",
      maxSteps: 10, maxCost: 10, timeoutMs: 60_000,
    }),
    (error: unknown) => error instanceof CycleError && error.code === "actor_not_allowed",
  );
});

test("timeouts and budgets force recovery, and recovery can only finish with verified evidence", async () => {
  const { harness, service, evidenceService } = setup();
  const admin = harness.addUser(undefined, "admin");
  const evidence = await verifiedEvidence(evidenceService);
  const timed = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0005", maxSteps: 10, maxCost: 10, timeoutMs: 1_000 });
  harness.advance(2_000);
  const timeout = await advance(service, { cycleId: timed.id, actorId: admin, action: "start_research", stepKey: "step-timeout-0001" });
  assert.equal(timeout.cycle.state, "recovering");
  assert.equal(timeout.cycle.lastError, "cycle_timeout");
  const recovered = await advance(service, { cycleId: timed.id, actorId: admin, action: "recover", stepKey: "step-recover-0001" });
  assert.equal(recovered.cycle.state, "decided");
  const finalized = await advance(service, {
    cycleId: timed.id, actorId: admin, action: "finalize", stepKey: "step-finalize-0001",
    evidenceId: evidence.id, artifactId: "artifact-cycle", commitSha: commit, minimumEvidenceClass: "integration",
  });
  assert.equal(finalized.cycle.state, "completed");

  const budget = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0006", maxSteps: 1, maxCost: 1, timeoutMs: 60_000 });
  await advance(service, { cycleId: budget.id, actorId: admin, action: "start_research", stepKey: "step-budget-0001" });
  const exhausted = await advance(service, { cycleId: budget.id, actorId: admin, action: "complete_research", stepKey: "step-budget-0002" });
  assert.equal(exhausted.cycle.state, "recovering");
  assert.equal(exhausted.cycle.lastError, "cycle_budget_exhausted");
  const failed = await advance(service, { cycleId: budget.id, actorId: admin, action: "fail", stepKey: "step-budget-0003" });
  assert.equal(failed.cycle.state, "failed");
});

test("authorization and evidence failures stop the cycle before execution or completion", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0007", maxSteps: 10, maxCost: 10, timeoutMs: 60_000 });
  for (const action of ["start_research", "complete_research", "request_authorization"]) {
    await advance(service, { cycleId: cycle.id, actorId: admin, action, stepKey: `step-fail-${action}` });
  }
  const deniedService = new CycleService(harness.store, { now: harness.now, authorization: fakeAuthorization(false) });
  await assert.rejects(
    advance(deniedService, {
      cycleId: cycle.id, actorId: admin, action: "authorize", stepKey: "step-fail-auth",
      authorizationRequestId: "auth-request-fail", authorizationNonce: "auth-nonce-fail",
    }),
    (error: unknown) => error instanceof CycleError && error.code === "authorization_not_consumed",
  );
  const { harness: harness2, service: service2 } = setup();
  const admin2 = harness2.addUser(undefined, "admin");
  const cycle2 = await service2.create({ authorizationRequestId: "auth-cycle-create-0008", authorizationNonce: "nonce-cycle-create-0008", actorId: admin2, idempotencyKey: "cycle-create-0008", maxSteps: 10, maxCost: 10, timeoutMs: 60_000 });
  for (const action of ["start_research", "complete_research", "request_authorization", "authorize", "complete_experiment", "complete_execution", "complete_evaluation", "complete_learning"]) {
    await advance(service2, {
      cycleId: cycle2.id, actorId: admin2, action, stepKey: `step-evidence-${action}`,
      authorizationRequestId: action === "authorize" ? "auth-request-ok" : undefined,
      authorizationNonce: action === "authorize" ? "auth-nonce-ok" : undefined,
    });
  }
  await assert.rejects(
    advance(service2, { cycleId: cycle2.id, actorId: admin2, action: "finalize", stepKey: "step-evidence-finalize" }),
    (error: unknown) => error instanceof CycleError && error.code === "evidence_verification_required",
  );
});

test("finalize evidence preconditions do not consume one-time authorization", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  const evidenceService = new EvidenceService(harness.store, {
    now: harness.now,
    attestationVerifier: hmacAttestationVerifier(ATTESTATION_SECRET),
  });
  let authorizationConsumptions = 0;
  const authorization = {
    consumeForActionInTransaction: async (_tx: unknown, input: { requestId: string }) => {
      authorizationConsumptions += 1;
      return { consumed: true, requestId: input.requestId, reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const service = new CycleService(harness.store, {
    now: harness.now,
    authorization,
    evidence: evidenceService,
  });
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin,
    idempotencyKey: "cycle-finalize-precondition-01",
    maxSteps: 20,
    maxCost: 20,
    timeoutMs: 60_000,
  });
  for (const [action] of sequence.slice(0, 8)) {
    await advance(service, {
      cycleId: cycle.id,
      actorId: admin,
      action,
      stepKey: `step-precondition-${action}`,
      authorizationRequestId: action === "authorize" ? "auth-precondition-authorize" : undefined,
      authorizationNonce: action === "authorize" ? "nonce-precondition-authorize" : undefined,
    });
  }
  const beforeFinalize = authorizationConsumptions;
  await assert.rejects(
    advance(service, {
      cycleId: cycle.id,
      actorId: admin,
      action: "finalize",
      stepKey: "step-precondition-finalize",
    }),
    (error: unknown) => error instanceof CycleError && error.code === "evidence_verification_required",
  );
  assert.equal(authorizationConsumptions, beforeFinalize);
  assert.equal((await service.get(cycle.id)).cycle.state, "decided");
});

test("cycle advance passes the exact mutation transaction to authorization", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  let activeTransaction: unknown;
  let authorizationTransaction: unknown;
  const store = {
    transaction: <T>(work: (tx: any) => Promise<T>) =>
      harness.store.transaction((tx) => {
        activeTransaction = tx;
        return work(tx);
      }),
  };
  const service = new CycleService(store, {
    now: harness.now,
    authorization: {
      consumeForActionInTransaction: async (tx: unknown, input: { requestId: string }) => {
        authorizationTransaction = tx;
        return { consumed: true, requestId: input.requestId, reason: "authorization_consumed" };
      },
    } as unknown as AuthorizationService,
  });
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin,
    idempotencyKey: "cycle-same-transaction-01",
    maxSteps: 10,
    maxCost: 10,
    timeoutMs: 60_000,
  });
  await advance(service, {
    cycleId: cycle.id,
    actorId: admin,
    action: "start_research",
    stepKey: "step-same-transaction-01",
  });
  assert.ok(authorizationTransaction);
  assert.equal(authorizationTransaction, activeTransaction);
});

test("cycle advance rolls back authorization-side writes when the transition fails", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  const cycleService = new CycleService(harness.store, {
    now: harness.now,
    authorization: {
      consumeForActionInTransaction: async (tx: any, input: { action: string; actorId: string; nonce: string; requestId: string }) => {
        if (input.action === "cycle_create") {
          return { consumed: true, requestId: input.requestId, reason: "authorization_consumed" };
        }
        const inserted = await tx.insertReplayNonce({
          id: "rollback-replay-nonce",
          actorId: input.actorId,
          scope: "authorization_consume",
          nonce: input.nonce,
          createdAt: harness.now(),
          expiresAt: new Date(harness.now().getTime() + 60_000),
        });
        assert.equal(inserted, true);
        throw new Error("forced_transition_abort");
      },
    } as unknown as AuthorizationService,
  });
  const cycle = await cycleService.create({
    authorizationRequestId: "auth-cycle-rollback",
    authorizationNonce: "nonce-cycle-rollback",
    actorId: admin,
    idempotencyKey: "cycle-rollback-authorization-01",
    maxSteps: 10,
    maxCost: 10,
    timeoutMs: 60_000,
  });
  await assert.rejects(
    advance(cycleService, {
      cycleId: cycle.id,
      actorId: admin,
      action: "start_research",
      stepKey: "step-rollback-authorization-01",
    }),
    (error: unknown) => (error as { code?: string } | null)?.code === "unavailable"
      || /governance_store_unavailable|forced_transition_abort/.test(String(error)),
  );
  const unchanged = await cycleService.get(cycle.id);
  assert.equal(unchanged.cycle.state, "created");
  assert.equal(unchanged.transitions.length, 0);

  const replayNonceCanBeInserted = await harness.store.transaction((tx) => tx.insertReplayNonce({
    id: "rollback-replay-nonce-retry",
    actorId: admin,
    scope: "authorization_consume",
    nonce: "nonce-step-rollback-authorization-01",
    createdAt: harness.now(),
    expiresAt: new Date(harness.now().getTime() + 60_000),
  }));
  assert.equal(replayNonceCanBeInserted, true);
});

test("concurrent advances with the same step key resolve idempotently", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create", actorId: admin, idempotencyKey: "cycle-create-0009", maxSteps: 10, maxCost: 10, timeoutMs: 60_000 });
  const [a, b] = await Promise.all([
    advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-concurrent-0001" }),
    advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-concurrent-0001" }),
  ]);
  assert.equal([a, b].filter((result) => result.idempotent === false).length, 1);
  assert.equal([a, b].filter((result) => result.idempotent === true).length, 1);
  assert.equal((await service.get(cycle.id)).transitions.length, 1);
});

test("concurrent different steps cannot both consume authorization for one cycle version", async () => {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  const admin = harness.addUser(undefined, "admin");
  const service = new CycleService(harness.store, {
    now: harness.now,
    authorization: {
      consumeForActionInTransaction: async (tx: any, input: { action: string; actorId: string; nonce: string; requestId: string }) => {
        if (input.action !== "cycle_create") {
          await tx.insertReplayNonce({
            id: `concurrent-consume-${input.nonce}`,
            actorId: input.actorId,
            scope: "authorization_consume",
            nonce: input.nonce,
            createdAt: harness.now(),
            expiresAt: new Date(harness.now().getTime() + 60_000),
          });
        }
        return { consumed: true, requestId: input.requestId, reason: "authorization_consumed" };
      },
    } as unknown as AuthorizationService,
  });
  const cycle = await service.create({ authorizationRequestId: "auth-cycle-create", authorizationNonce: "nonce-cycle-create",
    actorId: admin,
    idempotencyKey: "cycle-concurrent-distinct-steps-01",
    maxSteps: 10,
    maxCost: 10,
    timeoutMs: 60_000,
  });
  const results = await Promise.allSettled([
    advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-distinct-a-0001" }),
    advance(service, { cycleId: cycle.id, actorId: admin, action: "start_research", stepKey: "step-distinct-b-0001" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  const consumed = harness.sqlite.prepare(
    "SELECT COUNT(*) AS count FROM aee_replay_nonces WHERE scope='authorization_consume' AND nonce LIKE 'nonce-step-distinct-%'",
  ).get() as { count: number };
  assert.equal(consumed.count, 1);
  const state = await service.get(cycle.id);
  assert.equal(state.transitions.length, 1);
  assert.equal(state.cycle.version, cycle.version + 1);
});

test("state machine exposes every engine and only known transitions", () => {
  const machine = cycleStateMachine();
  assert.equal(activeCycleStates().includes("completed"), false);
  assert.equal(machine.created.includes("start_research"), true);
  assert.equal(machine.decided.includes("finalize"), true);
  assert.equal(machine.recovering.includes("recover"), true);
  assert.equal(machine.completed.length, 0);
});

after(() => {
  for (const harness of harnesses) harness.close();
});
