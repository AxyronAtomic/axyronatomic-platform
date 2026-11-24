import test from "node:test";
import assert from "node:assert/strict";
import { AeeWorkerEventDispatcher } from "./dispatcher.ts";
import type { AeeOutboxEvent, AeeOutboxLease, PostgresAeeOutbox } from "@axyron/db";

function makeEvent(overrides: Partial<AeeOutboxEvent> = {}): AeeOutboxEvent {
  return {
    id: "evt-1", team: "security", topic: "security.scan.completed",
    payload: { findingCount: 2 }, status: "leased", attempts: 1, maxAttempts: 5,
    availableAt: new Date(0), leaseOwner: "dispatcher-test",
    leaseExpiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    lastError: null, createdAt: new Date(0), ...overrides,
  };
}
const lease: AeeOutboxLease = {
  id: "evt-1", owner: "dispatcher-test",
  expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
};

function fakeOutbox(event = makeEvent()) {
  const calls = { acknowledged: 0, retried: 0, retryError: "" };
  const outbox = {
    publish: async () => {},
    claim: async (owner: string) => [{ event, lease: { ...lease, owner } }],
    acknowledge: async () => { calls.acknowledged += 1; },
    retry: async (_lease: AeeOutboxLease, error: string) => { calls.retried += 1; calls.retryError = error; },
    reapExpired: async () => 0,
    list: async () => [],
  } as unknown as PostgresAeeOutbox;
  return { outbox, calls };
}

test("dispatcher enforces the persistence lease ceiling at construction", () => {
  const { outbox } = fakeOutbox();
  assert.throws(
    () => new AeeWorkerEventDispatcher(outbox, { leaseMs: 86_400_001 }),
    /invalid_dispatcher_options/,
  );
  assert.doesNotThrow(
    () => new AeeWorkerEventDispatcher(outbox, { leaseMs: 86_400_000 }),
  );
});

test("dispatcher rejects malformed owner values before claiming work", async () => {
  let claims = 0;
  const outbox = {
    publish: async () => {}, claim: async () => { claims += 1; return []; },
    acknowledge: async () => {}, retry: async () => {}, reapExpired: async () => 0, list: async () => [],
  } as unknown as PostgresAeeOutbox;
  const dispatcher = new AeeWorkerEventDispatcher(outbox);
  for (const owner of [null, undefined, 1, {}, "", "   ", "x".repeat(201)] as unknown[]) {
    await assert.rejects(dispatcher.dispatchOnce(owner as string), /invalid_dispatch_owner/);
  }
  assert.equal(claims, 0);
});
test("dispatcher rejects identity-free registration and retries the unbound event", async () => {
  const { outbox, calls } = fakeOutbox();
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {
    now: () => new Date("2035-01-01T00:00:01.000Z"),
  });
  let invoked = false;
  assert.throws(
    () => dispatcher.register("security", "security.scan.completed", async () => { invoked = true; }),
    /worker_identity_required/,
  );
  const summary = await dispatcher.dispatchOnce("dispatcher-test");
  assert.deepEqual(summary, { claimed: 1, delivered: 0, retried: 1, unhandled: 1 });
  assert.equal(invoked, false);
  assert.equal(calls.acknowledged, 0);
  assert.equal(calls.retried, 1);
});

test("dispatcher retries an unregistered route without invoking a handler", async () => {
  const { outbox, calls } = fakeOutbox();
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {
    now: () => new Date("2035-01-01T00:00:01.000Z"),
  });
  const summary = await dispatcher.dispatchOnce("dispatcher-test");
  assert.deepEqual(summary, { claimed: 1, delivered: 0, retried: 1, unhandled: 1 });
  assert.match(calls.retryError, /route_not_registered/);
  assert.equal(calls.acknowledged, 0);
});

