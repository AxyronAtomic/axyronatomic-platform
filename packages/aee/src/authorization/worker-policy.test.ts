import test from "node:test";
import assert from "node:assert/strict";
import { resolveActionPolicy } from "./policy.ts";

test("worker lifecycle and dispatch actions require two human approvals and a worker-scoped grant", () => {
  for (const action of ["worker_register", "worker_enable", "worker_suspend", "worker_retire", "worker_task_enqueue", "worker_dispatch"]) {
    const policy = resolveActionPolicy("atomic_core", action);
    assert.ok(policy, `missing policy for ${action}`);
    assert.equal(policy.risk, "sensitive");
    assert.equal(policy.resourceType, "aee_worker");
    assert.equal(policy.approvalsRequired, 2);
    assert.equal(policy.permission, "aee:atomic_core:sensitive");
  }
});

test("unknown worker actions remain denied by the policy resolver", () => {
  assert.equal(resolveActionPolicy("atomic_core", "worker_force_enable"), null);
});