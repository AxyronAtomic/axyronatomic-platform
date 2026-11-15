import test from "node:test";
import assert from "node:assert/strict";
import type { AeeWorkerCapability, AeeWorkerDefinition } from "@axyron/aee-contracts";
import { AEE_WORKERS } from "./registry.ts";
import { AeeWorkerRuntime } from "./runtime.ts";

const workerId = "worker-26";
const worker = AEE_WORKERS.find((entry) => entry.id === workerId)!;
const start = new Date("2030-01-01T00:00:00.000Z");
type MutableWorkerDefinition = Omit<AeeWorkerDefinition, "capabilities" | "prohibited"> & {
  capabilities: AeeWorkerCapability[];
  prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"];
};
function makeTask(id: string): {
  id: string;
  type: string;
  requiredCapabilities: AeeWorkerCapability[];
  risk: "read_only";
  payload: { input: string };
  createdAt: Date;
  deadlineAt: Date;
} {
  return {
    id, type: "unit_task", requiredCapabilities: ["aee:security_audit"],
    risk: "read_only", payload: { input: "safe" },
    // Each task owns independent date objects so mutations in one test cannot
    // leak into later task fixtures.
    createdAt: new Date(start), deadlineAt: new Date(start.getTime() + 3_600_000),
  };
}
function runtime(maxAttempts = 2) {
  const instance = new AeeWorkerRuntime([worker], { maxAttempts, defaultLeaseMs: 1_000 });
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async () => ({ ok: true }));
  instance.setWorkerStatus(workerId, "enabled");
  return instance;
}

test("worker runtime queues and leases a task only to an enabled capable worker", () => {
  const instance = runtime();
  instance.enqueue(makeTask("task-a"));
  const assignment = instance.claim({ workerId, now: start });
  assert.equal(assignment?.taskId, "task-a");
  assert.equal(instance.getTask("task-a")?.status, "leased");
  assert.equal(instance.claim({ workerId, now: start }), null);
});

test("expired lease is requeued and stale fencing token cannot complete it", () => {
  const instance = runtime();
  instance.enqueue(makeTask("task-b"));
  const first = instance.claim({ workerId, now: start, leaseMs: 100 })!;
  const afterExpiry = new Date(start.getTime() + 101);
  assert.equal(instance.reapExpired(afterExpiry), 1);
  const second = instance.claim({ workerId, now: afterExpiry, leaseMs: 100 })!;
  assert.ok(second.fencingToken > first.fencingToken);
  assert.throws(
    () => instance.complete("task-b", first, afterExpiry, { ok: true }),
    /stale_or_invalid_worker_lease/,
  );
  instance.complete("task-b", second, new Date(afterExpiry.getTime() + 1), { ok: true });
  assert.equal(instance.getTask("task-b")?.status, "completed");
});

test("failed tasks enter dead letter after the configured attempt limit", () => {
  const instance = runtime(1);
  instance.enqueue(makeTask("task-c"));
  const assignment = instance.claim({ workerId, now: start })!;
  instance.fail("task-c", assignment, new Date(start.getTime() + 1), "handler failed");
  assert.equal(instance.getTask("task-c")?.status, "dead_letter");
});

test("registered workers cannot claim until explicitly enabled", () => {
  const instance = new AeeWorkerRuntime([worker]);
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async () => ({ ok: true }));
  instance.enqueue(makeTask("task-d"));
  assert.equal(instance.claim({ workerId, now: start }), null);
});
test("expired lease past task deadline is dead-lettered instead of requeued", () => {
  const instance = runtime(3);
  const task = makeTask("task-deadline-reap");
  task.deadlineAt = new Date(start.getTime() + 500);
  instance.enqueue(task);
  const assignment = instance.claim({ workerId, now: start, leaseMs: 100 });
  assert.ok(assignment);
  assert.equal(instance.reapExpired(new Date(start.getTime() + 501)), 1);
  const record = instance.getTask("task-deadline-reap");
  assert.equal(record?.status, "dead_letter");
  assert.equal(record?.lastError, "task_deadline_expired");
  assert.equal(record?.assignment, null);
});