test("dispatcher refuses identity-free handler registration", async () => {
  const { outbox, calls } = fakeOutbox();
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {
    now: () => new Date("2035-01-01T00:00:01.000Z"),
  });
  const handler = async () => { throw new Error("handler_must_not_run"); };
  assert.throws(
    () => dispatcher.register("security", "security.scan.completed", handler),
    /worker_identity_required/,
  );
  const summary = await dispatcher.dispatchOnce("dispatcher-test");
  assert.equal(summary.retried, 1);
  assert.match(calls.retryError, /route_not_registered/);
});

test("worker-bound dispatcher route exposes only its bound memory session", async () => {
  const { outbox, calls } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  const actors: string[] = [];
  const memoryStore = {
    assertWorker: async (workerId: string) => { actors.push(workerId); },
    assertWorkerCapability: async (workerId: string, _team: string, capability: string) => { actors.push(workerId); actors.push(capability); },
    put: async (input: { workerId: string }) => { actors.push(input.workerId); return {} as never; },
    get: async (input: { workerId: string }) => { actors.push(input.workerId); return null; },
    list: async (input: { workerId: string }) => { actors.push(input.workerId); return []; },
  };
  const receipts = {
    claim: async () => ({ status: "claimed" as const, lease: { eventId: "evt-1", workerId: "worker-30", owner: "dispatcher-test", expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1 } }),
    complete: async () => {}, release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => { calls.acknowledged += 1; },
    acknowledgeCompletedAndAcknowledge: async () => { calls.acknowledged += 1; },
  };
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {
    now: () => new Date("2035-01-01T00:00:01.000Z"),
  }, memoryStore, receipts as never, delivery as never, async () => true);
  dispatcher.registerForWorker("worker-30", "training_operations", "training.monitor.completed", "aee:training:monitor", async (_payload, context) => {
    assert.ok(context.memory);
    assert.equal(context.requiredCapability, "aee:training:monitor");
    await context.memory.put({ namespace: "training_operations/shared", key: "last-scan", content: { ok: true } });
    await context.memory.get({ namespace: "security/shared", key: "last-scan" });
  });
  const summary = await dispatcher.dispatchOnce("dispatcher-test");
  assert.equal(summary.delivered, 1);
  assert.deepEqual(actors, ["worker-30", "worker-30", "aee:training:monitor", "worker-30", "worker-30"]);
  assert.equal(calls.acknowledged, 1);
});

test("dispatcher rejects a worker route when its required capability is missing", async () => {
  const { outbox, calls } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  let receiptClaims = 0;
  let handlerCalls = 0;
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async (_workerId: string, _team: string, capability: string) => {
      assert.equal(capability, "aee:training:monitor");
      throw new Error("worker_memory_capability_denied");
    },
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async () => { receiptClaims += 1; return { status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: "dispatcher-test",
      expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    } }; },
    complete: async () => {}, release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  let authorizationCalls = 0;
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, {}, memoryStore, receipts as never, delivery as never, async () => {
      authorizationCalls += 1;
      return true;
    },
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => { handlerCalls += 1; },
  );
  const summary = await dispatcher.dispatchOnce("capability-denial-test");
  assert.equal(summary.retried, 1);
  assert.equal(receiptClaims, 0);
  assert.equal(authorizationCalls, 0);
  assert.equal(handlerCalls, 0);
  assert.match(calls.retryError, /worker_memory_capability_denied/);
});

test("dispatcher fails closed when no durable dispatch authorizer is configured", async () => {
  const { outbox, calls } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  let receiptClaims = 0;
  let handlerCalls = 0;
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async () => { receiptClaims += 1; return { status: "claimed" as const, lease: {} as never }; },
    complete: async () => {}, release: async () => {},
  };
  const delivery = { completeAndAcknowledge: async () => {}, acknowledgeCompletedAndAcknowledge: async () => {} };
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {}, memoryStore, receipts as never, delivery as never);
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => { handlerCalls += 1; },
  );
  const summary = await dispatcher.dispatchOnce("missing-authorizer-test");
  assert.equal(summary.retried, 1);
  assert.equal(receiptClaims, 0);
  assert.equal(handlerCalls, 0);
  assert.match(calls.retryError, /worker_dispatch_authorizer_unavailable/);
});

