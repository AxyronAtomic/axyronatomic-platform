import test from "node:test";
import assert from "node:assert/strict";
import { AeeWorkerMaintenanceRunner } from "./maintenance-runner.ts";

function harness(runOnce: () => Promise<unknown>, intervalMs = 5_000) {
  let callback: (() => void) | undefined;
  let cancelled = false;
  const runner = new AeeWorkerMaintenanceRunner({
    owner: "aee-maintenance",
    intervalMs,
    maintenance: { runOnce: async () => await runOnce() as never },
    scheduler: {
      schedule(next, interval) {
        assert.equal(interval, intervalMs);
        callback = next;
        return () => { cancelled = true; };
      },
    },
  });
  return { runner, fire: () => callback?.(), wasCancelled: () => cancelled };
}

test("runner is opt-in, idempotent on start, and cancels its schedule on stop", () => {
  let schedules = 0;
  let cancels = 0;
  const runner = new AeeWorkerMaintenanceRunner({
    owner: "aee-maintenance", intervalMs: 5_000,
    maintenance: { async runOnce() { return {} as never; } },
    scheduler: { schedule() { schedules += 1; return () => { cancels += 1; }; } },
  });
  assert.equal(runner.isStarted, false);
  runner.start();
  runner.start();
  assert.equal(schedules, 1);
  assert.equal(runner.isStarted, true);
  runner.stop();
  runner.stop();
  assert.equal(cancels, 1);
  assert.equal(runner.isStarted, false);
});

test("runner ignores overlapping ticks and resumes after the active pass", async () => {
  let release!: () => void;
  let calls = 0;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const { runner } = harness(async () => { calls += 1; await pending; return {}; });
  runner.start();
  const first = runner.tick();
  await Promise.resolve();
  await runner.tick();
  assert.equal(calls, 1);
  release();
  await first;
  await runner.tick();
  assert.equal(calls, 2);
  runner.stop();
});

test("runner reports maintenance failures and remains available for later ticks", async () => {
  let calls = 0;
  const errors: unknown[] = [];
  const runner = new AeeWorkerMaintenanceRunner({
    owner: "aee-maintenance", intervalMs: 5_000,
    maintenance: { async runOnce() { calls += 1; if (calls === 1) throw new Error("db_down"); return {} as never; } },
    scheduler: { schedule() { return () => {}; } },
    onError(error) { errors.push(error); },
  });
  runner.start();
  await runner.tick();
  await runner.tick();
  assert.equal(errors.length, 1);
  assert.equal(calls, 2);
  runner.stop();
});

test("runner rejects intervals below the one-second safety floor", () => {
  assert.throws(() => harness(async () => ({}), 999), /invalid_worker_maintenance_interval/);
});

test("stopAndWait prevents future ticks and waits for the active maintenance pass", async () => {
  let release!: () => void;
  let calls = 0;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const { runner } = harness(async () => { calls += 1; await pending; return {}; });
  runner.start();
  const active = runner.tick();
  await Promise.resolve();
  let stopped = false;
  const stopping = runner.stopAndWait().then(() => { stopped = true; });
  await Promise.resolve();
  assert.equal(stopped, false);
  await runner.tick();
  assert.equal(calls, 1);
  release();
  await active;
  await stopping;
  assert.equal(stopped, true);
  assert.equal(runner.isStarted, false);
});

test("runner can retry start after the injected scheduler fails", () => {
  let attempts = 0;
  const runner = new AeeWorkerMaintenanceRunner({
    owner: "aee-maintenance", intervalMs: 5_000,
    maintenance: { async runOnce() { return {} as never; } },
    scheduler: {
      schedule() {
        attempts += 1;
        if (attempts === 1) throw new Error("scheduler_unavailable");
        return () => {};
      },
    },
  });
  assert.throws(() => runner.start(), /scheduler_unavailable/);
  assert.equal(runner.isStarted, false);
  runner.start();
  assert.equal(runner.isStarted, true);
  runner.stop();
});
