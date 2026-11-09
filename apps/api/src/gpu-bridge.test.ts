import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { app } from "./app.ts";
import { state } from "./lib/state.ts";
import { hashPassword, makeToken } from "./lib/auth.ts";
import { sessions, users } from "@axyron/db";

function setup() {
  state.sqlite.exec("PRAGMA foreign_keys=OFF; DELETE FROM training_checkpoints;DELETE FROM training_jobs;DELETE FROM training_experiments;DELETE FROM worker_sessions;DELETE FROM auth_tokens;DELETE FROM sessions;DELETE FROM audit_log;DELETE FROM users; PRAGMA foreign_keys=ON;");
}
function createUser(role: "admin"|"user") {
  const id = randomUUID(); const now = new Date(); const token = makeToken();
  state.db.insert(users).values({ id, email: `${role}-${id}@test.local`, passwordHash: hashPassword("12345678Aa!"), role, status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  state.db.insert(sessions).values({ id: randomUUID(), userId: id, tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt: new Date(Date.now()+3600000), createdAt: now }).run();
  return { token };
}

test("gpu bridge admin endpoints require admin and support mocked flow", async () => {
  setup();
  const admin = createUser("admin"); const user = createUser("user");
  const forbidden = await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${user.token}` } });
  assert.equal(forbidden.status, 403);
  const w = await app.request("/api/admin/gpu-bridge/workers", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ provider: "colab", label: "c1" }) });
  assert.equal(w.status, 200);
  const exp = await app.request("/api/admin/gpu-bridge/experiments", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "e1", modelConfig: { architecture: "decoder", init: "random", tokenizer: { strategy: "train_new" }, corpus: { id: "c" }, training: { objective: "causal_lm" } } }) });
  const ej = await exp.json() as any; assert.equal(ej.ok, true);
  const job = await app.request("/api/admin/gpu-bridge/jobs", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ experimentId: ej.id }) });
  assert.equal(job.status, 200);
  const sum = await app.request("/api/admin/gpu-bridge/summary", { headers: { authorization: `Bearer ${admin.token}` } });
  const sj = await sum.json() as any; assert.equal(sj.realColabValidated, false); assert.ok(sj.workers.length >= 1);
});

test("gpu bridge rejects forbidden base-weight init", async () => {
  setup(); const admin = createUser("admin");
  const res = await app.request("/api/admin/gpu-bridge/experiments", { method: "POST", headers: { authorization: `Bearer ${admin.token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "bad", modelConfig: { architecture: "decoder", init: "random", tokenizer: { strategy: "train_new" }, corpus: { id: "c" }, training: { objective: "causal_lm" }, forbiddenBaseWeights: ["Qwen/Qwen2.5-7B-Instruct"] } }) });
  assert.equal(res.status, 400);
});
