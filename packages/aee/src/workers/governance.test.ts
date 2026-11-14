import test from "node:test";
import assert from "node:assert/strict";
import { AeeWorkerGovernance } from "./governance.ts";

const task = {
  id: "task-1",
  type: "security_scan",
  requiredCapabilities: ["aee:security_audit"] as const,
  risk: "read_only" as const,
  payload: { target: "fixture" },
  createdAt: new Date("2030-01-01T00:00:00.000Z"),
  deadlineAt: new Date("2030-01-01T00:01:00.000Z"),
};

test("worker lifecycle delegates mutation to the atomic governed executor", async () => {
  const calls: unknown[] = [];
  const governance = new AeeWorkerGovernance({
    async authorize(input: unknown) {
      calls.push({ type: "authorize", input });
      return { executionPermitted: false } as never;
    },
  } as never, {
    async transition(input) { calls.push({ type: "transition", input }); },
    async enqueue(input) { calls.push({ type: "enqueue", input }); return { ok: true }; },
  });
  const payload = { workerId: "worker-01", expected: "registered", next: "enabled" };
  await governance.request({
    actorId: "operator-1", action: "worker_enable", resourceId: "worker-01",
    payload, nonce: "request-nonce-0001", idempotencyKey: "worker-enable-0001",
  });
  await governance.transition({
    actorId: "operator-1", action: "worker_enable", resourceId: "worker-01",
    payload, nonce: "request-nonce-0001", idempotencyKey: "worker-enable-0001",
    expected: "registered", next: "enabled", requestId: "auth-1",
    consumeNonce: "consume-nonce-0001",
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], {
    type: "transition",
    input: {
      requestId: "auth-1", actorId: "operator-1", nonce: "consume-nonce-0001",
      workerId: "worker-01", expected: "registered", next: "enabled",
    },
  });
});

test("worker lifecycle rejects payload mismatch before invoking atomic executor", async () => {
  let invoked = false;
  const governance = new AeeWorkerGovernance({ async authorize() { return {} as never; } } as never, {
    async transition() { invoked = true; },
    async enqueue() { invoked = true; return null; },
  });
  await assert.rejects(() => governance.transition({
    actorId: "operator-1", action: "worker_enable", resourceId: "worker-01",
    payload: { workerId: "worker-01", expected: "registered", next: "retired" },
    nonce: "request-nonce-0002", idempotencyKey: "worker-enable-0002",
    expected: "registered", next: "enabled", requestId: "auth-2",
    consumeNonce: "consume-nonce-0002",
  }), /worker_authorization_payload_mismatch/);
  assert.equal(invoked, false);
});

test("worker task enqueue delegates exact authorized payload to atomic executor", async () => {
  let received: unknown;
  const governance = new AeeWorkerGovernance({ async authorize() { return {} as never; } } as never, {
    async transition() {},
    async enqueue(input) { received = input; return { task, status: "queued" }; },
  });
  const payload = { task, maxAttempts: 3 };
  await governance.enqueue({
    actorId: "operator-1", action: "worker_task_enqueue", resourceId: task.id,
    payload, nonce: "request-nonce-0003", idempotencyKey: "worker-task-0003",
    task, requestId: "auth-3", consumeNonce: "consume-nonce-0003",
  });
  assert.deepEqual(received, {
    requestId: "auth-3", actorId: "operator-1", nonce: "consume-nonce-0003",
    task, maxAttempts: 3,
  });
});

test("worker task enqueue rejects resource mismatch before executor invocation", async () => {
  let invoked = false;
  const governance = new AeeWorkerGovernance({ async authorize() { return {} as never; } } as never, {
    async transition() {},
    async enqueue() { invoked = true; return null; },
  });
  await assert.rejects(() => governance.enqueue({
    actorId: "operator-1", action: "worker_task_enqueue", resourceId: "different-task",
    payload: { task, maxAttempts: 3 }, nonce: "request-nonce-0004",
    idempotencyKey: "worker-task-0004", task, requestId: "auth-4",
    consumeNonce: "consume-nonce-0004",
  }), /worker_task_resource_mismatch/);
  assert.equal(invoked, false);
});


