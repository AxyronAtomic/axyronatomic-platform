import test from "node:test";
import assert from "node:assert/strict";
import { createPgWorker, registerPgWorkerSession } from "./persistence/postgres-admin.ts";

test("PostgreSQL worker creation commits session and audit event together", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[] = []) {
          calls.push(sql.trim().split(/\\s+/).slice(0, 3).join(" "));
          if (sql.trim() === "BEGIN" || sql.trim() === "COMMIT" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("INSERT INTO worker_sessions")) {
            assert.equal(values[1], "colab");
            assert.equal(values[2], "worker-a");
            return { rowCount: 1, rows: [] };
          }
          if (sql.includes("INSERT INTO audit_log")) return { rowCount: 1, rows: [] };
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  const result = await createPgWorker(pool, "admin-1", { provider: "colab", label: "worker-a", capabilities: ["cuda"] });
  assert.match(result.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(calls, [
    "BEGIN",
    "INSERT INTO worker_sessions",
    "INSERT INTO audit_log",
    "COMMIT",
    "RELEASE",
  ]);
});

test("PostgreSQL worker creation rolls back if audit persistence fails", async () => {
  const calls: string[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string) {
          calls.push(sql.trim());
          if (sql.trim() === "BEGIN" || sql.trim() === "ROLLBACK") return { rowCount: null, rows: [] };
          if (sql.includes("INSERT INTO worker_sessions")) return { rowCount: 1, rows: [] };
          if (sql.includes("INSERT INTO audit_log")) throw new Error("audit_unavailable");
          throw new Error("unexpected_sql");
        },
        release() { calls.push("RELEASE"); },
      };
    },
  } as any;
  await assert.rejects(() => createPgWorker(pool, "admin-1", { provider: "colab", label: "worker-a" }), /audit_unavailable/);
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(calls.includes("RELEASE"));
});

test("PostgreSQL worker registration stores only a SHA-256 token hash and rejects missing workers", async () => {
  let params: unknown[] = [];
  const pool = {
    async connect() {
      return {
        async query(_sql: string, values: unknown[] = []) {
          params = values;
          return { rowCount: 1, rows: [] };
        },
        release() {},
      };
    },
  } as any;
  const hash = "a".repeat(64);
  const result = await registerPgWorkerSession(pool, "worker-1", { gpu: "T4" }, hash);
  assert.ok(result.expiresAt instanceof Date);
  assert.equal(params[2], hash);
  assert.notEqual(params[2], "raw-token");
  const missingPool = { async connect() { return { async query() { return { rowCount: 0, rows: [] }; }, release() {} }; } } as any;
  await assert.rejects(() => registerPgWorkerSession(missingPool, "missing", {}, hash), /worker_not_found_or_revoked/);
});
