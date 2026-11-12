import test from "node:test";
import assert from "node:assert/strict";
import { AeeWorkerGovernance } from "./governance.ts";

const task = { id: "task-1", type: "security_scan", requiredCapabilities: ["aee:security_audit"] as const, risk: "read_only" as const, payload: { target: "fixture" }, createdAt: new Date("2030-01-01T00:00:00.000Z"), deadlineAt: new Date("2030-01-01T00:01:00.000Z") };

test("worker transition consumes exact durable governance scope before changing status", async () => {
  const calls: string[] = [];
  const governance = new AeeWorkerGovernance({
    async authorize(input) { calls.push(`authorize:${input.action}:${input.resource.id}`); return { executionPermitted: false } as never; },
    async consumeForAction(input) { assert.equal(input.allowConsumedReplay, true); calls.push(`consume:${input.action}:${input.resource.id}`); return { consumed: true, requestId: input.requestId, reason: "authorization_consumed" }; },
  } as never, {
    async transitionWorkerStatus() { calls.push("transition"); },
    async enqueue() { throw new Error("unexpected_enqueue"); },
    async getTask() { return null; },
  } as never);
  const payload = { workerId: "worker-01", expected: "registered", next: "enabled" };
  await governance.request({ actorId: "operator-1", action: "worker_enable", resourceId: "worker-01", payload, nonce: "request-nonce-0001", idempotencyKey: "worker-enable-0001" });
  await governance.transition({ actorId: "operator-1", action: "worker_enable", resourceId: "worker-01", payload, nonce: "request-nonce-0001", idempotencyKey: "worker-enable-0001", expected: "registered", next: "enabled", requestId: "auth-1", consumeNonce: "consume-nonce-0001" });
  assert.deepEqual(calls, ["authorize:worker_enable:worker-01", "consume:worker_enable:worker-01", "transition"]);
});

test("worker transition fails closed when durable authorization is not consumed", async () => {
  let changed = false;
  const governance = new AeeWorkerGovernance({
    async authorize() { return {} as never; },
    async consumeForAction() { return { consumed: false, requestId: "auth-2", reason: "not_approved" }; },
  } as never, {
    async transitionWorkerStatus() { changed = true; },
    async enqueue() { throw new Error("unexpected_enqueue"); },
    async getTask() { return null; },
  } as never);
  const payload = { workerId: "worker-01", expected: "registered", next: "enabled" };
  await assert.rejects(() => governance.transition({ actorId: "operator-1", action: "worker_enable", resourceId: "worker-01", payload, nonce: "request-nonce-0002", idempotencyKey: "worker-enable-0002", expected: "registered", next: "enabled", requestId: "auth-2", consumeNonce: "consume-nonce-0002" }), /worker_authorization_not_consumed/);
  assert.equal(changed, false);
});

test("worker task enqueue requires matching resource and authorization payload", async () => {
  let enqueued = false;
  const governance = new AeeWorkerGovernance({
    async authorize() { return {} as never; },
    async consumeForAction(input) { assert.equal(input.resource.id, task.id); return { consumed: true, requestId: "auth-3", reason: "authorization_consumed" }; },
  } as never, {
    async transitionWorkerStatus() {},
    async enqueue() { enqueued = true; return { task, status: "queued" }; },
    async getTask() { return null; },
  } as never);
  const payload = { task, maxAttempts: 3 };
  await governance.enqueue({ actorId: "operator-1", action: "worker_task_enqueue", resourceId: task.id, payload, nonce: "request-nonce-0003", idempotencyKey: "worker-task-0003", task, requestId: "auth-3", consumeNonce: "consume-nonce-0003" });
  assert.equal(enqueued, true);
});