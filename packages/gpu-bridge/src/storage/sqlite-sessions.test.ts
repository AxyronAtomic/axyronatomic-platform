import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, getSqlite, migrateSchema } from "@axyron/db";
import { SqliteTransferSessionRepository } from "./sqlite-sessions.ts";

const session = (id = "transfer-1") => ({
  id, workerId: "worker-1", jobId: "job-1", objectKey: "checkpoints/model.bin",
  uploadId: "upload-1", totalBytes: 10, expectedSha256: "a".repeat(64),
  partSizeBytes: 5_242_880, parts: [], status: "uploading" as const,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2099-01-01T00:00:00.000Z",
});

test("SQLite transfer repository persists sessions and atomically replaces parts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "axyron-transfer-"));
  const dbPath = join(dir, "test.sqlite");
  const state = createDb(dbPath);
  try {
    migrateSchema(state.sqlite);
    const repo = new SqliteTransferSessionRepository(getSqlite(state.db)!);
    await repo.create(session());

    await Promise.all([
      repo.recordPart({ id: "transfer-1", workerId: "worker-1", jobId: "job-1", part: { partNumber: 1, sha256: "b".repeat(64), bytes: 5_242_880 }, updatedAt: "2026-01-01T00:01:00.000Z" }),
      repo.recordPart({ id: "transfer-1", workerId: "worker-1", jobId: "job-1", part: { partNumber: 2, sha256: "c".repeat(64), bytes: 10 }, updatedAt: "2026-01-01T00:02:00.000Z" }),
    ]);

    const saved = await repo.get("transfer-1");
    assert.ok(saved);
    assert.deepEqual(saved.parts.map(p => p.partNumber), [1, 2]);
    assert.equal(saved.parts.length, 2);

    await assert.rejects(
      repo.recordPart({ id: "transfer-1", workerId: "worker-1", jobId: "job-1", part: { partNumber: 1, sha256: "d".repeat(64), bytes: 5_242_880 }, updatedAt: "2100-01-01T00:00:00.000Z" }),
      /transfer_session_not_found_or_not_uploading/,
    );

    await repo.update({ ...saved, status: "completed", updatedAt: "2026-01-01T00:03:00.000Z" });
    await assert.rejects(repo.update({ ...saved, status: "uploading" }), /transfer_session_not_found/);
  } finally {
    state.sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test("SQLite transfer repository fences completion and cleanup claims", async () => {
  const dir = mkdtempSync(join(tmpdir(), "axyron-transfer-fence-"));
  const dbPath = join(dir, "test.sqlite");
  const state = createDb(dbPath);
  try {
    migrateSchema(state.sqlite);
    const repo = new SqliteTransferSessionRepository(getSqlite(state.db)!);
    await repo.create(session());
    const claimed = await repo.claimOperation!({
      id: "transfer-1", workerId: "worker-1", jobId: "job-1",
      operation: "complete", now: "2026-01-01T00:00:00.000Z", leaseMs: 60_000, owner: "owner-1",
    });
    assert.equal(claimed?.operation, "complete");
    assert.equal(claimed?.operationOwner, "owner-1");
    const blocked = await repo.claimOperation!({
      id: "transfer-1", workerId: "worker-1", jobId: "job-1",
      operation: "cleanup", now: "2026-01-01T00:00:10.000Z", leaseMs: 60_000, owner: "owner-2",
    });
    assert.equal(blocked, null);
    await repo.update({ ...claimed!, status: "completed", operationOwner: "owner-1", updatedAt: "2026-01-01T00:01:00.000Z" });
    assert.equal((await repo.get("transfer-1"))?.status, "completed");
  } finally {
    state.sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite repository reclaims only expired fenced operations", async () => {
  const dir = mkdtempSync(join(tmpdir(), "axyron-transfer-reclaim-"));
  const dbPath = join(dir, "test.sqlite");
  const state = createDb(dbPath);
  try {
    migrateSchema(state.sqlite);
    const repo = new SqliteTransferSessionRepository(getSqlite(state.db)!);
    await repo.create(session());
    const claimed = await repo.claimOperation!({
      id: "transfer-1", workerId: "worker-1", jobId: "job-1",
      operation: "cleanup", now: "2026-01-01T00:00:00.000Z", leaseMs: 60_000, owner: "owner-1",
    });
    assert.equal(claimed?.operation, "cleanup");
    const blocked = await repo.reclaimExpiredOperation!({
      id: "transfer-1", workerId: "worker-1", jobId: "job-1",
      now: "2026-01-01T00:00:30.000Z", expectedOperation: "cleanup",
    });
    assert.equal(blocked, null);
    const reclaimed = await repo.reclaimExpiredOperation!({
      id: "transfer-1", workerId: "worker-1", jobId: "job-1",
      now: "2026-01-01T00:01:00.000Z", expectedOperation: "cleanup",
    });
    assert.equal(reclaimed?.operation, undefined);
    assert.equal(reclaimed?.operationOwner, undefined);
  } finally {
    state.sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
