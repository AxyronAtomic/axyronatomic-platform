import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { createDb } from "./client.ts";
import { migrateSchema } from "./migrator.ts";
import { users } from "./schema.ts";
import { addLedger, consumeReserved, getBalance, releaseReserved, reserveCredits, settleInference, releaseInference } from "./ledger.ts";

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
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 100 });
  reserveCredits(db, userId, 30, "job1");
  assert.equal(getBalance(db, userId), 70);
  settleInference(db, userId, "job1", 20, 30);
  assert.equal(getBalance(db, userId), 80);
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
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 10 });
  reserveCredits(db, userId, 6, "job3");
  releaseInference(db, userId, "job3", 6, "failed", "x");
  assert.equal(getBalance(db, userId), 10);
  sqlite.close();
});
