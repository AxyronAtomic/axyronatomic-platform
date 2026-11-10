import test from "node:test";
import assert from "node:assert/strict";
import { consumePgProtocolNonce } from "./persistence/postgres-idempotency.ts";

function fakePool(handler: (sql: string, values?: unknown[]) => Promise<any>) {
  const calls: string[] = [];
  const client = {
    async query(sql: string, values?: unknown[]) {
      calls.push(sql.trim().split(/\\s+/).slice(0, 3).join(" "));
      return handler(sql, values);
    },
    release() { calls.push("RELEASE"); },
  };
  return { pool: { connect: async () => client } as any, calls };
}

test("PostgreSQL nonce: duplicate nonce owned by another request is a replay result", async () => {
  const { pool } = fakePool(async (sql) => {
    if (sql.includes("INSERT INTO protocol_replay_nonces")) return { rowCount: 0, rows: [] };
    if (sql.includes("SELECT request_id, expires_at")) {
      return { rowCount: 1, rows: [{ request_id: "original-request", expires_at: new Date(Date.now() + 60_000) }] };
    }
    return { rowCount: 0, rows: [] };
  });
  assert.equal(await consumePgProtocolNonce(pool, "worker-session", "nonce-12345678", "different-request"), false);
});

test("PostgreSQL nonce: same request retry is accepted only with reclaimed-lease proof", async () => {
  const { pool } = fakePool(async (sql) => {
    if (sql.includes("INSERT INTO protocol_replay_nonces")) return { rowCount: 0, rows: [] };
    if (sql.includes("SELECT request_id, expires_at")) {
      return { rowCount: 1, rows: [{ request_id: "same-request", expires_at: new Date(Date.now() + 60_000) }] };
    }
    return { rowCount: 0, rows: [] };
  });
  assert.equal(await consumePgProtocolNonce(pool, "worker-session", "nonce-12345678", "same-request"), false);
  assert.equal(await consumePgProtocolNonce(pool, "worker-session", "nonce-12345678", "same-request", undefined, true), true);
});

test("PostgreSQL nonce: infrastructure failure propagates instead of masquerading as replay", async () => {
  const { pool, calls } = fakePool(async (sql) => {
    if (sql.includes("DELETE FROM protocol_replay_nonces")) throw new Error("postgres_connection_lost");
    return { rowCount: 0, rows: [] };
  });
  await assert.rejects(
    () => consumePgProtocolNonce(pool, "worker-session", "nonce-12345678", "request-123456"),
    /postgres_connection_lost/,
  );
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(calls.includes("RELEASE"));
});

import { executePgIdempotentEffect } from "./persistence/postgres-idempotency.ts";

test("PostgreSQL idempotency: business effect and terminal response share one transaction", async () => {
  const statements: string[] = [];
  let effectCount = 0;
  const client = {
    async query(sql: string) {
      statements.push(sql.trim().split(/\\s+/).slice(0, 4).join(" "));
      if (sql.includes("SELECT status, owner_token, lease_expires_at")) {
        return { rowCount: 1, rows: [{ status: "processing", owner_token: "owner-current", lease_expires_at: new Date(Date.now() + 60_000) }] };
      }
      if (sql.includes("UPDATE protocol_idempotency")) return { rowCount: 1, rows: [] };
      return { rowCount: 0, rows: [] };
    },
    release() { statements.push("RELEASE"); },
  };
  const pool = { connect: async () => client } as any;
  const result = await executePgIdempotentEffect(
    pool, "worker-123", "request-123", "owner-current",
    async (tx) => { effectCount += 1; await tx.query("INSERT INTO training_checkpoints(id) VALUES('cp-1')"); return { checkpointId: "cp-1" }; },
    (value) => ({ status: 200, body: { ok: true, checkpointId: value.checkpointId } }),
  );
  assert.equal(result.committed, true);
  assert.equal(effectCount, 1);
  assert.ok(statements[0] === "BEGIN");
  assert.ok(statements.some((s) => s.startsWith("SELECT status, owner_token")));
  assert.ok(statements.some((s) => s.startsWith("UPDATE protocol_idempotency")));
  assert.ok(statements.includes("COMMIT"));
  assert.ok(statements.indexOf("COMMIT") > statements.findIndex((s) => s.startsWith("UPDATE protocol_idempotency")));
});

test("PostgreSQL idempotency: stale owner cannot execute business effect", async () => {
  let effectCount = 0;
  let rolledBack = false;
  const client = {
    async query(sql: string) {
      if (sql.includes("SELECT status, owner_token, lease_expires_at")) {
        return { rowCount: 1, rows: [{ status: "processing", owner_token: "new-owner", lease_expires_at: new Date(Date.now() + 60_000) }] };
      }
      if (sql === "ROLLBACK") rolledBack = true;
      return { rowCount: 0, rows: [] };
    },
    release() {},
  };
  const pool = { connect: async () => client } as any;
  const result = await executePgIdempotentEffect(
    pool, "worker-123", "request-123", "old-owner",
    async () => { effectCount += 1; return "should-not-run"; },
    () => ({ status: 200, body: { ok: true } }),
  );
  assert.deepEqual(result, { committed: false });
  assert.equal(effectCount, 0);
  assert.equal(rolledBack, true);
});
