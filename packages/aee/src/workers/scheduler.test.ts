import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { migrateSchema, createSqliteAeeWorkerQueue } from "@axyron/db";
import { AEE_WORKERS } from "./registry.ts";
import { AeeWorkerScheduler } from "./scheduler.ts";

test("durable scheduler installs all workers and coordinates a persisted task", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-scheduler-"));
  const db = new Database(path.join(dir, "scheduler.sqlite"));
  try {
    migrateSchema(db);
    const scheduler = new AeeWorkerScheduler(createSqliteAeeWorkerQueue(db));
    scheduler.installCatalog(new Date("2030-01-01T00:00:00.000Z"));
    assert.equal(AEE_WORKERS.length, 30);
    scheduler.enableWorker("worker-06", new Date("2030-01-01T00:00:01.000Z"));
    scheduler.submit({
      id: "scheduler-task-1", type: "security_scan",
      requiredCapabilities: ["aee:security_audit"], risk: "read_only",
      payload: { target: "fixture" },
      createdAt: new Date("2030-01-01T00:00:02.000Z"),
      deadlineAt: new Date("2030-01-01T01:00:00.000Z"),
    });
    const assignment = scheduler.claimNext(
      "worker-06", new Date("2030-01-01T00:00:03.000Z"), 5_000,
    );
    assert.ok(assignment);
    scheduler.complete(
      "scheduler-task-1", assignment, { findingCount: 0 },
      new Date("2030-01-01T00:00:04.000Z"),
    );
    assert.equal(scheduler.getTask("scheduler-task-1")?.status, "completed");
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
