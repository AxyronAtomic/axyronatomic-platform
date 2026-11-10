import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb } from "./client.ts";
import { migrateSchema } from "./migrator.ts";
import { creditLedger, gpuJobs, users } from "./schema.ts";
import { addLedger, getBalance, markInferenceJobQueued, releaseInference, reserveCredits, settleInference } from "./ledger.ts";
import { eq } from "drizzle-orm";

function setup() {
  const p = `/tmp/opencode/axyron-test-${randomUUID()}.sqlite`;
  try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p);
  migrateSchema(sqlite);
  const userId = randomUUID();
  const now = new Date();
  db.insert(users).values({ id: userId, email: `${userId}@test.local`, passwordHash: "x", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  return { db, sqlite, userId };
}
function seedJob(db: any, userId: string, id: string, reservedCredits: number, status = "reserved") {
  const now = new Date();
  db.insert(gpuJobs).values({ id, userId, status, provider: "dry-run", estimatedCostCredits: reservedCredits, reservedCredits, consumedCredits: null, requestJson: "{}", createdAt: now, updatedAt: now }).run();
}

test("migrates schema", () => {
  const { sqlite } = setup();
  const tables = sqlite.prepare("select name from sqlite_master where type='table'").all() as {name:string}[];
  const names = tables.map(t=>t.name);
  assert.ok(names.includes("credit_ledger"));
  assert.ok(names.includes("gpu_jobs"));
  sqlite.close();
});

test("ledger grant/reserve/settle partial", () => {
  const { db, sqlite, userId } = setup();
  seedJob(db, userId, "job1", 30, "running");
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 100 });
  reserveCredits(db, userId, 30, "job1");
  assert.equal(getBalance(db, userId), 70);
  settleInference(db, userId, "job1", 20, 30, { providerStatus: "completed" });
  assert.equal(getBalance(db, userId), 80);
  const job = db.select().from(gpuJobs).get();
  assert.equal(job?.status, "succeeded");
  assert.equal(job?.consumedCredits, 20);
  sqlite.close();
});

test("settle/release are idempotent and do not double-charge", () => {
  const { db, sqlite, userId } = setup();
  seedJob(db, userId, "job1b", 30, "running");
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 100 });
  reserveCredits(db, userId, 30, "job1b");
  settleInference(db, userId, "job1b", 10, 30);
  settleInference(db, userId, "job1b", 10, 30);
  assert.equal(getBalance(db, userId), 90);
  releaseInference(db, userId, "job1b", 30, "failed", "late");
  assert.equal(getBalance(db, userId), 90);
  sqlite.close();
});

test("ledger rejects unsafe integer credit amounts", () => {
  const { db, sqlite, userId } = setup();
  assert.throws(
    () => addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: Number.MAX_SAFE_INTEGER + 1 }),
    /amount_must_be_non_negative_safe_integer/,
  );
  assert.equal(getBalance(db, userId), 0);
  assert.throws(() => reserveCredits(db, userId, Number.MAX_SAFE_INTEGER + 1, "unsafe-job"), /invalid_amount/);
  sqlite.close();
});

test("ledger rolls back grants that overflow the safe balance range", () => {
  const { db, sqlite, userId } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: Number.MAX_SAFE_INTEGER });
  assert.equal(getBalance(db, userId), Number.MAX_SAFE_INTEGER);
  assert.throws(
    () => addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 1 }),
    /ledger_balance_exceeds_safe_integer/,
  );
  assert.equal(getBalance(db, userId), Number.MAX_SAFE_INTEGER);
  sqlite.close();
});

test("idempotent ledger ops", () => {
  const { db, sqlite, userId } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 50, idempotencyKey: "inv:1" });
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 50, idempotencyKey: "inv:1" });
  assert.equal(getBalance(db, userId), 50);
  sqlite.close();
});

test("prevents insufficient reserve", () => {
  const { db, sqlite, userId } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 5 });
  assert.throws(() => reserveCredits(db, userId, 10, "job2"));
  sqlite.close();
});

test("release on failure restores reserved", () => {
  const { db, sqlite, userId } = setup();
  seedJob(db, userId, "job3", 6, "queued");
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10 });
  reserveCredits(db, userId, 6, "job3");
  releaseInference(db, userId, "job3", 6, "failed", "x");
  assert.equal(getBalance(db, userId), 10);
  releaseInference(db, userId, "job3", 6, "failed", "x");
  assert.equal(getBalance(db, userId), 10);
  sqlite.close();
});

test("releaseInference rejects nonexistent job", () => {
  const { db, sqlite, userId } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10 });
  assert.throws(() => releaseInference(db, userId, "missing-job", 6, "failed", "x"), /job_not_found/);
  assert.equal(getBalance(db, userId), 10);
  sqlite.close();
});

test("reserveCredits is idempotent, conflict-safe, and concurrent-safe on SQLite", async () => {
  const p = path.join(os.tmpdir(), `axyron-ledger-${randomUUID()}.sqlite`);
  try { fs.unlinkSync(p); } catch {}
  const { db, sqlite } = createDb(p);
  migrateSchema(sqlite);
  const userId = randomUUID(); const now = new Date();
  db.insert(users).values({ id: userId, email: `${userId}@test.local`, passwordHash: "x", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  db.insert(gpuJobs).values({ id: "jobc", userId, status: "reserved", estimatedCostCredits: 6, reservedCredits: 6, requestJson: "{}", createdAt: now, updatedAt: now }).run();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10 });
  const r1 = reserveCredits(db, userId, 6, "jobc");
  const r2 = reserveCredits(db, userId, 6, "jobc");
  assert.equal(r1.deduped, false);
  assert.equal(r2.deduped, true);
  assert.equal(getBalance(db, userId), 4);
  assert.throws(() => reserveCredits(db, userId, 5, "jobc"), /idempotency_key_conflict/);

  // Concurrent reservations against separate DB connections to same SQLite file (dev target engine).
  await Promise.all(Array.from({ length: 6 }, (_, i) => (async () => {
    const { db: d2, sqlite: s2 } = createDb(p);
    try { reserveCredits(d2, userId, 6, `jobx-${i}`); } finally { s2.close(); }
  })().catch((e) => e))).then((results) => {
    const ok = results.filter(r => !(r instanceof Error)).length;
    const errs = results.filter(r => r instanceof Error).map((r: any) => String(r.message));
    assert.equal(ok, 0, `only 4 credits left; all 6-credit reserves must fail: ${errs.join("|")}`);
    assert.ok(errs.every(m => /insufficient_credits/.test(m)));
  });

  const reserves = sqlite.prepare("select * from credit_ledger where user_id=? and type='reserve'").all(userId) as any[];
  assert.equal(reserves.length, 1);
  assert.equal(getBalance(db, userId), 4);
  sqlite.close(); try { fs.unlinkSync(p); } catch {}
});
