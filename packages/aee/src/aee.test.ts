import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { coordinateAction, ensureCoreState, getSummary, setCoreMode } from "./core/atomic-core.ts";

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
