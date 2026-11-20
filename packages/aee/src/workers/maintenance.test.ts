import test from "node:test";
import assert from "node:assert/strict";
import { AeeWorkerMaintenance } from "./maintenance.ts";

test("worker maintenance recovers leases before dispatching new events", async () => {
  const calls: string[] = [];
  const now = new Date("2032-01-01T00:00:00.000Z");
  const maintenance = new AeeWorkerMaintenance(
    { async recoverExpired(value) { calls.push("recovery"); assert.equal(value, now);
      return { receiptsReleased: 2, outboxRequeuedOrDeadLettered: 1 }; } },
    { async dispatchOnce(owner, value) { calls.push("dispatch"); assert.equal(owner, "maintenance-1"); assert.equal(value, now);
      return { claimed: 1, delivered: 1, retried: 0, unhandled: 0 }; } },
    { async authorizeDispatch(owner, value) { assert.equal(owner, "maintenance-1"); assert.equal(value, now); return true; } },
  );
  assert.deepEqual(await maintenance.runOnce("maintenance-1", now), {
    recovery: { receiptsReleased: 2, outboxRequeuedOrDeadLettered: 1 },
    dispatch: { claimed: 1, delivered: 1, retried: 0, unhandled: 0 },
    dispatchAuthorized: true,
  });
  assert.deepEqual(calls, ["recovery", "dispatch"]);
});

test("worker maintenance never dispatches when recovery fails", async () => {
  let dispatched = false;
  const maintenance = new AeeWorkerMaintenance(
    { async recoverExpired() { throw new Error("recovery_unavailable"); } },
    { async dispatchOnce() { dispatched = true; return { claimed: 0, delivered: 0, retried: 0, unhandled: 0 }; } },
  );
  await assert.rejects(maintenance.runOnce("maintenance-1"), /recovery_unavailable/);
  assert.equal(dispatched, false);
});

test("worker maintenance rejects invalid owner and timestamp", async () => {
  let called = false;
  const maintenance = new AeeWorkerMaintenance(
    { async recoverExpired() { called = true; return { receiptsReleased: 0, outboxRequeuedOrDeadLettered: 0 }; } },
    { async dispatchOnce() { called = true; return { claimed: 0, delivered: 0, retried: 0, unhandled: 0 }; } },
  );
  await assert.rejects(maintenance.runOnce(" "), /invalid_worker_maintenance_owner/);
  await assert.rejects(maintenance.runOnce("maintenance-1", new Date(Number.NaN)), /invalid_worker_maintenance_time/);
  assert.equal(called, false);
});

test("worker maintenance defaults to recovery-only when governance authorization is absent", async () => {
  let dispatchCalls = 0;
  const maintenance = new AeeWorkerMaintenance(
    { async recoverExpired() { return { receiptsReleased: 0, outboxRequeuedOrDeadLettered: 0 }; } },
    { async dispatchOnce() { dispatchCalls += 1; return { claimed: 1, delivered: 1, retried: 0, unhandled: 0 }; } },
  );
  const result = await maintenance.runOnce("maintenance-1");
  assert.equal(result.dispatchAuthorized, false);
  assert.deepEqual(result.dispatch, { claimed: 0, delivered: 0, retried: 0, unhandled: 0 });
  assert.equal(dispatchCalls, 0);
});

test("worker maintenance does not dispatch when governance denies the run", async () => {
  let dispatchCalls = 0;
  const maintenance = new AeeWorkerMaintenance(
    { async recoverExpired() { return { receiptsReleased: 0, outboxRequeuedOrDeadLettered: 0 }; } },
    { async dispatchOnce() { dispatchCalls += 1; return { claimed: 1, delivered: 1, retried: 0, unhandled: 0 }; } },
    { authorizeDispatch: async () => false },
  );
  const result = await maintenance.runOnce("maintenance-1");
  assert.equal(result.dispatchAuthorized, false);
  assert.equal(dispatchCalls, 0);
});