test("runtime isolates queued payloads from caller and handler mutation", async () => {
  const instance = new AeeWorkerRuntime([worker], { defaultLeaseMs: 10_000 });
  const nested = { safe: true };
  const task = { ...makeTask("task-payload-isolation"), payload: { nested } };
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async (received) => {
    (received.payload.nested as { safe: boolean }).safe = false;
    return { ok: true };
  });
  instance.setWorkerStatus(workerId, "enabled");
  instance.enqueue(task);
  nested.safe = false;
  const assignment = instance.claim({ workerId, now: start })!;
  const result = await instance.execute("task-payload-isolation", assignment, start);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(instance.getTask("task-payload-isolation")?.task.payload, {
    nested: { safe: true },
  });
});

test("runtime rejects non-JSON payload values before persisting a task", () => {
  const instance = runtime();
  const task = { ...makeTask("task-invalid-payload"), payload: { unsafe: new Date() } };
  assert.throws(() => instance.enqueue(task), /invalid_task_payload/);
  assert.equal(instance.getTask("task-invalid-payload"), null);
});

test("runtime rejects invalid handler results without completing the lease", async () => {
  const instance = new AeeWorkerRuntime([worker], { defaultLeaseMs: 10_000 });
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async () => ({ timestamp: new Date() }));
  instance.setWorkerStatus(workerId, "enabled");
  instance.enqueue(makeTask("task-invalid-result"));
  const assignment = instance.claim({ workerId, now: start })!;
  await assert.rejects(
    instance.execute("task-invalid-result", assignment, start),
    /invalid_worker_handler_result/,
  );
  assert.equal(instance.getTask("task-invalid-result")?.status, "leased");
  assert.ok(instance.getTask("task-invalid-result")?.assignment);
});

test("runtime rejects arrays with custom prototypes, accessors, holes, or extra properties", () => {
  const instance = runtime();
  const customPrototype = Object.assign([], { 0: "unsafe" });
  Object.setPrototypeOf(customPrototype, { inherited: true });
  const accessor: unknown[] = [];
  Object.defineProperty(accessor, "0", { enumerable: true, get: () => "unsafe" });
  accessor.length = 1;
  const sparse = new Array(1);
  const extra = Object.assign(["safe"], { unexpected: true });
  for (const [index, payload] of [customPrototype, accessor, sparse, extra].entries()) {
    const task = { ...makeTask("task-invalid-array-" + index), payload: { value: payload } };
    assert.throws(() => instance.enqueue(task), /invalid_task_payload/);
    assert.equal(instance.getTask(task.id), null);
  }
});

test("runtime enforces payload byte and nesting limits", () => {
  const instance = runtime();
  const oversized = { value: "x".repeat(256 * 1024) };
  const tooDeep: Record<string, unknown> = {};
  let cursor = tooDeep;
  for (let index = 0; index < 18; index += 1) {
    const next: Record<string, unknown> = {};
    cursor.next = next;
    cursor = next;
  }
  assert.throws(() => instance.enqueue({ ...makeTask("task-oversized"), payload: oversized }), /invalid_task_payload/);
  assert.throws(() => instance.enqueue({ ...makeTask("task-too-deep"), payload: tooDeep }), /invalid_task_payload/);
  assert.equal(instance.getTask("task-oversized"), null);
  assert.equal(instance.getTask("task-too-deep"), null);
});

