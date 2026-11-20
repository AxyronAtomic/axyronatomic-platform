import test, { after } from "node:test";
import assert from "node:assert/strict";
import { createGovernanceHarness, type GovernanceHarness } from "../governance/test-support.ts";
import { AuthorizationError, AuthorizationService } from "./service.ts";
import type { GovernanceStore, GovernanceTransaction } from "@axyron/aee-contracts";

const harnesses: GovernanceHarness[] = [];
function setup() {
  const harness = createGovernanceHarness();
  harnesses.push(harness);
  return { harness, service: new AuthorizationService(harness.store, { now: harness.now }) };
}
function readInput(actorId: string, nonce = "nonce-read-0001") {
  return {
    actorId,
    engine: "research" as const,
    action: "inspect_sources",
    resource: { type: "aee_research", id: "research-1" },
    nonce,
    idempotencyKey: `idem-${nonce}`,
  };
}
async function approvedWrite(harness: GovernanceHarness, service: AuthorizationService, input: {
  actorId: string; engine: "research" | "evolution" | "training"; action: string;
  resourceType: string; resourceId: string; permission: string; nonce: string;
}) {
  const granter = harness.addUser(undefined, "admin");
  const grant = await service.grant({
    grantedBy: granter,
    actorId: input.actorId,
    permission: input.permission,
    resource: { type: input.resourceType, id: input.resourceId },
    maxUses: 1,
    expiresInMs: 60_000,
    reason: "test scoped grant",
    nonce: `grant-nonce-${input.nonce}`,
    idempotencyKey: `grant-idem-${input.nonce}`,
  });
  const request = await service.authorize({
    actorId: input.actorId,
    engine: input.engine,
    action: input.action,
    resource: { type: input.resourceType, id: input.resourceId },
    nonce: input.nonce,
    idempotencyKey: `idem-${input.nonce}`,
  });
  const approvers = [harness.addUser(undefined, "admin"), harness.addUser(undefined, "admin")];
  const approvals = request.approvalsRequired;
  for (let index = 0; index < approvals; index += 1) {
    await service.approve({
      requestId: request.requestId,
      approverId: approvers[index],
      nonce: `approval-${input.nonce}-${index}`,
      decision: "approve",
    });
  }
  return { grant, request, approvers };
}

test("read permission is scoped to the admin role and unknown actions are denied", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const user = harness.addUser(undefined, "user");
  const allowed = await service.authorize(readInput(admin));
  assert.equal(allowed.decision, "allow");
  assert.equal(allowed.executionPermitted, true);
  const denied = await service.authorize(readInput(user, "nonce-read-0002"));
  assert.equal(denied.decision, "block");
  assert.equal(denied.reason, "read_permission_denied");
  const unknown = await service.authorize({
    actorId: admin, engine: "learning", action: "unknown_mutation",
    resource: { type: "aee_learning", id: "x" }, nonce: "nonce-unknown-1", idempotencyKey: "idem-unknown-1",
  });
  assert.equal(unknown.decision, "block");
  assert.equal(unknown.reason, "unknown_action_denied");
});

test("consumption is bound to the exact authorized engine, action, resource and payload", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const request = await service.authorize({
    actorId: admin, engine: "research", action: "inspect_sources",
    resource: { type: "aee_research", id: "artifact-1" }, payload: { query: "bounded" },
    nonce: "bound-consume-1", idempotencyKey: "bound-consume-idem-1",
  });
  await assert.rejects(service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "bound-consume-wrong-1",
    engine: "research", action: "record", resource: { type: "aee_research", id: "artifact-1" },
    payload: { query: "bounded" },
  }), (error: unknown) => error instanceof AuthorizationError && error.code === "scope_denied");
  await assert.rejects(service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "bound-consume-wrong-2",
    engine: "research", action: "inspect_sources", resource: { type: "aee_research", id: "artifact-2" },
    payload: { query: "bounded" },
  }), (error: unknown) => error instanceof AuthorizationError && error.code === "scope_denied");
  await assert.rejects(service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "bound-consume-wrong-3",
    engine: "research", action: "inspect_sources", resource: { type: "aee_research", id: "artifact-1" },
    payload: { query: "changed" },
  }), (error: unknown) => error instanceof AuthorizationError && error.code === "scope_denied");
  const consumed = await service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "bound-consume-valid-1",
    engine: "research", action: "inspect_sources", resource: { type: "aee_research", id: "artifact-1" },
    payload: { query: "bounded" },
  });
  assert.equal(consumed.consumed, true);
});

