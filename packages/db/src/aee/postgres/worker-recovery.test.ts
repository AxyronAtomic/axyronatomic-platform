import test from "node:test";
import assert from "node:assert/strict";
import { PostgresAeeWorkerRecovery } from "./worker-recovery.ts";

test("worker recovery releases expired receipts before requeueing outbox leases", async () => {
  const calls: string[] = [];
  const now = new Date("2032-01-01T00:00:00.000Z");
  const recovery = new PostgresAeeWorkerRecovery(
    { async reapExpired(value) { calls.push("receipts"); assert.equal(value, now); return 2; } },
    { async reapExpired(value) { calls.push("outbox"); assert.equal(value, now); return 3; } },
  );
  assert.deepEqual(await recovery.recoverExpired(now), {
    receiptsReleased: 2,
    outboxRequeuedOrDeadLettered: 3,
  });
  assert.deepEqual(calls, ["receipts", "outbox"]);
});

test("worker recovery stops before outbox requeue when receipt recovery fails", async () => {
  let outboxCalled = false;
  const recovery = new PostgresAeeWorkerRecovery(
    { async reapExpired() { throw new Error("receipt_store_unavailable"); } },
    { async reapExpired() { outboxCalled = true; return 0; } },
  );
  await assert.rejects(recovery.recoverExpired(), /receipt_store_unavailable/);
  assert.equal(outboxCalled, false);
});

test("worker recovery rejects invalid timestamps before touching stores", async () => {
  let called = false;
  const recovery = new PostgresAeeWorkerRecovery(
    { async reapExpired() { called = true; return 0; } },
    { async reapExpired() { called = true; return 0; } },
  );
  await assert.rejects(recovery.recoverExpired(new Date(Number.NaN)), /invalid_worker_recovery_time/);
  assert.equal(called, false);
});
