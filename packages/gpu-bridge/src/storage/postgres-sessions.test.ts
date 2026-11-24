import test from "node:test";
import assert from "node:assert/strict";
import type { TransferSession } from "./transfers.ts";
import { PostgresTransferSessionRepository, type TransferSqlExecutor } from "./postgres-sessions.ts";

type Row = Record<string, unknown>;
class FakePg implements TransferSqlExecutor {
  rows = new Map<string, Row>();
  async query<T = Record<string, unknown>>(sql: string, values: unknown[] = []): Promise<{ rows: T[]; rowCount?: number }> {
    if (sql.includes("INSERT INTO gpu_transfer_sessions")) {
      const [id, worker_id, job_id, object_key, upload_id, total_bytes, expected_sha256, part_size_bytes, parts, status, operation, operation_owner, operation_expires_at, created_at, updated_at, expires_at] = values as unknown[];
      if (this.rows.has(String(id))) throw new Error("duplicate");
      this.rows.set(String(id), { id, worker_id, job_id, object_key, upload_id, total_bytes, expected_sha256, part_size_bytes, parts_json: JSON.parse(String(parts)), status, operation, operation_owner, operation_expires_at, created_at, updated_at, expires_at });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE gpu_transfer_sessions SET operation")) {
      const [id, worker, job, operation, owner, now, leaseMs] = values as [string,string,string,string,string,string,number];
      const row = this.rows.get(id);
      if (!row || row.worker_id !== worker || row.job_id !== job || row.status !== "uploading" ||
          (row.operation && new Date(String(row.operation_expires_at)).getTime() > new Date(now).getTime()) ||
          new Date(String(row.expires_at)).getTime() <= new Date(now).getTime()) return { rows: [], rowCount: 0 };
      row.operation = operation; row.operation_owner = owner; row.operation_expires_at = new Date(new Date(now).getTime()+leaseMs).toISOString(); row.updated_at = now;
      return { rows: [row as T], rowCount: 1 };
    }
    if (sql.includes("SET operation = NULL, operation_owner = NULL, operation_expires_at = NULL")) {
      const [id, worker, job, now, expectedOperation] = values as [string,string,string,string,string];
      const row = this.rows.get(id);
      if (!row || row.worker_id !== worker || row.job_id !== job || row.status !== "uploading" ||
          row.operation !== expectedOperation || new Date(String(row.operation_expires_at)).getTime() > new Date(now).getTime()) {
        return { rows: [], rowCount: 0 };
      }
      row.operation = null; row.operation_owner = null; row.operation_expires_at = null; row.updated_at = now;
      return { rows: [row as T], rowCount: 1 };
    }
    if (sql.includes("UPDATE gpu_transfer_sessions SET") && sql.includes("jsonb_array_elements")) {
      const [id, worker, job, partNumber, updatedAt, partJson] = values as unknown[];
      const row = this.rows.get(String(id));
      if (!row || row.worker_id !== worker || row.job_id !== job || row.status !== "uploading") return { rows: [], rowCount: 0 };
      const parts = row.parts_json as Array<{partNumber:number}>;
      const next = [...parts.filter(p => p.partNumber !== Number(partNumber)), JSON.parse(String(partJson))];
      next.sort((a,b) => a.partNumber-b.partNumber); row.parts_json = next; row.updated_at = updatedAt;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("UPDATE gpu_transfer_sessions")) {
      const [id, parts, status, updated_at, worker_id, job_id] = values as unknown[];
      const row = this.rows.get(String(id));
      const operationOwner = values[6] as string | null | undefined;
      if (!row || row.worker_id !== worker_id || row.job_id !== job_id || row.status !== "uploading" ||
          !["completed", "aborted"].includes(String(status)) ||
          (operationOwner != null && row.operation_owner !== operationOwner)) return { rows: [], rowCount: 0 };
      row.parts_json = JSON.parse(String(parts)); row.status = status; row.operation = null; row.operation_owner = null; row.operation_expires_at = null; row.updated_at = updated_at;
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes("SELECT") && sql.includes("WHERE id = $1")) {
      const row = this.rows.get(String(values[0]));
      return { rows: row ? [row as T] : [], rowCount: row ? 1 : 0 };
    }
    if (sql.includes("SELECT") && sql.includes("expires_at <= $1")) {
      const [before, worker, job, limit] = values as [string, string, string, number];
      const rows = [...this.rows.values()]
        .filter(r => r.status === "uploading" && r.worker_id === worker && r.job_id === job && new Date(String(r.expires_at)).getTime() <= new Date(before).getTime())
        .sort((a,b) => String(a.expires_at).localeCompare(String(b.expires_at)))
        .slice(0, limit) as T[];
      return { rows, rowCount: rows.length };
    }
    throw new Error("unexpected_sql");
  }
}
const session: TransferSession = {
  id: "transfer-1", workerId: "worker-1", jobId: "job-1", objectKey: "jobs/job-1/model.bin",
  uploadId: "provider-upload-1", totalBytes: 8_000_000, expectedSha256: "a".repeat(64),
  partSizeBytes: 5_242_880, parts: [{ partNumber: 1, sha256: "b".repeat(64), bytes: 5_242_880 }],
  status: "uploading", createdAt: "2026-11-10T10:00:00.000Z",
  updatedAt: "2026-11-10T10:00:00.000Z", expiresAt: "2026-11-11T10:00:00.000Z",
};
test("PostgreSQL transfer repository persists and restores session state", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create(session);
  assert.deepEqual(await repo.get(session.id), session);
  const updated = { ...session, status: "completed" as const, updatedAt: "2026-11-10T11:00:00.000Z" };
  await repo.update(updated);
  assert.deepEqual(await repo.get(session.id), updated);
});
test("PostgreSQL transfer repository scopes expired cleanup to worker and job", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create({ ...session, expiresAt: "2026-11-10T09:00:00.000Z" });
  await repo.create({ ...session, id: "transfer-2", workerId: "worker-other", expiresAt: "2026-11-10T09:00:00.000Z" });
  const expired = await repo.listExpired("2026-11-10T10:00:00.000Z", "worker-1", "job-1", 10);
  assert.deepEqual(expired.map(v => v.id), ["transfer-1"]);
});
test("PostgreSQL transfer repository rejects updates for a mismatched owner", async () => {
  const repo = new PostgresTransferSessionRepository(new FakePg());
  await assert.rejects(repo.update({ ...session, workerId: "other-worker" }), /transfer_session_not_found/);
});

