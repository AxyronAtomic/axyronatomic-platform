import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users, workerSessions } from "@axyron/db";
import { coordinateAction, ensureCoreState, getSummary, setCoreMode } from "./core/atomic-core.ts";
import { listMemory, putMemory } from "./memory/memory.ts";
import { inspectGpuBridgeBoundary } from "./integration/gpu-bridge-boundary.ts";

function setup() {
  const p = `/tmp/opencode/axyron-aee-${randomUUID()}.sqlite`;
  try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p); migrateSchema(sqlite);
  const adminId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: adminId, email: `a${adminId}@test.local`, passwordHash: "x", role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, adminId };
}

test("AEE core state initializes and summary is local/honest", () => {
  const { db, sqlite } = setup();
  const core = ensureCoreState(db);
  assert.equal(core.mode, "guarded");
  const summary = getSummary(db);
  assert.equal(summary.realSideEffects, false);
  assert.match(summary.statusLabel, /NO VALIDADO EN SERVICIO REAL/);
  sqlite.close();
});

test("AEE blocks real side effects and records decisions", () => {
  const { db, sqlite, adminId } = setup();
  const r = coordinateAction(db, { engine: "training", action: "real_training", payload: { real: true }, requestedBy: adminId });
  assert.equal(r.ok, false);
  assert.ok(r.decisions.some(d => d.gate === "safety" && d.result === "block"));
  sqlite.close();
});

test("AEE simulates local safe coordination", () => {
  const { db, sqlite, adminId } = setup();
  setCoreMode(db, adminId, "advisory");
  const r = coordinateAction(db, { engine: "atomic_core", action: "status_snapshot", payload: {}, requestedBy: adminId });
  assert.equal(r.ok, true);
  assert.equal(r.status, "simulated_local");
  sqlite.close();
});

test("AEE memory stores versioned local items", () => {
  const { db, sqlite, adminId } = setup();
  const a = putMemory(db, adminId, { namespace: "n", kind: "k", key: "same", content: { v: 1 } });
  const b = putMemory(db, adminId, { namespace: "n", kind: "k", key: "same", content: { v: 2 } });
  assert.equal(a.version, 1); assert.equal(b.version, 2);
  const listed = listMemory(db, { namespace: "n", key: "same" });
  assert.equal(listed.realExternalIndex, false);
  assert.ok(listed.items.length >= 2);
  sqlite.close();
});

test("AEE GPU Bridge boundary is read-only and does not execute training", () => {
  const { db, sqlite, adminId } = setup();
  setCoreMode(db, adminId, "advisory");
  const r = coordinateAction(db, { engine: "training", action: "inspect_gpu_bridge", payload: {}, requestedBy: adminId });
  assert.equal(r.ok, true);
  assert.equal((r.integration as any).boundary, "read_only_integration");
  assert.equal((r.integration as any).executesTraining, false);
  sqlite.close();
});

test("AEE GPU Bridge inspection redacts worker token hashes", () => {
  const { db, sqlite } = setup();
  const now = new Date();
  const tokenHash = "sensitive-worker-token-hash";
  db.insert(workerSessions).values({
    id: randomUUID(),
    provider: "colab",
    label: "boundary-test-worker",
    status: "registered",
    readiness: "prepared",
    tokenHash,
    createdAt: now,
    updatedAt: now,
  }).run();

  const result = inspectGpuBridgeBoundary(db);
  assert.equal(result.workers.length, 1);
  assert.equal(result.workers[0].label, "boundary-test-worker");
  assert.equal("tokenHash" in result.workers[0], false);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(tokenHash));
  sqlite.close();
});
