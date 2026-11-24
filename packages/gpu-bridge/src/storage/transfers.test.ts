import test from "node:test";
import assert from "node:assert/strict";
import type { ObjectStorageProvider, PartUpload } from "./contracts.ts";
import { ResumableObjectTransfers, type TransferSession, type TransferSessionRepository } from "./transfers.ts";

class MemoryStorage implements ObjectStorageProvider {
  objects = new Map<string, Uint8Array>();
  uploads = new Map<string, { key: string }>();
  aborted: string[] = [];
  async put(input: { key: string; bytes: Uint8Array }) { this.objects.set(input.key, input.bytes); return { key: input.key, sha256: "", bytes: input.bytes.byteLength }; }
  async get(key: string) { return this.objects.get(key) ?? null; }
  async head(key: string) { const b = this.objects.get(key); return b ? { key, bytes: b.byteLength, sha256: "" } : null; }
  async initMultipart(key: string) { const uploadId = `upload-${this.uploads.size + 1}`; this.uploads.set(uploadId, { key }); return { uploadId, key }; }
  async abortMultipart(input: { uploadId: string; key: string }) { this.aborted.push(input.uploadId); this.uploads.delete(input.uploadId); }
  async putPart(_input: { uploadId: string; key: string; part: PartUpload }): Promise<{ partNumber: number; sha256: string; bytes: number }> { throw new Error("not_used"); }
  async completeMultipart(_input: { uploadId: string; key: string; parts: Array<{ partNumber: number; sha256: string }> }): Promise<{ key: string; sha256: string; bytes: number; manifestKey: string }> { throw new Error("not_used"); }
  async getManifest() { return null; }
}

class MemoryRepo implements TransferSessionRepository {
  session: TransferSession;
  constructor(session: TransferSession) { this.session = session; }
  async create(session: TransferSession) { this.session = structuredClone(session); }
  async get(_id?: string) { return structuredClone(this.session); }
  async update(session: TransferSession) {
    if (this.session.status !== "uploading" || (this.session.operationOwner && this.session.operationOwner !== session.operationOwner)) {
      throw new Error("transfer_session_not_found");
    }
    this.session = structuredClone(session);
  }
  async recordPart() {}
  async listExpired() { return [structuredClone(this.session)]; }
  async reclaimExpiredOperation(input: { id: string; workerId: string; jobId: string; now: string; expectedOperation: "complete" | "cleanup" }) {
    if (this.session.id !== input.id || this.session.workerId !== input.workerId || this.session.jobId !== input.jobId ||
        this.session.status !== "uploading" || this.session.operation !== input.expectedOperation ||
        !this.session.operationExpiresAt || Date.parse(this.session.operationExpiresAt) > Date.parse(input.now)) return null;
    this.session.operation = undefined;
    this.session.operationOwner = undefined;
    this.session.operationExpiresAt = undefined;
    this.session.updatedAt = input.now;
    return structuredClone(this.session);
  }
}

const baseSession = (operation: "complete" | "cleanup"): TransferSession => ({
  id: "transfer-1", workerId: "worker-1", jobId: "job-1", objectKey: "jobs/job-1/model.bin",
  uploadId: "upload-1", totalBytes: 4, expectedSha256: "9f64a747e1b97f131fabb6b447296c9b6f020c7e7f8c4f6f9e3b2f7f2a7d2c1a",
  partSizeBytes: 5 * 1024 * 1024, parts: [], status: "uploading",
  createdAt: "2026-11-10T00:00:00.000Z", updatedAt: "2026-11-10T00:00:00.000Z",
  expiresAt: "2026-11-11T00:00:00.000Z",
  operation, operationOwner: "old-owner", operationExpiresAt: "2026-11-11T00:00:01.000Z",
});

test("expired completion lease is reclaimed and reconciled instead of aborted", async () => {
  const storage = new MemoryStorage();
  const bytes = new TextEncoder().encode("test");
  const { createHash } = await import("node:crypto");
  const sha = createHash("sha256").update(bytes).digest("hex");
  const session = { ...baseSession("complete"), expectedSha256: sha, totalBytes: bytes.byteLength };
  storage.objects.set(session.objectKey, bytes);
  const repo = new MemoryRepo(session);
  const service = new ResumableObjectTransfers(storage, repo, async () => true, () => new Date("2026-11-11T00:01:00.000Z"));

  const cleaned = await service.cleanupExpired({ workerId: "worker-1", jobId: "job-1", limit: 10 });

  assert.equal(cleaned, 1);
  assert.equal((await repo.get(session.id))?.status, "completed");
  assert.deepEqual(storage.aborted, []);
  assert.ok(storage.objects.has(`${session.objectKey}.receipt.json`));
});

test("expired cleanup lease is reclaimed and provider abort is persisted", async () => {
  const storage = new MemoryStorage();
  const session = baseSession("cleanup");
  const repo = new MemoryRepo(session);
  const service = new ResumableObjectTransfers(storage, repo, async () => true, () => new Date("2026-11-11T00:01:00.000Z"));

  const cleaned = await service.cleanupExpired({ workerId: "worker-1", jobId: "job-1", limit: 10 });

  assert.equal(cleaned, 1);
  assert.equal((await repo.get(session.id))?.status, "aborted");
  assert.deepEqual(storage.aborted, ["upload-1"]);
});

test("completed transfer does not trust a stale receipt over object integrity", async () => {
  const storage = new MemoryStorage();
  const objectBytes = new TextEncoder().encode("actual-object");
  const staleReceipt = {
    transferId: "transfer-1",
    workerId: "worker-1",
    jobId: "job-1",
    objectKey: "jobs/job-1/model.bin",
    sha256: "9f64a747e1b97f131fabb6b447296c9b6f020c7e7f8c4f6f9e3b2f7f2a7d2c1a",
    bytes: 4,
    completedAt: "2026-11-10T00:00:00.000Z",
  };
  const session: TransferSession = {
    ...baseSession("complete"),
    status: "completed",
    operation: undefined,
    operationOwner: undefined,
    operationExpiresAt: undefined,
    totalBytes: 4,
    expectedSha256: staleReceipt.sha256,
  };
  storage.objects.set(session.objectKey, objectBytes);
  storage.objects.set(`${session.objectKey}.receipt.json`, new TextEncoder().encode(JSON.stringify(staleReceipt)));
  const repo = new MemoryRepo(session);
  const service = new ResumableObjectTransfers(
    storage,
    repo,
    async () => true,
    () => new Date("2026-11-11T00:01:00.000Z"),
  );

  await assert.rejects(
    service.complete({ transferId: session.id, workerId: session.workerId, jobId: session.jobId }),
    /transfer_completed_receipt_missing/,
  );
});