test("dispatcher refuses execution when governed dispatch authorization is denied", async () => {
  const { outbox, calls } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  let receiptClaims = 0;
  let handlerCalls = 0;
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async () => { receiptClaims += 1; return { status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: "dispatcher-test",
      expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    } }; },
    complete: async () => {}, release: async () => {},
  };
  const delivery = { completeAndAcknowledge: async () => {}, acknowledgeCompletedAndAcknowledge: async () => {} };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, {}, memoryStore, receipts as never, delivery as never, async () => false,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => { handlerCalls += 1; },
  );
  const summary = await dispatcher.dispatchOnce("authorization-denial-test");
  assert.equal(summary.retried, 1);
  assert.equal(receiptClaims, 0);
  assert.equal(handlerCalls, 0);
  assert.match(calls.retryError, /worker_dispatch_authorization_denied/);
});

test("dispatcher rejects governance approval capability at route registration", () => {
  const { outbox } = fakeOutbox();
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = { claim: async () => ({ status: "claimed" as const }), complete: async () => {}, release: async () => {} };
  const delivery = { completeAndAcknowledge: async () => {}, acknowledgeCompletedAndAcknowledge: async () => {} };
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {}, memoryStore, receipts as never, delivery as never, async () => true);
  assert.throws(
    () => dispatcher.registerForWorker(
      "worker-01", "security", "security.approval.requested",
      "aee:governance:approve", async () => {},
    ),
    /worker_self_approval_capability_forbidden/,
  );
});

test("worker route registration fails closed without durable receipt delivery", () => {
  const { outbox } = fakeOutbox();
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {}, put: async () => ({} as never),
    get: async () => null, list: async () => [],
  };
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {}, memoryStore);
  assert.throws(
    () => dispatcher.registerForWorker(
      "worker-30", "training_operations", "training.monitor.completed", "infra:mutate" as never, async () => {},
    ),
    /worker_route_capability_invalid/,
  );
  assert.throws(
    () => dispatcher.registerForWorker(
      "worker-30", "training_operations", "training.monitor.completed", "aee:training:monitor", async () => {},
    ),
    /worker_receipt_store_unavailable/,
  );
});

test("dispatcher rejects invalid lease and retry settings before claiming events", () => {
  const { outbox } = fakeOutbox();
  assert.throws(() => new AeeWorkerEventDispatcher(outbox, { leaseMs: 0 }), /invalid_dispatcher_options/);
  assert.throws(() => new AeeWorkerEventDispatcher(outbox, { batchSize: 101 }), /invalid_dispatcher_options/);
  assert.throws(() => new AeeWorkerEventDispatcher(outbox, { retryMaxMs: 10, retryBaseMs: 20 }), /invalid_dispatcher_options/);
});

test("worker-bound dispatcher uses durable receipt and skips completed redelivery", async () => {
  const { outbox, calls } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  const receiptCalls = { claim: 0, complete: 0, release: 0 };
  const receipts = {
    claim: async () => { receiptCalls.claim += 1; return { status: "completed" as const }; },
    complete: async () => { receiptCalls.complete += 1; },
    release: async () => { receiptCalls.release += 1; },
  };
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const delivery = {
    completeAndAcknowledge: async () => { throw new Error("should_not_complete_completed_receipt"); },
    acknowledgeCompletedAndAcknowledge: async () => { calls.acknowledged += 1; },
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, {}, memoryStore, receipts as never, delivery as never, async () => true,
  );
  let invoked = 0;
  dispatcher.registerForWorker("worker-30", "training_operations", "training.monitor.completed", "aee:training:monitor", async () => { invoked += 1; });
  const summary = await dispatcher.dispatchOnce("receipt-test");
  assert.equal(summary.delivered, 1);
  assert.equal(receiptCalls.claim, 1);
  assert.equal(receiptCalls.complete, 0);
  assert.equal(invoked, 0);
  assert.equal(calls.acknowledged, 1);
});


