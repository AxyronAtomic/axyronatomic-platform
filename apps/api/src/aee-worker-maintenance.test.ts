import test from "node:test";
import assert from "node:assert/strict";
import { createApiAeeWorkerMaintenanceRunner, syncApiAeeWorkerCatalog } from "./lib/aee-worker-maintenance.ts";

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

test("API catalog sync persists all workers as registered without enabling them", async () => {
  const writes: unknown[][] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values?: unknown[]) {
          if (sql.startsWith("INSERT INTO aee_workers")) writes.push(values ?? []);
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
  };
  const count = await syncApiAeeWorkerCatalog(pool as never);
  assert.equal(count, 30);
  assert.equal(writes.length, 30);
  assert.ok(writes.every((values) => values[3] === "registered"));
});