test("async handler cannot complete after its lease expires", async () => {
  let currentTime = new Date(start);
  let releaseHandler!: (value: Readonly<Record<string, unknown>>) => void;
  const handlerResult = new Promise<Readonly<Record<string, unknown>>>((resolve) => {
    releaseHandler = resolve;
  });
  const instance = new AeeWorkerRuntime([worker], {
    defaultLeaseMs: 100,
    clock: () => new Date(currentTime),
  });
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async () => handlerResult);
  instance.setWorkerStatus(workerId, "enabled");
  instance.enqueue(makeTask("task-handler-lease-expiry"));
  const assignment = instance.claim({ workerId, now: start, leaseMs: 100 })!;
  const execution = instance.execute("task-handler-lease-expiry", assignment, start);
  currentTime = new Date(start.getTime() + 101);
  releaseHandler({ ok: true });
  await assert.rejects(execution, /stale_or_invalid_worker_lease/);
  assert.equal(instance.getTask("task-handler-lease-expiry")?.status, "leased");
});

test("worker handlers are bound to one registered worker identity", () => {
  const secondWorker = AEE_WORKERS.find((entry) => entry.id === "worker-07")!;
  const instance = new AeeWorkerRuntime([worker, secondWorker]);
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async () => ({ owner: workerId }));
  instance.setWorkerStatus(workerId, "enabled");
  instance.setWorkerStatus(secondWorker.id, "enabled");
  instance.enqueue(makeTask("task-worker-bound-handler"));
  assert.equal(instance.claim({ workerId: secondWorker.id, now: start }), null);
  assert.equal(instance.claim({ workerId, now: start })?.taskId, "task-worker-bound-handler");
  assert.throws(
    () => instance.registerHandler("worker-unknown", "unit_task", "aee:security_audit", async () => ({})),
    /worker_not_found/,
  );
});

test("handler registration requires a capability owned by the worker", () => {
  const instance = new AeeWorkerRuntime([worker]);
  assert.throws(
    () => instance.registerHandler(workerId, "unit_task", "aee:gpu:provision", async () => ({})),
    /invalid_worker_handler_contract/,
  );
  assert.throws(
    () => instance.registerHandler(workerId, "unit_task", "unknown:capability", async () => ({})),
    /invalid_worker_handler_contract/,
  );
});

test("task cannot be claimed when it omits its handler capability", () => {
  const instance = runtime();
  const task = { ...makeTask("task-missing-handler-capability"), requiredCapabilities: ["aee:read"] as const };
  instance.enqueue(task);
  assert.equal(instance.claim({ workerId, now: start }), null);
  assert.equal(instance.getTask(task.id)?.status, "queued");
});


test("runtime rejects duplicate worker identifiers", () => {
  assert.throws(() => new AeeWorkerRuntime([worker, { ...worker }]), /duplicate_worker_id/);
});

test("runtime snapshots worker definitions and their permission arrays", () => {
  const supplied: MutableWorkerDefinition = {
    ...worker,
    capabilities: [...worker.capabilities],
    prohibited: [...worker.prohibited],
  };
  const instance = new AeeWorkerRuntime([supplied]);
  supplied.capabilities.splice(0, supplied.capabilities.length, "aee:read");
  supplied.prohibited.splice(0, supplied.prohibited.length);
  instance.registerHandler(workerId, "unit_task", "aee:security_audit", async () => ({ ok: true }));
  instance.setWorkerStatus(workerId, "enabled");
  instance.enqueue(makeTask("task-definition-snapshot"));
  assert.equal(instance.claim({ workerId, now: start })?.taskId, "task-definition-snapshot");
});

test("runtime rejects unknown and duplicate worker capabilities", () => {
  const unknown = { ...worker, capabilities: ["aee:read", "aee:unknown"] };
  const duplicate = { ...worker, capabilities: ["aee:read", "aee:read"] };
  assert.throws(() => new AeeWorkerRuntime([unknown as never]), /invalid_worker_definition|invalid_worker_capabilities/);
  assert.throws(() => new AeeWorkerRuntime([duplicate as never]), /invalid_worker_capabilities/);
});

