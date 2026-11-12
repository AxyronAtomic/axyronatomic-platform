import test from "node:test";
import assert from "node:assert/strict";
import { createApiAeeWorkerMaintenanceRunner } from "./lib/aee-worker-maintenance.ts";

test("API worker maintenance is disabled unless explicitly enabled", () => {
  const runner = createApiAeeWorkerMaintenanceRunner({} as never, {});
  assert.equal(runner, null);
});

test("API worker maintenance is opt-in and remains stopped until the host starts it", async () => {
  const runner = createApiAeeWorkerMaintenanceRunner(
    {} as never,
    { AEE_WORKER_MAINTENANCE_ENABLED: "true", AEE_WORKER_MAINTENANCE_INTERVAL_MS: "1000" },
  );
  assert.ok(runner);
  assert.equal(runner.isStarted, false);
  runner.start();
  assert.equal(runner.isStarted, true);
  await runner.stopAndWait();
  assert.equal(runner.isStarted, false);
});

test("API worker maintenance rejects unsafe timer intervals", () => {
  assert.throws(
    () => createApiAeeWorkerMaintenanceRunner(
      {} as never,
      { AEE_WORKER_MAINTENANCE_ENABLED: "1", AEE_WORKER_MAINTENANCE_INTERVAL_MS: "999" },
    ),
    /invalid_aee_worker_maintenance_interval/,
  );
});
