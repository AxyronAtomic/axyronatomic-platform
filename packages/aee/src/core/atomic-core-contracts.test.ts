import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users, createSqliteAeeUnitOfWorkFactory } from "@axyron/db";
import { coordinateAction, ensureCoreState, getSummary, setCoreMode } from "./atomic-core-contracts.ts";

function setup() {
  const dbPath = path.join(os.tmpdir(), `axyron-aee-core-contract-${randomUUID()}.sqlite`);
  const { db, sqlite } = createDb(dbPath);
  migrateSchema(sqlite);
  const actor = randomUUID();
  const now = new Date();
  db.insert(users).values({
    id: actor, email: `${actor}@test.local`, passwordHash: "test",
    role: "admin", termsAcceptedAt: now, createdAt: now, updatedAt: now,
  }).run();
  const factory = createSqliteAeeUnitOfWorkFactory(sqlite);
  return {
    actor, factory, sqlite, dbPath,
    async close() {
      await factory.close();
      sqlite.close();
      try { fs.unlinkSync(dbPath); } catch {}
    },
  };
}

test("contract-backed core initializes and returns persisted summary", async () => {
  const env = setup();
  try {
    const core = await ensureCoreState(env.factory);
    assert.equal(core.id, "axyron-aee-core");
    assert.equal(core.mode, "guarded");

    const summary = await getSummary(env.factory);
    assert.equal(summary.realSideEffects, false);
    assert.equal(summary.core.id, core.id);
    assert.ok(summary.events.some((event) => event.kind === "core.initialized"));
  } finally {
    await env.close();
  }
});

test("contract-backed core records policy, run, event and audit atomically", async () => {
  const env = setup();
  try {
    await setCoreMode(env.factory, env.actor, "advisory");
    const result = await coordinateAction(env.factory, {
      engine: "training",
      action: "real_training",
      payload: { real: true },
      requestedBy: env.actor,
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, "blocked");

    const summary = await getSummary(env.factory);
    assert.ok(summary.runs.some((run) => run.id === result.runId && run.status === "blocked"));
    assert.ok(summary.decisions.some((decision) => decision.subjectId === result.runId && decision.result === "block"));
    assert.ok(summary.events.some((event) => event.entityId === result.runId));
    const audit = env.sqlite.prepare("SELECT count(*) AS n FROM audit_log WHERE action = ? AND target_id = ?").get("aee.core.coordinate_action", result.runId) as { n: number };
    assert.equal(audit.n, 1);
  } finally {
    await env.close();
  }
});
