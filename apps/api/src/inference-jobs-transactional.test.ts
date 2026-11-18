import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createDb } from "../../../packages/db/src/client.ts";
import { migrateSchema } from "../../../packages/db/src/migrator.ts";
import { conversations, creditLedger, gpuJobs, messages, users } from "@axyron/db";
import { addLedger, getBalance, reserveCredits } from "../../../packages/db/src/ledger.ts";
import { syncInferenceJob, cancelInferenceJob, type Ctx } from "./lib/inference-jobs.ts";
import type { ProviderAdapter } from "@axyron/gpu-orchestrator";

function setup() {
  const p = `/tmp/opencode/axyron-tx-${randomUUID()}.sqlite`;
  try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p);
  migrateSchema(sqlite);
  const userId = randomUUID();
  const now = new Date();
  db.insert(users).values({ id: userId, email: `${userId}@tx.test`, passwordHash: "x", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  const convId = randomUUID();
  db.insert(conversations).values({ id: convId, userId, title: "t", createdAt: now }).run();
  return { db, sqlite, userId, convId, p };
}

function ctx(db: any, adapter: Partial<ProviderAdapter>): Ctx {
  return { db, orchestrator: { getAdapter: () => adapter as ProviderAdapter } as any };
}

test("sqlite sync settles confirmed success once, records artifact, and never double-charges", async () => {
  const { db, sqlite, userId, convId, p } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `g:${userId}` });
  const jobId = randomUUID(); const now = new Date();
  db.insert(gpuJobs).values({ id: jobId, userId, status: "queued", provider: "onlinegpu", providerJobId: "pj1", estimatedCostCredits: 4, reservedCredits: 4, requestJson: JSON.stringify({ conversationId: convId }), createdAt: now, updatedAt: now }).run();
  reserveCredits(db, userId, 4, jobId);
  assert.equal(getBalance(db, userId), 6);
  const c = ctx(db, { getStatus: async () => ({ status: "COMPLETED", output: { text: "resultado real" } }) });
  const r1 = await syncInferenceJob(c, jobId, userId);
  assert.equal(r1.ok, true);
  assert.equal(getBalance(db, userId), 6);
  const j1 = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get()!;
  assert.equal(j1.status, "succeeded");
  assert.equal(j1.consumedCredits, 4);
  assert.ok(j1.resultJson && JSON.parse(j1.resultJson).text === "resultado real");
  const msgs1 = db.select().from(messages).where(eq(messages.conversationId, convId)).all();
  assert.equal(msgs1.length, 1);
  assert.equal(msgs1[0].role, "assistant");
  assert.equal(msgs1[0].content, "resultado real");
  assert.equal(msgs1[0].gpuJobId, jobId);
  const r2 = await syncInferenceJob(c, jobId, userId);
  assert.equal(r2.ok, true);
  assert.equal(getBalance(db, userId), 6, "re-sync must not double-charge");
  const msgs2 = db.select().from(messages).where(eq(messages.conversationId, convId)).all();
  assert.equal(msgs2.length, 1, "re-sync must not duplicate assistant artifact");
  const consumed = db.select().from(creditLedger).where(eq(creditLedger.userId, userId)).all().filter((r: any) => r.type === "consume");
  assert.equal(consumed.length, 1);
  sqlite.close(); try { fs.unlinkSync(p); } catch {}
});

test("sqlite sync releases reservation on provider failure/cancel and is idempotent", async () => {
  const { db, sqlite, userId, convId, p } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `g2:${userId}` });
  const jobId = randomUUID(); const now = new Date();
  db.insert(gpuJobs).values({ id: jobId, userId, status: "running", provider: "onlinegpu", providerJobId: "pj2", estimatedCostCredits: 5, reservedCredits: 5, requestJson: JSON.stringify({ conversationId: convId }), createdAt: now, updatedAt: now }).run();
  reserveCredits(db, userId, 5, jobId);
  assert.equal(getBalance(db, userId), 5);
  const c = ctx(db, { getStatus: async () => ({ status: "FAILED", error: "boom" }) });
  const r1 = await syncInferenceJob(c, jobId, userId);
  assert.equal(r1.ok, true);
  assert.equal(getBalance(db, userId), 10);
  const j = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get()!;
  assert.equal(j.status, "failed");
  const r2 = await syncInferenceJob(c, jobId, userId);
  assert.equal(r2.ok, true);
  assert.equal(getBalance(db, userId), 10, "terminal re-sync must not change credits");
  sqlite.close(); try { fs.unlinkSync(p); } catch {}
});

test("sqlite cancel is idempotent and never charges", async () => {
  const { db, sqlite, userId, convId, p } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `g3:${userId}` });
  const jobId = randomUUID(); const now = new Date();
  db.insert(gpuJobs).values({ id: jobId, userId, status: "queued", provider: "onlinegpu", providerJobId: "pj3", estimatedCostCredits: 3, reservedCredits: 3, requestJson: JSON.stringify({ conversationId: convId }), createdAt: now, updatedAt: now }).run();
  reserveCredits(db, userId, 3, jobId);
  const c = ctx(db, { cancel: async () => {}, getStatus: async () => ({ status: "CANCELED" }) });
  const r1 = await cancelInferenceJob(c, jobId, userId);
  assert.equal(r1.ok, true);
  assert.equal(getBalance(db, userId), 10);
  const r2 = await cancelInferenceJob(c, jobId, userId);
  assert.equal(r2.ok, true);
  assert.equal(getBalance(db, userId), 10);
  sqlite.close(); try { fs.unlinkSync(p); } catch {}
});

test("sqlite sync does not settle when provider claims success without extractable result", async () => {
  const { db, sqlite, userId, convId, p } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10, idempotencyKey: `g4:${userId}` });
  const jobId = randomUUID(); const now = new Date();
  db.insert(gpuJobs).values({ id: jobId, userId, status: "queued", provider: "onlinegpu", providerJobId: "pj4", estimatedCostCredits: 4, reservedCredits: 4, requestJson: JSON.stringify({ conversationId: convId }), createdAt: now, updatedAt: now }).run();
  reserveCredits(db, userId, 4, jobId);
  for (const output of [{ not_text: true }, {}, null, ""]) {
    const c = ctx(db, { getStatus: async () => ({ status: "COMPLETED", output }) });
    const r = await syncInferenceJob(c, jobId, userId);
    assert.equal(r.ok, true);
    assert.equal((r.body as any).sync, "succeeded_no_extractable_result");
  }
  assert.equal(getBalance(db, userId), 6, "credits remain reserved, not settled");
  const j = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get()!;
  assert.equal(j.status, "queued");
  assert.equal(j.settledAt, null);
  assert.equal(db.select().from(messages).where(eq(messages.conversationId, convId)).all().length, 0);
  sqlite.close(); try { fs.unlinkSync(p); } catch {}
});
