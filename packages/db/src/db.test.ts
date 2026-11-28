import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb } from "./client.ts";
import { getAppliedSqliteMigrations, migrateSchema, sqliteMigrations } from "./migrator.ts";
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
  assert.ok(names.includes("protocol_replay_nonces"));
  assert.ok(names.includes("core_plan_entitlements"));
  assert.ok(names.includes("core_installations"));
  const replayIndexes = sqlite.prepare("select name from sqlite_master where type='index' and tbl_name='protocol_replay_nonces'").all() as {name:string}[];
  assert.ok(replayIndexes.some(i => i.name === "protocol_replay_nonce_uniq"));
  assert.ok(replayIndexes.some(i => i.name === "protocol_replay_nonce_expiry_idx"));
  sqlite.close();
});

test("upgrades an existing 0001-0006 database with replay nonce migration without losing object transfers", () => {
  const p = path.join(os.tmpdir(), "axyron-upgrade-" + randomUUID() + ".sqlite");
  try { fs.unlinkSync(p); } catch {}
  const { sqlite } = createDb(p);
  sqlite.exec("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const mark = sqlite.prepare("INSERT INTO schema_migrations(id, applied_at) VALUES (?, ?)");
  for (const migration of sqliteMigrations.filter(m => m.id !== "0007_gpu_bridge_replay_nonces")) {
    sqlite.transaction(() => { migration.up(sqlite); mark.run(migration.id, Date.now()); }).immediate();
  }
  const now = Date.now();
  sqlite.prepare("INSERT INTO worker_sessions(id, provider, label, status, readiness, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run("worker-upgrade", "onlinegpu", "upgrade-test", "registered", "prepared", now, now);
  sqlite.prepare("INSERT INTO gpu_transfer_sessions (id, worker_id, job_id, object_key, upload_id, total_bytes, expected_sha256, part_size_bytes, parts_json, status, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("transfer-existing", "worker-upgrade", "job-existing", "checkpoints/a", "upload-existing", 10, "a".repeat(64), 5242880, "[]", "uploading", new Date(now).toISOString(), new Date(now).toISOString(), new Date(now + 3600000).toISOString());
  migrateSchema(sqlite);
  const migrations = getAppliedSqliteMigrations(sqlite);
  assert.ok(migrations.includes("0006_object_storage_transfers"));
  assert.ok(migrations.includes("0007_gpu_bridge_replay_nonces"));
  assert.ok(migrations.includes("0025_gpu_transfer_lifecycle_fencing"));
  const transfer = sqlite.prepare("SELECT count(*) AS n FROM gpu_transfer_sessions WHERE id = ?").get("transfer-existing") as {n:number};
  assert.equal(transfer.n, 1);
  assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='protocol_replay_nonces'").get());
  sqlite.prepare("INSERT INTO protocol_replay_nonces(id, worker_session_id, nonce, request_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run("nonce-1", "worker-upgrade", "nonce-value", "request-1", now + 60000, now);
  assert.throws(() => sqlite.prepare("INSERT INTO protocol_replay_nonces(id, worker_session_id, nonce, request_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run("nonce-2", "worker-upgrade", "nonce-value", "request-2", now + 60000, now), /UNIQUE constraint failed/);
  sqlite.close();
  try { fs.unlinkSync(p); } catch {}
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

test("versioned migrations are recorded and idempotent", () => {
  const { sqlite } = setup();
  const first = getAppliedSqliteMigrations(sqlite);
  assert.deepEqual(first, ["0001_core", "0002_additive_columns", "0003_aee", "0004_indexes", "0005_integrity", "0006_object_storage_transfers", "0007_gpu_bridge_replay_nonces", "0008_invoice_provider_unique", "0009_aee_persistence_integrity", "0011_aee_governance", "0012_aee_evidence_provenance", "0013_aee_workers_queue", "0020_aee_orchestration", "0021_login_attempts_rate_limit_idx", "0022_gpu_job_worker_binding", "0023_gpu_job_worker_attempts", "0024_gpu_job_worker_claim_token", "0025_gpu_transfer_lifecycle_fencing", "0026_core_licensing"]);
  migrateSchema(sqlite);
  assert.deepEqual(getAppliedSqliteMigrations(sqlite), first);
  sqlite.close();
});

test("migrated data persists across a database reopen", () => {
  const p = path.join(os.tmpdir(), `axyron-persist-${randomUUID()}.sqlite`);
  try { fs.unlinkSync(p); } catch {}
  const first = createDb(p);
  migrateSchema(first.sqlite);
  const userId = randomUUID();
  const now = new Date();
  first.db.insert(users).values({ id: userId, email: `${userId}@persist.test`, passwordHash: "x", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  addLedger(first.db, { userId, type: "grant_purchase", source: "purchase", amount: 42, idempotencyKey: `persist:${userId}` });
  first.sqlite.close();

  const second = createDb(p);
  migrateSchema(second.sqlite);
  assert.equal(getBalance(second.db, userId), 42);
  assert.equal(getAppliedSqliteMigrations(second.sqlite).length, sqliteMigrations.length);
  second.sqlite.close();
  try { fs.unlinkSync(p); } catch {}
});

test("foreign keys are enforced on SQLite", () => {
  const { sqlite } = setup();
  assert.throws(
    () => sqlite.prepare("insert into sessions(id,user_id,token_hash,expires_at,created_at) values(?,?,?,?,?)").run(randomUUID(), "missing-user", randomUUID(), Date.now(), Date.now()),
    /FOREIGN KEY constraint failed/,
  );
  sqlite.close();
});

test("ledger triggers reject invalid rows and keep the ledger append-only", () => {
  const { sqlite, userId } = setup();
  const now = Date.now();
  assert.throws(
    () => sqlite.prepare("insert into credit_ledger(id,user_id,type,source,amount,created_at) values(?,?,?,?,?,?)").run(randomUUID(), userId, "grant_purchase", "purchase", -1, now),
    /credit_ledger_integrity_violation/,
  );
  assert.throws(
    () => sqlite.prepare("insert into credit_ledger(id,user_id,type,source,amount,created_at) values(?,?,?,?,?,?)").run(randomUUID(), userId, "bogus", "purchase", 1, now),
    /credit_ledger_integrity_violation/,
  );
  const id = randomUUID();
  sqlite.prepare("insert into credit_ledger(id,user_id,type,source,amount,created_at) values(?,?,?,?,?,?)").run(id, userId, "grant_purchase", "purchase", 5, now);
  assert.throws(() => sqlite.prepare("update credit_ledger set amount=9 where id=?").run(id), /credit_ledger_is_append_only/);
  assert.throws(() => sqlite.prepare("delete from credit_ledger where id=?").run(id), /credit_ledger_is_append_only/);
  sqlite.close();
});

test("gpu job triggers reject unknown lifecycle states", () => {
  const { sqlite, userId } = setup();
  assert.throws(
    () => sqlite.prepare("insert into gpu_jobs(id,user_id,status,estimated_cost_credits,reserved_credits,request_json,created_at,updated_at) values(?,?,?,?,?,?,?,?)").run(randomUUID(), userId, "bogus", 1, 1, "{}", Date.now(), Date.now()),
    /gpu_jobs_integrity_violation/,
  );
  sqlite.close();
});

test("SQLite addLedger blocks reservation lifecycle bypass", () => {
  const { db, sqlite, userId } = setup();
  for (const type of ["reserve", "consume", "release"] as const) {
    assert.throws(() => addLedger(db, { userId, type, source: "system", amount: 1 }), /use_sqlite_reservation_lifecycle/);
  }
  assert.equal(getBalance(db, userId), 0);
  sqlite.close();
});

test("idempotency conflicts roll back without partial writes", () => {
  const { db, sqlite, userId } = setup();
  addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 50, idempotencyKey: "inv:conflict" });
  assert.throws(
    () => addLedger(db, { userId, type: "grant_purchase", source: "purchase", amount: 60, idempotencyKey: "inv:conflict" }),
    /idempotency_key_conflict/,
  );
  assert.equal(getBalance(db, userId), 50);
  const rows = sqlite.prepare("select count(*) as n from credit_ledger where user_id=?").get(userId) as { n: number };
  assert.equal(rows.n, 1);
  sqlite.close();
});