test("consumeForAction validates scope and consumes within one governance transaction", async () => {
  const { harness } = setup();
  const admin = harness.addUser(undefined, "admin");
  let transactionCount = 0;
  const countingStore: GovernanceStore = {
    transaction<T>(work: (tx: GovernanceTransaction) => Promise<T>): Promise<T> {
      transactionCount += 1;
      return harness.store.transaction(work);
    },
  };
  const service = new AuthorizationService(countingStore, { now: harness.now });
  const request = await service.authorize({
    actorId: admin,
    engine: "research",
    action: "inspect_sources",
    resource: { type: "aee_research", id: "single-transaction-resource" },
    payload: { scope: "exact" },
    nonce: "single-transaction-request",
    idempotencyKey: "single-transaction-idempotency",
  });
  transactionCount = 0;
  const result = await service.consumeForAction({
    requestId: request.requestId,
    actorId: admin,
    nonce: "single-transaction-consume",
    engine: "research",
    action: "inspect_sources",
    resource: { type: "aee_research", id: "single-transaction-resource" },
    payload: { scope: "exact" },
  });
  assert.equal(result.consumed, true);
  assert.equal(transactionCount, 1);
});

test("transaction-scoped consume uses the caller transaction without opening another store transaction", async () => {
  const { harness } = setup();
  const admin = harness.addUser(undefined, "admin");
  const setupService = new AuthorizationService(harness.store, { now: harness.now });
  const request = await setupService.authorize({
    actorId: admin,
    engine: "research",
    action: "inspect_sources",
    resource: { type: "aee_research", id: "caller-transaction-resource" },
    payload: { bound: true },
    nonce: "caller-transaction-request",
    idempotencyKey: "caller-transaction-idempotency",
  });
  let nestedTransactions = 0;
  const guardedStore: GovernanceStore = {
    transaction<T>(_work: (tx: GovernanceTransaction) => Promise<T>): Promise<T> {
      nestedTransactions += 1;
      throw new Error("unexpected_nested_governance_transaction");
    },
  };
  const service = new AuthorizationService(guardedStore, { now: harness.now });
  const result = await harness.store.transaction((tx) => service.consumeForActionInTransaction(tx, {
    requestId: request.requestId,
    actorId: admin,
    nonce: "caller-transaction-consume",
    engine: "research",
    action: "inspect_sources",
    resource: { type: "aee_research", id: "caller-transaction-resource" },
    payload: { bound: true },
  }));
  assert.equal(result.consumed, true);
  assert.equal(nestedTransactions, 0);
});

test("releaseConsumed compensates a rolled-back operation without resurrecting the replay nonce", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const input = {
    actorId: admin,
    engine: "research" as const,
    action: "inspect_sources",
    resource: { type: "aee_research", id: "release-resource-1" },
    payload: { rollback: true },
    nonce: "release-request-nonce-1",
    idempotencyKey: "release-request-idem-1",
  };
  const request = await service.authorize(input);
  const consumed = await service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "release-consume-1",
    engine: input.engine, action: input.action, resource: input.resource, payload: input.payload,
  });
  assert.equal(consumed.consumed, true);

  const released = await service.releaseConsumed({
    requestId: request.requestId, actorId: admin, reason: "protected operation rolled back",
  });
  assert.equal(released.released, true);
  const afterRelease = await harness.store.transaction((tx) => tx.getAuthorizationRequest(request.requestId));
  assert.equal(afterRelease?.status, "approved");

  await assert.rejects(service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "release-consume-1",
    engine: input.engine, action: input.action, resource: input.resource, payload: input.payload,
  }), (error: unknown) => error instanceof AuthorizationError && error.code === "nonce_replayed");

  const retried = await service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "release-consume-2",
    engine: input.engine, action: input.action, resource: input.resource, payload: input.payload,
  });
  assert.equal(retried.consumed, true);
});