test("worker lifecycle binds governance action to the requested state transition", async () => {
  let executorCalls = 0;
  const governance = new AeeWorkerGovernance({ async authorize() { return {} as never; } } as never, {
    async transition() { executorCalls += 1; },
    async enqueue() { executorCalls += 1; return null; },
  });
  const base = {
    actorId: "operator-1", resourceId: "worker-01",
    nonce: "request-nonce-action-bind", idempotencyKey: "worker-action-bind",
    requestId: "auth-action-bind", consumeNonce: "consume-action-bind",
  };
  await assert.rejects(() => governance.transition({
    ...base, action: "worker_enable", expected: "enabled", next: "suspended",
    payload: { workerId: "worker-01", expected: "enabled", next: "suspended" },
  }), /worker_governance_action_transition_mismatch/);
  await assert.rejects(() => governance.transition({
    ...base, action: "worker_suspend", expected: "registered", next: "suspended",
    payload: { workerId: "worker-01", expected: "registered", next: "suspended" },
  }), /worker_governance_action_transition_mismatch/);
  await assert.rejects(() => governance.transition({
    ...base, action: "worker_retire", expected: "enabled", next: "enabled",
    payload: { workerId: "worker-01", expected: "enabled", next: "enabled" },
  }), /worker_governance_action_transition_mismatch/);
  assert.equal(executorCalls, 0);
});


test("worker lifecycle payload comparison is key-order independent and rejects accessors safely", async () => {
  let invoked = false;
  let getterInvoked = false;
  const governance = new AeeWorkerGovernance({ async authorize() { return {} as never; } } as never, {
    async transition() { invoked = true; },
    async enqueue() { invoked = true; return null; },
  });
  const base = {
    actorId: "operator-1", action: "worker_enable" as const, resourceId: "worker-01",
    nonce: "request-nonce-order", idempotencyKey: "worker-enable-order",
    expected: "registered" as const, next: "enabled" as const,
    requestId: "auth-order", consumeNonce: "consume-order",
  };
  await governance.transition({
    ...base, payload: { next: "enabled", workerId: "worker-01", expected: "registered" },
  });
  assert.equal(invoked, true);
  invoked = false;
  const unsafe = { workerId: "worker-01", expected: "registered", next: "enabled" };
  Object.defineProperty(unsafe, "next", { enumerable: true, get() { getterInvoked = true; return "enabled"; } });
  await assert.rejects(() => governance.transition({ ...base, payload: unsafe }), /worker_authorization_payload_mismatch/);
  assert.equal(getterInvoked, false);
  assert.equal(invoked, false);
});


test("worker enqueue payload matching canonicalizes key order and rejects accessors safely", async () => {
  let invoked = false;
  let getterInvoked = false;
  const governance = new AeeWorkerGovernance({ async authorize() { return {} as never; } } as never, {
    async transition() {}, async enqueue() { invoked = true; return { ok: true }; },
  });
  const reorderedTask = {
    deadlineAt: task.deadlineAt, createdAt: task.createdAt, payload: { target: "fixture" },
    risk: "read_only", requiredCapabilities: ["aee:security_audit"], type: "security_scan", id: "task-1",
  };
  await governance.enqueue({
    actorId: "operator-1", action: "worker_task_enqueue", resourceId: task.id,
    payload: { maxAttempts: 3, task: reorderedTask }, nonce: "enqueue-order",
    idempotencyKey: "enqueue-order", task, requestId: "auth-enqueue-order", consumeNonce: "consume-enqueue-order",
  });
  assert.equal(invoked, true);
  invoked = false;
  const unsafeTask = { ...task };
  Object.defineProperty(unsafeTask, "type", { enumerable: true, get() { getterInvoked = true; return "security_scan"; } });
  await assert.rejects(() => governance.enqueue({
    actorId: "operator-1", action: "worker_task_enqueue", resourceId: task.id,
    payload: { task: unsafeTask, maxAttempts: 3 }, nonce: "enqueue-accessor",
    idempotencyKey: "enqueue-accessor", task, requestId: "auth-enqueue-accessor", consumeNonce: "consume-enqueue-accessor",
  }), /worker_authorization_payload_mismatch/);
  assert.equal(getterInvoked, false);
  assert.equal(invoked, false);
});