test("dispatcher retries the outbox even when receipt cleanup fails", async () => {
  const { outbox: baseOutbox } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  let retryCalls = 0;
  let releaseCalls = 0;
  const outbox = {
    ...baseOutbox,
    retry: async () => { retryCalls += 1; },
  } as unknown as PostgresAeeOutbox;
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async () => {},
    put: async () => ({} as never),
    get: async () => null,
    list: async () => [],
  };
  const receipts = {
    claim: async (input: { owner: string }) => ({ status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: input.owner,
      expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    } }),
    release: async () => { releaseCalls += 1; throw new Error("receipt_release_transient"); },
    renewLease: async (currentLease: { eventId: string; workerId: string; owner: string; expiresAt: Date; fencingToken: number }) => currentLease,
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore, receipts as never, delivery as never, async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => { throw new Error("handler_failed"); },
  );
  await assert.rejects(dispatcher.dispatchOnce("cleanup-race-test"), /receipt_release_transient/);
  assert.equal(releaseCalls, 1);
  assert.equal(retryCalls, 1);
});

test("dispatcher delays retry until a busy receipt lease expires", async () => {
  const event = makeEvent({ team: "training_operations", topic: "training.monitor.completed" });
  let retryDelay = -1;
  let deferCalls = 0;
  let retryCalls = 0;
  const outbox = {
    publish: async () => {},
    claim: async (owner: string) => [{ event, lease: { ...lease, owner } }],
    acknowledge: async () => {},
    retry: async (_lease: AeeOutboxLease, _error: string, _now: Date, delayMs: number) => {
      retryCalls += 1;
      retryDelay = delayMs;
    },
    defer: async (_lease: AeeOutboxLease, _error: string, _now: Date, delayMs: number) => {
      deferCalls += 1;
      retryDelay = delayMs;
    },
    reapExpired: async () => 0,
    list: async () => [],
  } as unknown as PostgresAeeOutbox;
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const busyUntil = new Date("2035-01-01T00:00:06.000Z");
  const receipts = {
    claim: async () => ({ status: "busy" as const, expiresAt: busyUntil }),
    complete: async () => {}, release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { retryBaseMs: 1_000, now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore, receipts as never, delivery as never, async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => {},
  );

  const summary = await dispatcher.dispatchOnce("busy-receipt-test");
  assert.equal(summary.retried, 1);
  assert.equal(retryDelay, 5_000);
  assert.equal(deferCalls, 1);
  assert.equal(retryCalls, 0);
});

test("dispatcher waits for an in-flight lease renewal before atomic settlement", async () => {
  const event = makeEvent({ team: "training_operations", topic: "training.monitor.completed" });
  let renewalStarted = false;
  let releaseRenewal!: () => void;
  const renewalGate = new Promise<void>((resolve) => { releaseRenewal = resolve; });
  let completionCalled = false;
  const outbox = {
    publish: async () => {},
    claim: async (owner: string) => [{ event, lease: { ...lease, owner } }],
    acknowledge: async () => {},
    renewLease: async (currentLease: AeeOutboxLease) => {
      renewalStarted = true;
      await renewalGate;
      return { ...currentLease, expiresAt: new Date("2035-01-01T00:02:00.000Z") };
    },
    retry: async () => {},
    reapExpired: async () => 0,
    list: async () => [],
  } as unknown as PostgresAeeOutbox;
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async () => {},
    put: async () => ({} as never),
    get: async () => null,
    list: async () => [],
  };
  const receipts = {
    claim: async (input: { owner: string }) => ({ status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: input.owner,
      expiresAt: new Date("2035-01-01T00:02:00.000Z"), fencingToken: 1,
    } }),
    renewLease: async (currentLease: { eventId: string; workerId: string; owner: string; expiresAt: Date; fencingToken: number }) => currentLease,
    release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => { completionCalled = true; },
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { leaseMs: 3_000, now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore, receipts as never, delivery as never, async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => {
      await new Promise(resolve => setTimeout(resolve, 1_100));
      assert.equal(renewalStarted, true);
      assert.equal(completionCalled, false);
      releaseRenewal();
    },
  );

  const summary = await dispatcher.dispatchOnce("renewal-race-test");
  assert.equal(summary.delivered, 1);
  assert.equal(completionCalled, true);
});