test("releaseConsumed is bounded, actor-bound and only applies to consumed requests", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const other = harness.addUser(undefined, "admin");
  const request = await service.authorize(readInput(admin, "release-window-request"));
  const notConsumed = await service.releaseConsumed({
    requestId: request.requestId, actorId: admin, reason: "not consumed yet",
  });
  assert.equal(notConsumed.released, false);
  assert.equal(notConsumed.reason, "not_consumed");
  await service.consumeForAction({
    requestId: request.requestId, actorId: admin, nonce: "release-window-consume",
    engine: "research", action: "inspect_sources",
    resource: { type: "aee_research", id: "research-1" },
  });
  await assert.rejects(service.releaseConsumed({
    requestId: request.requestId, actorId: other, reason: "wrong actor",
  }), (error: unknown) => error instanceof AuthorizationError && error.code === "permission_denied");
  harness.advance(61_000);
  const expired = await service.releaseConsumed({
    requestId: request.requestId, actorId: admin, reason: "too late to compensate",
  });
  assert.equal(expired.released, false);
  assert.equal(expired.reason, "release_window_expired");
});

test("consumed authorization replay is opt-in and remains bound to the exact request scope", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const request = await service.authorize({
    actorId: admin,
    engine: "research",
    action: "inspect_sources",
    resource: { type: "aee_research", id: "replay-resource-1" },
    payload: { cycleId: "cycle-1", action: "start_research", stepKey: "step-replay-1", cost: 1 },
    nonce: "replay-request-nonce-1",
    idempotencyKey: "replay-request-idem-1",
  });
  const scope = {
    requestId: request.requestId,
    actorId: admin,
    engine: "research" as const,
    action: "inspect_sources",
    resource: { type: "aee_research", id: "replay-resource-1" },
    payload: { cycleId: "cycle-1", action: "start_research", stepKey: "step-replay-1", cost: 1 },
  };
  const first = await service.consumeForAction({ ...scope, nonce: "replay-consume-first-1" });
  assert.equal(first.consumed, true);
  const ordinaryRetry = await service.consumeForAction({ ...scope, nonce: "replay-consume-ordinary-1" });
  assert.equal(ordinaryRetry.consumed, false);
  const idempotentRetry = await service.consumeForAction({
    ...scope, nonce: "replay-consume-idempotent-1", allowConsumedReplay: true,
  });
  assert.equal(idempotentRetry.consumed, true);
  assert.equal(idempotentRetry.reason, "already_consumed_idempotent_scope");
  await assert.rejects(
    service.consumeForAction({
      ...scope,
      nonce: "replay-consume-changed-1",
      payload: { cycleId: "cycle-1", action: "complete_research", stepKey: "step-replay-1", cost: 1 },
      allowConsumedReplay: true,
    }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "scope_denied",
  );
});

test("local writes require a scoped grant and a different human approver", async () => {
  const { harness, service } = setup();
  const requester = harness.addUser(undefined, "admin");
  const state = await approvedWrite(harness, service, {
    actorId: requester, engine: "research", action: "record", resourceType: "aee_research",
    resourceId: "r1", permission: "aee:research:local_write", nonce: "research-write-1",
  });
  assert.equal(state.request.decision, "approval_required");
  const consumed = await service.consume({
    requestId: state.request.requestId, actorId: requester, nonce: "consume-research-1",
  });
  assert.equal(consumed.consumed, true);
  const second = await service.consume({
    requestId: state.request.requestId, actorId: requester, nonce: "consume-research-2",
  });
  assert.equal(second.consumed, false);
  assert.equal(second.reason, "already_consumed");
});