test("runtime rejects workers with governance self-approval capability", () => {
  const selfApproving = {
    ...worker,
    capabilities: [...worker.capabilities, "aee:governance:approve"],
  };
  assert.throws(
    () => new AeeWorkerRuntime([selfApproving as never]),
    /worker_self_approval_capability_forbidden/,
  );
});

test("runtime rejects definitions that weaken mandatory prohibitions", () => {
  const weakened = { ...worker, prohibited: ["infra:mutate"] };
  assert.throws(() => new AeeWorkerRuntime([weakened as never]), /invalid_worker_definition/);
});


test("runtime rejects unknown worker teams and extra definition fields", () => {
  const invalidTeam = { ...worker, team: "unregistered_team" };
  const extraField = { ...worker, unexpected: true };
  assert.throws(() => new AeeWorkerRuntime([invalidTeam as never]), /invalid_worker_definition/);
  assert.throws(() => new AeeWorkerRuntime([extraField as never]), /invalid_worker_definition/);
});

test("runtime requires the exact mandatory prohibition set", () => {
  const reordered = { ...worker, prohibited: [...worker.prohibited].reverse() };
  const extra = { ...worker, prohibited: [...worker.prohibited, "aee:admin"] };
  assert.throws(() => new AeeWorkerRuntime([reordered as never]), /invalid_worker_definition/);
  assert.throws(() => new AeeWorkerRuntime([extra as never]), /invalid_worker_definition/);
});


test("worker status transitions prevent reactivation after retirement", () => {
  const instance = runtime();
  assert.throws(
    () => instance.setWorkerStatus(workerId, "registered"),
    /invalid_worker_status_transition/,
  );
  instance.setWorkerStatus(workerId, "suspended");
  instance.setWorkerStatus(workerId, "enabled");
  instance.setWorkerStatus(workerId, "retired");
  assert.throws(
    () => instance.setWorkerStatus(workerId, "enabled"),
    /invalid_worker_status_transition/,
  );
  assert.throws(
    () => instance.setWorkerStatus(workerId, "suspended"),
    /invalid_worker_status_transition/,
  );
  assert.equal(instance.claim({ workerId, now: start }), null);
});

test("runtime rejects malformed lease assignments without leaking type errors", () => {
  const instance = runtime();
  instance.enqueue(makeTask("task-malformed-lease"));
  const assignment = instance.claim({ workerId, now: start })!;
  const malformed = { ...assignment, leaseExpiresAt: undefined };
  assert.throws(
    () => instance.complete("task-malformed-lease", malformed as never, start, { ok: true }),
    /stale_or_invalid_worker_lease/,
  );
  assert.throws(
    () => instance.complete("task-malformed-lease", null as never, start, { ok: true }),
    /stale_or_invalid_worker_lease/,
  );
});


test("task capabilities reject sparse, accessor, duplicate, and extended arrays", () => {
  const instance = runtime();
  const sparse = new Array(1);
  const accessor = ["aee:security_audit"];
  Object.defineProperty(accessor, "0", {
    enumerable: true,
    configurable: true,
    get: () => "aee:security_audit",
  });
  const duplicate = ["aee:security_audit", "aee:security_audit"];
  const extra = Object.assign(["aee:security_audit"], { unexpected: true });
  const customPrototype = ["aee:security_audit"];
  Object.setPrototypeOf(customPrototype, { inherited: true });
  for (const [index, capabilities] of [sparse, accessor, duplicate, extra, customPrototype].entries()) {
    const task = { ...makeTask("task-invalid-capabilities-" + index), requiredCapabilities: capabilities };
    assert.throws(() => instance.enqueue(task as never), /invalid_task_capabilities/);
    assert.equal(instance.getTask(task.id), null);
  }
});

test("setting the current worker status is idempotent", () => {
  const instance = new AeeWorkerRuntime([worker]);
  instance.setWorkerStatus(workerId, "registered");
  instance.setWorkerStatus(workerId, "enabled");
  instance.setWorkerStatus(workerId, "enabled");
  assert.equal(instance.claim({ workerId, now: start }), null);
  assert.throws(
    () => instance.setWorkerStatus(workerId, "registered"),
    /invalid_worker_status_transition/,
  );
});