test("dispatcher refuses to acknowledge a handler result after its outbox lease expires", async () => {
  const { outbox, calls } = fakeOutbox(makeEvent({ team: "training_operations", topic: "training.monitor.completed" }));
  let currentTime = new Date("2035-01-01T00:00:01.000Z");
  let acknowledgements = 0;
  let releasedAt: Date | null = null;
  // Read through a function so control-flow analysis keeps the declared type
  // instead of assuming the closure never ran.
  const readReleasedAt = (): Date | null => releasedAt;
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async (input: { owner: string }) => ({ status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: input.owner,
      expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    } }),
    complete: async () => {},
    release: async (_lease: unknown, at: Date) => { releasedAt = at; },
  };
  const delivery = {
    completeAndAcknowledge: async () => { acknowledgements += 1; },
    acknowledgeCompletedAndAcknowledge: async () => { acknowledgements += 1; },
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, { now: () => new Date(currentTime) }, memoryStore,
    receipts as never, delivery as never, async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => {
      currentTime = new Date("2035-01-01T00:02:00.000Z");
    },
  );
  const summary = await dispatcher.dispatchOnce("lease-expiry-test");
  assert.equal(summary.delivered, 0);
  assert.equal(summary.retried, 1);
  assert.equal(acknowledgements, 0);
  assert.equal(readReleasedAt()?.toISOString(), "2035-01-01T00:02:00.000Z");
  assert.match(calls.retryError, /worker_outbox_lease_expired/);
});


test("dispatcher gives handlers an isolated copy of the event payload", async () => {
  const payload = { nested: { approved: false } };
  const event = makeEvent({
    team: "training_operations",
    topic: "training.monitor.completed",
    payload,
  });
  const { outbox } = fakeOutbox(event);
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async (input: { owner: string }) => ({ status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: input.owner,
      expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    } }),
    complete: async () => {}, release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, { now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore, receipts as never, delivery as never, async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async (received) => {
      (received.nested as { approved: boolean }).approved = true;
    },
  );
  const summary = await dispatcher.dispatchOnce("payload-isolation-test");
  assert.equal(summary.delivered, 1);
  assert.deepEqual(event.payload, { nested: { approved: false } });
});

test("dispatcher rejects non-JSON event payloads before invoking handlers", async () => {
  const event = makeEvent({
    team: "training_operations",
    topic: "training.monitor.completed",
    payload: { unsafe: new Date() } as never,
  });
  const { outbox, calls } = fakeOutbox(event);
  let invoked = false;
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async () => { throw new Error("receipt_must_not_be_claimed"); },
    complete: async () => {}, release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, { now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore, receipts as never, delivery as never, async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async () => { invoked = true; },
  );
  const summary = await dispatcher.dispatchOnce("invalid-payload-test");
  assert.equal(summary.retried, 1);
  assert.equal(invoked, false);
  assert.match(calls.retryError, /invalid_worker_event_payload/);
});


