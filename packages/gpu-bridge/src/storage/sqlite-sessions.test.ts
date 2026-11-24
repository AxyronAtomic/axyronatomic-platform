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