test("PostgreSQL repository atomically merges concurrently uploaded part records", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create({ ...session, parts: [] });
  await Promise.all([
    repo.recordPart({ id: session.id, workerId: session.workerId, jobId: session.jobId,
      part: { partNumber: 2, sha256: "c".repeat(64), bytes: 10 }, updatedAt: session.updatedAt }),
    repo.recordPart({ id: session.id, workerId: session.workerId, jobId: session.jobId,
      part: { partNumber: 1, sha256: "b".repeat(64), bytes: 10 }, updatedAt: session.updatedAt }),
  ]);
  assert.deepEqual((await repo.get(session.id))?.parts.map(p => p.partNumber), [1, 2]);
});

test("PostgreSQL repository rejects terminal writes from a different operation owner", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create({ ...session, parts: [] });
  const claimed = await repo.claimOperation({
    id: session.id, workerId: session.workerId, jobId: session.jobId,
    operation: "complete", now: session.updatedAt, leaseMs: 60000, owner: "owner-1",
  });
  await assert.rejects(
    repo.update({ ...claimed!, status: "completed", operationOwner: "owner-2" }),
    /transfer_session_not_found/,
  );
  assert.equal((await repo.get(session.id))?.status, "uploading");
});
 
test("PostgreSQL repository prevents terminal transfer sessions from being reopened", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create({ ...session, status: "uploading" });
  await repo.update({ ...session, status: "completed" });
  await assert.rejects(repo.update({ ...session, status: "uploading" }), /transfer_session_not_found/);
  assert.equal((await repo.get(session.id))?.status, "completed");
});


test("PostgreSQL repository fences completion/cleanup operations", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create({ ...session, parts: [] });
  const claimed = await repo.claimOperation({ id: session.id, workerId: session.workerId, jobId: session.jobId, operation: "complete", now: session.updatedAt, leaseMs: 60000, owner: "owner-1" });
  assert.equal(claimed?.operation, "complete");
  assert.equal(claimed?.operationOwner, "owner-1");
  const blocked = await repo.claimOperation({ id: session.id, workerId: session.workerId, jobId: session.jobId, operation: "cleanup", now: session.updatedAt, leaseMs: 60000, owner: "owner-2" });
  assert.equal(blocked, null);
  await repo.update({ ...claimed!, status: "completed", operationOwner: "owner-1" });
  assert.equal((await repo.get(session.id))?.status, "completed");
});

test("PostgreSQL repository reclaims only expired fenced operations", async () => {
  const db = new FakePg();
  const repo = new PostgresTransferSessionRepository(db);
  await repo.create({ ...session, parts: [], expiresAt: "2026-11-11T10:00:00.000Z" });
  const claimed = await repo.claimOperation({
    id: session.id, workerId: session.workerId, jobId: session.jobId,
    operation: "complete", now: "2026-11-10T10:00:00.000Z", leaseMs: 60000, owner: "owner-1",
  });
  assert.equal(claimed?.operation, "complete");
  const blocked = await repo.reclaimExpiredOperation!({
    id: session.id, workerId: session.workerId, jobId: session.jobId,
    now: "2026-11-10T10:00:30.000Z", expectedOperation: "complete",
  });
  assert.equal(blocked, null);
  const reclaimed = await repo.reclaimExpiredOperation!({
    id: session.id, workerId: session.workerId, jobId: session.jobId,
    now: "2026-11-10T10:01:00.000Z", expectedOperation: "complete",
  });
  assert.equal(reclaimed?.operation, undefined);
  assert.equal(reclaimed?.operationOwner, undefined);
});