test("authorization cannot mutate the payload delivered to the worker handler", async () => {
  const event = makeEvent({
    team: "training_operations",
    topic: "training.monitor.completed",
    payload: { nested: { approved: false } },
  });
  const { outbox } = fakeOutbox(event);
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = {
    claim: async (input: { owner: string }) => ({ status: "claimed" as const, lease: {
      eventId: "evt-1", workerId: "worker-30", owner: input.owner,
      expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1,
    } }),
    complete: async () => {}, release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  let handlerApproval: boolean | undefined;
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox, { now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore, receipts as never, delivery as never,
    async ({ event: authorizationEvent }) => {
      (authorizationEvent.payload.nested as { approved: boolean }).approved = true;
      return true;
    },
  );
  dispatcher.registerForWorker(
    "worker-30", "training_operations", "training.monitor.completed",
    "aee:training:monitor", async (payload) => {
      handlerApproval = (payload.nested as { approved: boolean }).approved;
    },
  );
  const summary = await dispatcher.dispatchOnce("authorization-payload-isolation-test");
  assert.equal(summary.delivered, 1);
  assert.equal(handlerApproval, false);
  assert.deepEqual(event.payload, { nested: { approved: false } });
});


test("dispatcher rejects receipt leases bound to a different event, worker, or owner", async () => {
  for (const invalidLease of [
    { eventId: "evt-other", workerId: "worker-30", owner: "dispatcher-test", expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1 },
    { eventId: "evt-1", workerId: "worker-other", owner: "dispatcher-test", expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1 },
    { eventId: "evt-1", workerId: "worker-30", owner: "other-dispatcher", expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 1 },
    { eventId: "evt-1", workerId: "worker-30", owner: "dispatcher-test", expiresAt: new Date("2035-01-01T00:01:00.000Z"), fencingToken: 0 },
  ]) {
    const { outbox, calls } = fakeOutbox(makeEvent({
      team: "training_operations",
      topic: "training.monitor.completed",
    }));
    let handlerCalls = 0;
    let releaseCalls = 0;
    const memoryStore = {
      assertWorker: async () => {},
      assertWorkerCapability: async () => {},
      put: async () => ({} as never),
      get: async () => null,
      list: async () => [],
    };
    const receipts = {
      claim: async () => ({ status: "claimed" as const, lease: invalidLease }),
      complete: async () => {},
      release: async () => { releaseCalls += 1; },
    };
    const delivery = {
      completeAndAcknowledge: async () => {},
      acknowledgeCompletedAndAcknowledge: async () => {},
    };
    const dispatcher = new AeeWorkerEventDispatcher(
      outbox,
      { now: () => new Date("2035-01-01T00:00:01.000Z") },
      memoryStore,
      receipts as never,
      delivery as never,
      async () => true,
    );
    dispatcher.registerForWorker(
      "worker-30",
      "training_operations",
      "training.monitor.completed",
      "aee:training:monitor",
      async () => { handlerCalls += 1; },
    );
    const summary = await dispatcher.dispatchOnce("dispatcher-test");
    assert.equal(summary.retried, 1);
    assert.equal(handlerCalls, 0);
    assert.equal(releaseCalls, 0);
    assert.match(calls.retryError, /worker_receipt_lease_invalid_or_expired/);
  }
});


test("dispatcher rejects an outbox lease owned by another dispatcher", async () => {
  const event = makeEvent({
    team: "training_operations",
    topic: "training.monitor.completed",
  });
  const calls = { acknowledged: 0, retried: 0, retryError: "" };
  const invalidOutboxLease = {
    id: "evt-1",
    owner: "different-owner",
    expiresAt: new Date("2035-01-01T00:01:00.000Z"),
    fencingToken: 1,
  };
  const outbox = {
    publish: async () => {},
    claim: async () => [{ event, lease: invalidOutboxLease }],
    acknowledge: async () => { calls.acknowledged += 1; },
    retry: async (_lease: unknown, error: string) => {
      calls.retried += 1;
      calls.retryError = error;
    },
    reapExpired: async () => 0,
    list: async () => [],
  } as unknown as PostgresAeeOutbox;
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async () => {},
    put: async () => ({} as never),
    get: async () => null,
    list: async () => [],
  };
  const receipts = {
    claim: async () => { throw new Error("receipt_must_not_be_claimed"); },
    complete: async () => {},
    release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  let handlerCalls = 0;
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore,
    receipts as never,
    delivery as never,
    async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30",
    "training_operations",
    "training.monitor.completed",
    "aee:training:monitor",
    async () => { handlerCalls += 1; },
  );
  const summary = await dispatcher.dispatchOnce("dispatcher-test");
  assert.equal(summary.retried, 1);
  assert.equal(handlerCalls, 0);
  assert.equal(calls.acknowledged, 0);
  assert.match(calls.retryError, /worker_outbox_lease_invalid_or_expired/);
});

