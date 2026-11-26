import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateAeeWorkerAssignment,
  type AeeWorkerDefinition,
  type AeeWorkerTask,
} from "../src/workers.ts";

const worker: AeeWorkerDefinition = {
  id: "worker-test",
  name: "Test worker",
  team: "security",
  specialty: "security review",
  capabilities: ["aee:read", "aee:security_audit"],
  risk: "read_only",
  prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
};
const now = new Date("2026-11-12T12:00:00.000Z");
const task: AeeWorkerTask = {
  id: "task-1",
  type: "security_review",
  requiredCapabilities: ["aee:security_audit"],
  risk: "read_only",
  payload: {},
  createdAt: now,
  deadlineAt: new Date("2026-11-12T13:00:00.000Z"),
};
const leaseExpiresAt = new Date("2026-11-12T12:15:00.000Z");

test("allows enabled worker when capability, risk and lease are within bounds", () => {
  assert.deepEqual(evaluateAeeWorkerAssignment({ worker, status: "enabled", task, now, leaseExpiresAt }), {
    allowed: true, reason: "capabilities_satisfied", workerId: "worker-test",
  });
});

test("rejects a worker that is not enabled", () => {
  assert.deepEqual(evaluateAeeWorkerAssignment({ worker, status: "registered", task, now, leaseExpiresAt }), {
    allowed: false, reason: "worker_not_enabled",
  });
});

test("rejects missing capabilities", () => {
  const restricted = { ...task, requiredCapabilities: ["aee:code_review" as const] };
  assert.deepEqual(evaluateAeeWorkerAssignment({ worker, status: "enabled", task: restricted, now, leaseExpiresAt }), {
    allowed: false, reason: "missing_capability",
  });
});

test("rejects risk escalation", () => {
  const elevated = { ...task, risk: "controlled_write" as const };
  assert.deepEqual(evaluateAeeWorkerAssignment({ worker, status: "enabled", task: elevated, now, leaseExpiresAt }), {
    allowed: false, reason: "risk_escalation",
  });
});

test("fails closed on an unknown runtime task risk", () => {
  const malformed = { ...task, risk: "unreviewed" } as unknown as AeeWorkerTask;
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker, status: "enabled", task: malformed, now, leaseExpiresAt,
  }), { allowed: false, reason: "risk_escalation" });
});

test("fails closed on malformed runtime capability collections", () => {
  const malformed = { ...task, requiredCapabilities: null } as unknown as AeeWorkerTask;
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker, status: "enabled", task: malformed, now, leaseExpiresAt,
  }), { allowed: false, reason: "missing_capability" });
});

test("fails closed on sparse runtime capability arrays", () => {
  const sparse = new Array(1) as unknown as AeeWorkerTask["requiredCapabilities"];
  const malformed = { ...task, requiredCapabilities: sparse };
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker, status: "enabled", task: malformed, now, leaseExpiresAt,
  }), { allowed: false, reason: "missing_capability" });
});

test("fails closed when a runtime worker has no identity", () => {
  const malformed = { ...worker, id: "" } as AeeWorkerDefinition;
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker: malformed, status: "enabled", task, now, leaseExpiresAt,
  }), { allowed: false, reason: "missing_capability" });
});

test("fails closed instead of throwing on missing runtime worker or task", () => {
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker: null as unknown as AeeWorkerDefinition,
    status: "enabled", task, now, leaseExpiresAt,
  }), { allowed: false, reason: "missing_capability" });
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker, status: "enabled", task: null as unknown as AeeWorkerTask, now, leaseExpiresAt,
  }), { allowed: false, reason: "missing_capability" });
});

test("rejects expired or over-deadline leases", () => {
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker, status: "enabled", task, now, leaseExpiresAt: now,
  }), { allowed: false, reason: "invalid_lease" });
  assert.deepEqual(evaluateAeeWorkerAssignment({
    worker, status: "enabled", task, now, leaseExpiresAt: new Date("2026-11-12T13:01:00.000Z"),
  }), { allowed: false, reason: "invalid_lease" });
});
