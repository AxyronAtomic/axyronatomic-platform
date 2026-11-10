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

test("PostgreSQL nonce: same request retry remains accepted", async () => {
  const { pool } = fakePool(async (sql) => {
    if (sql.includes("INSERT INTO protocol_replay_nonces")) return { rowCount: 0, rows: [] };
    if (sql.includes("SELECT request_id, expires_at")) {
      return { rowCount: 1, rows: [{ request_id: "same-request", expires_at: new Date(Date.now() + 60_000) }] };
    }
    return { rowCount: 0, rows: [] };
  });
  assert.equal(await consumePgProtocolNonce(pool, "worker-session", "nonce-12345678", "same-request"), true);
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