test("dispatcher rejects arrays with overridden methods without invoking them", async () => {
  const values = ["safe"];
  let methodCalls = 0;
  Object.defineProperty(values, "map", {
    configurable: true,
    get: () => { methodCalls += 1; return Array.prototype.map; },
  });
  const event = makeEvent({
    team: "training_operations",
    topic: "training.monitor.completed",
    payload: { values },
  });
  const { outbox, calls } = fakeOutbox(event);
  let handlerCalls = 0;
  const memoryStore = {
    assertWorker: async () => {},
    assertWorkerCapability: async () => {},
    put: async () => ({} as never),
    get: async () => null,
    list: async () => [],
  };
  const receipts = {
    claim: async () => { throw new Error("receipt_must_not_be_claimed"); },
    complete: async () => {},
    release: async () => {},
  };
  const delivery = {
    completeAndAcknowledge: async () => {},
    acknowledgeCompletedAndAcknowledge: async () => {},
  };
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { now: () => new Date("2035-01-01T00:00:01.000Z") },
    memoryStore,
    receipts as never,
    delivery as never,
    async () => true,
  );
  dispatcher.registerForWorker(
    "worker-30",
    "training_operations",
    "training.monitor.completed",
    "aee:training:monitor",
    async () => { handlerCalls += 1; },
  );
  const summary = await dispatcher.dispatchOnce("array-method-override-test");
  assert.equal(summary.retried, 1);
  assert.equal(handlerCalls, 0);
  assert.equal(methodCalls, 0);
  assert.match(calls.retryError, /invalid_worker_event_payload/);
});


test("worker route registration rejects malformed identities and unsafe topics before binding", () => {
  const { outbox } = fakeOutbox();
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = { claim: async () => ({ status: "busy" as const }), complete: async () => {}, release: async () => {} };
  const delivery = { completeAndAcknowledge: async () => {}, acknowledgeCompletedAndAcknowledge: async () => {} };
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {}, memoryStore, receipts as never, delivery as never, async () => true);
  const handler = async () => {};
  for (const workerId of ["", "   ", "x".repeat(121), null, 7] as never[]) {
    assert.throws(() => dispatcher.registerForWorker(workerId, "security", "security.scan.completed", "aee:security_audit", handler), /invalid_worker_id/);
  }
  for (const topic of ["", " ", "../admin", "topic with spaces", "x".repeat(201), null] as never[]) {
    assert.throws(() => dispatcher.registerForWorker("worker-07", "security", topic, "aee:security_audit", handler), /invalid_worker_event_route/);
  }
});

test("worker route registration rejects a second identity binding for the same team and topic", () => {
  const { outbox } = fakeOutbox();
  const memoryStore = {
    assertWorker: async () => {}, assertWorkerCapability: async () => {},
    put: async () => ({} as never), get: async () => null, list: async () => [],
  };
  const receipts = { claim: async () => ({ status: "busy" as const }), complete: async () => {}, release: async () => {} };
  const delivery = { completeAndAcknowledge: async () => {}, acknowledgeCompletedAndAcknowledge: async () => {} };
  const dispatcher = new AeeWorkerEventDispatcher(outbox, {}, memoryStore, receipts as never, delivery as never, async () => true);
  const handler = async () => {};
  dispatcher.registerForWorker("worker-07", "security", "security.scan.completed", "aee:security_audit", handler);
  assert.throws(() => dispatcher.registerForWorker("worker-08", "security", "security.scan.completed", "aee:security_audit", handler), /worker_event_route_already_registered/);
});
