import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { AeeWorkerCapability, AeeWorkerDefinition } from "@axyron/aee-contracts";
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


test("scheduler snapshots its catalog and rejects duplicate worker identities", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-scheduler-catalog-"));
  const db = new Database(path.join(dir, "scheduler.sqlite"));
  try {
    migrateSchema(db);
    const original = AEE_WORKERS[0]!;
    const supplied: Omit<AeeWorkerDefinition, "capabilities"> & {
      capabilities: AeeWorkerCapability[];
    } = {
      ...original,
      capabilities: [...original.capabilities],
      prohibited: [...original.prohibited],
    };
    const scheduler = new AeeWorkerScheduler(createSqliteAeeWorkerQueue(db), [supplied]);
    supplied.name = "mutated after construction";
    supplied.capabilities.push("aee:read");
    scheduler.installCatalog(new Date("2030-01-01T00:00:00.000Z"));
    const stored = db.prepare("SELECT definition_json FROM aee_workers WHERE id=?")
      .get(original.id) as { definition_json: string };
    const definition = JSON.parse(stored.definition_json) as { name: string; capabilities: string[] };
    assert.equal(definition.name, original.name);
    assert.deepEqual(definition.capabilities, original.capabilities);
    assert.throws(
      () => new AeeWorkerScheduler(createSqliteAeeWorkerQueue(db), [original, original]),
      /invalid_or_duplicate_worker_id/,
    );
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scheduler catalog rejects accessor-backed worker definitions without invoking them", () => {
  let invoked = false;
  const hostile = Object.defineProperties({}, {
    id: { enumerable: true, get() { invoked = true; return "hostile"; } },
    name: { enumerable: true, value: "hostile" },
    team: { enumerable: true, value: "security" },
    specialty: { enumerable: true, value: "test" },
    capabilities: { enumerable: true, value: ["aee:read"] },
    risk: { enumerable: true, value: "read_only" },
    prohibited: { enumerable: true, value: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"] },
  });
  const fakeQueue = {} as import("@axyron/db").SqliteAeeWorkerQueue;
  assert.throws(
    () => new AeeWorkerScheduler(fakeQueue, [hostile as never]),
    /invalid_worker_catalog/,
  );
  assert.equal(invoked, false);
});

test("scheduler catalog rejects unknown teams, risks, capabilities and altered prohibitions", () => {
  const valid = AEE_WORKERS[0]!;
  const fakeQueue = {} as import("@axyron/db").SqliteAeeWorkerQueue;
  const invalidDefinitions = [
    { ...valid, team: "unknown_team" },
    { ...valid, risk: "unrestricted" },
    { ...valid, capabilities: ["aee:root"] },
    { ...valid, prohibited: ["infra:mutate"] },
  ];
  for (const definition of invalidDefinitions) {
    assert.throws(
      () => new AeeWorkerScheduler(fakeQueue, [definition as never]),
      /invalid_worker_catalog/,
    );
  }
});

test("scheduler catalog enforces bounded worker identity fields", () => {
  const valid = AEE_WORKERS[0]!;
  const fakeQueue = {} as import("@axyron/db").SqliteAeeWorkerQueue;
  const invalidDefinitions = [
    { ...valid, id: "w".repeat(121) },
    { ...valid, name: "n".repeat(161) },
    { ...valid, specialty: "s".repeat(501) },
  ];
  for (const definition of invalidDefinitions) {
    assert.throws(
      () => new AeeWorkerScheduler(fakeQueue, [definition as never]),
      /invalid_or_duplicate_worker_id|invalid_worker_catalog/,
    );
  }
});

test("scheduler catalog requires the baseline read capability", () => {
  const valid = AEE_WORKERS[0]!;
  const fakeQueue = {} as import("@axyron/db").SqliteAeeWorkerQueue;
  const withoutRead = {
    ...valid,
    capabilities: valid.capabilities.filter((capability) => capability !== "aee:read"),
  };
  assert.throws(
    () => new AeeWorkerScheduler(fakeQueue, [withoutRead as never]),
    /invalid_worker_catalog/,
  );
});

test("scheduler catalog rejects worker self-approval capability", () => {
  const valid = AEE_WORKERS[0]!;
  const fakeQueue = {} as import("@axyron/db").SqliteAeeWorkerQueue;
  const selfApproving = {
    ...valid,
    capabilities: [...valid.capabilities, "aee:governance:approve"],
  };
  assert.throws(
    () => new AeeWorkerScheduler(fakeQueue, [selfApproving as never]),
    /worker_self_approval_capability_forbidden/,
  );
});