test("enqueue snapshots task descriptors without invoking accessors", () => {
  const instance = runtime();
  let getterCalls = 0;
  const accessorTask = { ...makeTask("task-accessor") };
  Object.defineProperty(accessorTask, "id", {
    enumerable: true,
    configurable: true,
    get: () => { getterCalls += 1; return "task-accessor"; },
  });
  assert.throws(() => instance.enqueue(accessorTask as never), /invalid_task/);
  assert.equal(getterCalls, 0);
  assert.equal(instance.getTask("task-accessor"), null);
});

test("enqueue rejects task objects with custom prototypes, symbols, and extra fields", () => {
  const instance = runtime();
  const customPrototype = { ...makeTask("task-custom-prototype") };
  Object.setPrototypeOf(customPrototype, { inherited: true });
  const symbolTask = { ...makeTask("task-symbol") };
  Object.defineProperty(symbolTask, Symbol("hidden"), { value: true });
  const extraField = { ...makeTask("task-extra-field"), unexpected: true };
  for (const task of [customPrototype, symbolTask, extraField]) {
    assert.throws(() => instance.enqueue(task as never), /invalid_task/);
    assert.equal(instance.getTask(task.id), null);
  }
});

test("enqueue stores a detached snapshot of task fields and dates", () => {
  const instance = runtime();
  const task = makeTask("task-detached-snapshot");
  const accepted = instance.enqueue(task);
  task.payload.input = "mutated";
  task.requiredCapabilities[0] = "aee:read";
  task.createdAt.setUTCFullYear(2040);
  task.deadlineAt.setUTCFullYear(2041);
  assert.deepEqual(accepted.task.payload, { input: "safe" });
  assert.deepEqual(accepted.task.requiredCapabilities, ["aee:security_audit"]);
  assert.equal(accepted.task.createdAt.toISOString(), "2030-01-01T00:00:00.000Z");
  assert.equal(accepted.task.deadlineAt.toISOString(), "2030-01-01T01:00:00.000Z");
});

test("enqueue rejects invalid Date instances without invoking overridden methods", () => {
  const instance = runtime();
  const task = makeTask("task-invalid-date");
  let getterCalls = 0;
  const invalid = new Date(Number.NaN);
  Object.defineProperty(invalid, "getTime", {
    value: () => { getterCalls += 1; return start.getTime(); },
  });
  task.createdAt = invalid;
  assert.throws(() => instance.enqueue(task), /invalid_task_window/);
  assert.equal(getterCalls, 0);
  assert.equal(instance.getTask(task.id), null);
});


test("fencing sequence exhaustion fails closed without leasing a task", () => {
  const instance = runtime();
  instance.enqueue(makeTask("task-fencing-exhausted"));
  (instance as unknown as { fencingSequence: number }).fencingSequence = Number.MAX_SAFE_INTEGER;
  assert.throws(
    () => instance.claim({ workerId, now: start }),
    /worker_fencing_sequence_exhausted/,
  );
  const record = instance.getTask("task-fencing-exhausted");
  assert.equal(record?.status, "queued");
  assert.equal(record?.attempts, 0);
  assert.equal(record?.assignment, null);
});

test("failure reporting rejects invalid reasons without changing the lease", () => {
  const instance = runtime();
  instance.enqueue(makeTask("task-invalid-failure-reason"));
  const assignment = instance.claim({ workerId, now: start })!;
  assert.throws(
    () => instance.fail("task-invalid-failure-reason", assignment, start, "" as never),
    /invalid_worker_error/,
  );
  assert.equal(instance.getTask("task-invalid-failure-reason")?.status, "leased");
  assert.equal(instance.getTask("task-invalid-failure-reason")?.assignment?.fencingToken, assignment.fencingToken);
});