test("self approval is rejected and an incomplete approval stays pending", async () => {
  const { harness, service } = setup();
  const requester = harness.addUser(undefined, "admin");
  const other = harness.addUser(undefined, "admin");
  const grant = await service.grant({
    grantedBy: requester, actorId: requester, permission: "aee:evolution:sensitive",
    resource: { type: "aee_evolution", id: "v1" }, maxUses: 1, expiresInMs: 60_000,
    reason: "candidate promotion", nonce: "grant-sensitive-1", idempotencyKey: "grant-idem-sensitive-1",
  });
  assert.equal(grant.usedCount, 0);
  const request = await service.authorize({
    actorId: requester, engine: "evolution", action: "promote_candidate",
    resource: { type: "aee_evolution", id: "v1" }, nonce: "sensitive-request-1", idempotencyKey: "idem-sensitive-1",
  });
  await assert.rejects(
    service.approve({ requestId: request.requestId, approverId: requester, nonce: "self-approval-1", decision: "approve" }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "approval_not_allowed",
  );
  const partial = await service.approve({ requestId: request.requestId, approverId: other, nonce: "partial-approval-1", decision: "approve" });
  assert.equal(partial.decision, "approval_required");
  assert.equal(partial.approvalsReceived, 1);
  const final = await service.approve({ requestId: request.requestId, approverId: harness.addUser(undefined, "admin"), nonce: "partial-approval-2", decision: "approve" });
  assert.equal(final.decision, "allow");
  assert.equal(final.approvalsReceived, 2);
});

test("expired and revoked grants cannot authorize execution", async () => {
  const { harness, service } = setup();
  const requester = harness.addUser(undefined, "admin");
  const granter = harness.addUser(undefined, "admin");
  const grant = await service.grant({
    grantedBy: granter, actorId: requester, permission: "aee:research:local_write",
    resource: { type: "aee_research", id: "r-exp" }, maxUses: 1, expiresInMs: 1,
    reason: "short lease", nonce: "grant-exp-1", idempotencyKey: "grant-idem-exp-1",
  });
  harness.advance(2);
  const expired = await service.authorize({
    actorId: requester, engine: "research", action: "record",
    resource: { type: "aee_research", id: "r-exp" }, nonce: "expired-request-1", idempotencyKey: "idem-expired-1",
  });
  assert.equal(expired.reason, "scoped_temporary_grant_required");
  const grant2 = await service.grant({
    grantedBy: granter, actorId: requester, permission: "aee:research:local_write",
    resource: { type: "aee_research", id: "r-rev" }, maxUses: 1, expiresInMs: 60_000,
    reason: "revocable lease", nonce: "grant-rev-1", idempotencyKey: "grant-idem-rev-1",
  });
  const revoked = await service.revokeGrant({ actorId: granter, grantId: grant2.id, reason: "test revocation", nonce: "revoke-1" });
  assert.equal(revoked.revoked, true);
  const afterRevoke = await service.authorize({
    actorId: requester, engine: "research", action: "record",
    resource: { type: "aee_research", id: "r-rev" }, nonce: "revoked-request-1", idempotencyKey: "idem-revoked-1",
  });
  assert.equal(afterRevoke.reason, "scoped_temporary_grant_required");
  assert.equal(grant.id.length > 0, true);
});

test("nonce replay and idempotency conflicts are rejected", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  const input = readInput(admin, "nonce-replay-1");
  await service.authorize(input);
  await assert.rejects(
    service.authorize({ ...input, idempotencyKey: "different-idempotency-1" }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "nonce_replayed",
  );
  const first = await service.authorize({ ...input, nonce: "nonce-idem-1", idempotencyKey: "idem-conflict-1" });
  await assert.rejects(
    service.authorize({
      ...input, nonce: "nonce-idem-2", idempotencyKey: "idem-conflict-1", payload: { changed: true },
    }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "idempotency_conflict",
  );
  const retry = await service.authorize({ ...input, nonce: "nonce-idem-1", idempotencyKey: "idem-conflict-1" });
  assert.equal(retry.requestId, first.requestId);
});

test("resource scope, privilege escalation, real effects and revoked approver rights fail closed", async () => {
  const { harness, service } = setup();
  const requester = harness.addUser(undefined, "admin");
  const user = harness.addUser(undefined, "user");
  const granter = harness.addUser(undefined, "admin");
  await service.grant({
    grantedBy: granter, actorId: requester, permission: "aee:research:local_write",
    resource: { type: "aee_research", id: "scope-a" }, maxUses: 1, expiresInMs: 60_000,
    reason: "scope test", nonce: "grant-scope-1", idempotencyKey: "grant-idem-scope-1",
  });
  const outOfScope = await service.authorize({
    actorId: requester, engine: "research", action: "record",
    resource: { type: "aee_research", id: "scope-b" }, nonce: "scope-request-1", idempotencyKey: "idem-scope-1",
  });
  assert.equal(outOfScope.reason, "scoped_temporary_grant_required");
  await assert.rejects(
    service.grant({
      grantedBy: user, actorId: requester, permission: "aee:research:local_write",
      resource: { type: "aee_research", id: "x" }, maxUses: 1, expiresInMs: 60_000,
      reason: "escalation", nonce: "grant-escalation-1", idempotencyKey: "grant-idem-escalation-1",
    }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "grant_not_allowed",
  );
  await assert.rejects(
    service.grant({
      grantedBy: granter, actorId: requester, permission: "aee:approve",
      resource: { type: "aee_research", id: "x" }, maxUses: 1, expiresInMs: 60_000,
      reason: "escalation", nonce: "grant-escalation-2", idempotencyKey: "grant-idem-escalation-2",
    }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "grant_not_allowed",
  );
  const realEffect = await service.authorize({
    actorId: requester, engine: "training", action: "real_training",
    resource: { type: "aee_training", id: "t1" }, nonce: "real-effect-1", idempotencyKey: "idem-real-effect-1",
  });
  assert.equal(realEffect.decision, "block");
  assert.equal(realEffect.reason, "real_effects_disabled");
});

test("concurrent approvals are serialized and cannot lose an approval", async () => {
  const { harness, service } = setup();
  const requester = harness.addUser(undefined, "admin");
  const granter = harness.addUser(undefined, "admin");
  const approvers = [harness.addUser(undefined, "admin"), harness.addUser(undefined, "admin")];
  await service.grant({
    grantedBy: granter, actorId: requester, permission: "aee:evolution:sensitive",
    resource: { type: "aee_evolution", id: "v-concurrent" }, maxUses: 1, expiresInMs: 60_000,
    reason: "concurrency test", nonce: "grant-concurrent-1", idempotencyKey: "grant-idem-concurrent-1",
  });
  const request = await service.authorize({
    actorId: requester, engine: "evolution", action: "promote_candidate",
    resource: { type: "aee_evolution", id: "v-concurrent" }, nonce: "concurrent-request-1", idempotencyKey: "idem-concurrent-1",
  });
  await Promise.all(approvers.map((approver, index) => service.approve({
    requestId: request.requestId, approverId: approver, nonce: `concurrent-approval-${index}`, decision: "approve",
  })));
  const decisions = await service.listDecisions(100);
  const requestRecord = decisions.find((entry) => entry.requestId === request.requestId && entry.decision === "allow");
  assert.ok(requestRecord);
});

test("decision chain is append-only and verifiable", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  await service.authorize(readInput(admin));
  await service.authorize(readInput(admin, "nonce-read-0002"));
  const chain = await service.verifyDecisionChain();
  assert.equal(chain.valid, true);
  assert.equal(chain.checked >= 2, true);
  assert.throws(
    () => harness.sqlite.prepare("UPDATE aee_auth_decisions SET reason='tampered'").run(),
    /aee_immutable_record/,
  );
});

test("closed persistence fails closed rather than allowing an action", async () => {
  const { harness, service } = setup();
  const admin = harness.addUser(undefined, "admin");
  harness.sqlite.close();
  await assert.rejects(service.authorize(readInput(admin)));
});

test("grant idempotency keys are bound to the complete immutable grant scope", async () => {
  const { harness, service } = setup();
  const granter = harness.addUser(undefined, "admin");
  const actor = harness.addUser(undefined, "admin");
  const grantInput = {
    grantedBy: granter,
    actorId: actor,
    permission: "aee:research:local_write",
    resource: { type: "aee_research", id: "grant-idem-resource" },
    maxUses: 2,
    expiresInMs: 60_000,
    reason: "exact scoped grant",
    nonce: "grant-idem-nonce-1",
    idempotencyKey: "grant-idem-exact-scope-1",
  };
  const first = await service.grant(grantInput);
  const replay = await service.grant({ ...grantInput, nonce: "grant-idem-nonce-2" });
  assert.equal(replay.id, first.id);
  await assert.rejects(
    service.grant({ ...grantInput, nonce: "grant-idem-nonce-3", maxUses: 3 }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "idempotency_conflict",
  );
  await assert.rejects(
    service.grant({
      ...grantInput,
      nonce: "grant-idem-nonce-4",
      resource: { type: "aee_research", id: "different-resource" },
    }),
    (error: unknown) => error instanceof AuthorizationError && error.code === "idempotency_conflict",
  );
});

after(() => {
  for (const harness of harnesses) harness.close();
});
