import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createS3PresignedUrl } from "./presigned.ts";
import { InMemoryObjectStore } from "./objects.ts";
import type { ObjectStorageProvider } from "./contracts.ts";
import { ResumableObjectTransfers, verifyTransferReceipt, type TransferSession, type TransferSessionRepository } from "./transfers.ts";

const config = { endpoint: "https://objects.example.test", bucket: "axyron-artifacts", accessKeyId: "test-access", secretAccessKey: "test-secret", region: "us-east-1" };
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
test("presigns a single object and HTTP method with bounded expiry", () => {
  const url = new URL(createS3PresignedUrl(config, { key: "jobs/job-1/checkpoint.bin", method: "GET", expiresSeconds: 120, now: new Date("2026-11-10T12:00:00.000Z") }));
  assert.equal(url.searchParams.get("X-Amz-Expires"), "120");
  assert.equal(url.searchParams.get("X-Amz-SignedHeaders"), "host");
  assert.ok(url.searchParams.get("X-Amz-Signature"));
  assert.match(url.pathname, /axyron-artifacts\/jobs\/job-1\/checkpoint\.bin$/);
});
test("rejects invalid presign expiry and traversal", () => {
  assert.throws(() => createS3PresignedUrl(config, { key: "../private", method: "GET" }), /invalid_object_key/);
  assert.throws(() => createS3PresignedUrl(config, { key: "ok.bin", method: "PUT", expiresSeconds: 604801 }), /s3_presign_expiry_invalid/);
});
class MemorySessions implements TransferSessionRepository {
  values = new Map<string, TransferSession>();
  async create(v: TransferSession) { this.values.set(v.id, structuredClone(v)); }
  async get(id: string) { const v = this.values.get(id); return v ? structuredClone(v) : null; }
  async update(v: TransferSession) { this.values.set(v.id, structuredClone(v)); }
  async listExpired(before: string, workerId: string, jobId: string, limit: number) {
    return [...this.values.values()].filter(v => v.status === "uploading" && v.workerId === workerId && v.jobId === jobId && v.expiresAt <= before).slice(0, limit).map(v => structuredClone(v));
  }
}
function memoryMultipartStore(): ObjectStorageProvider {
  const objects = new InMemoryObjectStore();
  const uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  return {
    put: objects.put.bind(objects), get: objects.get.bind(objects), head: objects.head.bind(objects),
    async initMultipart(key) { const uploadId = "up-" + Math.random(); uploads.set(uploadId, { key, parts: new Map() }); return { uploadId, key }; },
    async abortMultipart({ uploadId }) { uploads.delete(uploadId); },
    async putPart({ uploadId, key, part }) {
      const up = uploads.get(uploadId); if (!up || up.key !== key) throw new Error("upload_not_found");
      const digest = hash(part.bytes); if (digest !== part.sha256) throw new Error("part_sha_mismatch");
      up.parts.set(part.partNumber, part.bytes); return { partNumber: part.partNumber, sha256: digest, bytes: part.bytes.byteLength };
    },
    async completeMultipart({ uploadId, key, parts }) {
      const up = uploads.get(uploadId); if (!up || up.key !== key) throw new Error("upload_not_found");
      const chunks = parts.map(p => { const b = up.parts.get(p.partNumber); if (!b) throw new Error("missing_part"); return b; });
      const total = chunks.reduce((n, b) => n + b.byteLength, 0); const all = new Uint8Array(total);
      let offset = 0; for (const b of chunks) { all.set(b, offset); offset += b.byteLength; }
      const put = await objects.put({ key, bytes: all }); uploads.delete(uploadId);
      return { ...put, manifestKey: key + ".manifest.json" };
    },
    async getManifest(key) { const b = await objects.get(key); return b ? JSON.parse(new TextDecoder().decode(b)) : null; },
  };
}
test("resumes parts, enforces worker/job isolation and verifies receipt", async () => {
  const storage = memoryMultipartStore(); const sessions = new MemorySessions();
  const service = new ResumableObjectTransfers(storage, sessions, async ({ workerId, jobId }) => workerId === "worker-1" && jobId === "job-1");
  const data = new TextEncoder().encode("resume-and-verify");
  const session = await service.start({ workerId: "worker-1", jobId: "job-1", objectKey: "jobs/job-1/file.bin", totalBytes: data.byteLength, expectedSha256: hash(data), partSizeBytes: 5 * 1024 * 1024 });
  await assert.rejects(service.resumePart({ transferId: session.id, workerId: "worker-2", jobId: "job-1", partNumber: 1, bytes: data }), /transfer_forbidden/);
  await service.resumePart({ transferId: session.id, workerId: "worker-1", jobId: "job-1", partNumber: 1, bytes: data });
  const receipt = await service.complete({ transferId: session.id, workerId: "worker-1", jobId: "job-1" });
  assert.equal(receipt.sha256, hash(data));
  const verified = await verifyTransferReceipt(storage, session.objectKey + ".receipt.json");
  assert.equal(verified.ok, true);
});

test("refuses to issue a receipt when committed object bytes differ from provider metadata", async () => {
  const base = memoryMultipartStore();
  const storage: ObjectStorageProvider = {
    ...base,
    async completeMultipart(input) {
      const completed = await base.completeMultipart(input);
      await base.put({ key: input.key, bytes: new TextEncoder().encode("tampered-after-commit") });
      return completed;
    },
  };
  const sessions = new MemorySessions();
  const service = new ResumableObjectTransfers(storage, sessions, async () => true);
  const data = new TextEncoder().encode("original-payload");
  const session = await service.start({
    workerId: "worker-verify", jobId: "job-verify", objectKey: "jobs/job-verify/file.bin",
    totalBytes: data.byteLength, expectedSha256: hash(data), partSizeBytes: 5 * 1024 * 1024,
  });
  await service.resumePart({
    transferId: session.id, workerId: "worker-verify", jobId: "job-verify",
    partNumber: 1, bytes: data,
  });
  await assert.rejects(
    service.complete({ transferId: session.id, workerId: "worker-verify", jobId: "job-verify" }),
    /transfer_committed_object_integrity_mismatch/,
  );
  assert.equal(await storage.get(session.objectKey + ".receipt.json"), null);
});

test("recovers when provider committed multipart data but completion response was lost", async () => {
  const base = memoryMultipartStore();
  const storage: ObjectStorageProvider = {
    ...base,
    async completeMultipart(input) {
      await base.completeMultipart(input);
      throw new Error("simulated_network_disconnect_after_provider_commit");
    },
  };
  const sessions = new MemorySessions();
  const service = new ResumableObjectTransfers(storage, sessions, async () => true);
  const data = new TextEncoder().encode("recover-after-lost-response");
  const session = await service.start({
    workerId: "worker-recover", jobId: "job-recover", objectKey: "jobs/job-recover/artifact.bin",
    totalBytes: data.byteLength, expectedSha256: hash(data), partSizeBytes: 5 * 1024 * 1024,
  });
  await service.resumePart({ transferId: session.id, workerId: "worker-recover", jobId: "job-recover", partNumber: 1, bytes: data });
  const receipt = await service.complete({ transferId: session.id, workerId: "worker-recover", jobId: "job-recover" });
  assert.equal(receipt.sha256, hash(data));
  assert.equal((await sessions.get(session.id))?.status, "completed");
});

test("rejects unsafe object keys and multipart plans exceeding provider part limits", async () => {
  const storage = memoryMultipartStore();
  const service = new ResumableObjectTransfers(storage, new MemorySessions(), async () => true);
  const valid = {
    workerId: "worker-limit", jobId: "job-limit", totalBytes: 1,
    expectedSha256: hash(new Uint8Array([1])), partSizeBytes: 5 * 1024 * 1024,
  };
  await assert.rejects(service.start({ ...valid, objectKey: "../escape.bin" }), /transfer_input_invalid/);
  await assert.rejects(service.start({
    ...valid, objectKey: "too-many-parts.bin",
    totalBytes: 10_001 * 5 * 1024 * 1024,
  }), /transfer_input_invalid/);
});

test("rejects object keys containing control characters or empty path segments", async () => {
  const service = new ResumableObjectTransfers(memoryMultipartStore(), new MemorySessions(), async () => true);
  const valid = { workerId: "worker-key", jobId: "job-key", totalBytes: 1, expectedSha256: hash(new Uint8Array([1])), partSizeBytes: 5 * 1024 * 1024 };
  await assert.rejects(service.start({ ...valid, objectKey: "folder/\\u0000secret.bin" }), /transfer_input_invalid/);
  await assert.rejects(service.start({ ...valid, objectKey: "folder//secret.bin" }), /transfer_input_invalid/);
  await assert.rejects(service.start({ ...valid, objectKey: "folder/./secret.bin" }), /transfer_input_invalid/);
});
test("does not mark an expired transfer aborted when provider abort fails", async () => {
  const base = memoryMultipartStore();
  const storage: ObjectStorageProvider = { ...base, async abortMultipart() { throw new Error("provider_abort_failed"); } };
  const sessions = new MemorySessions();
  const now = new Date("2026-11-10T12:00:00.000Z");
  const service = new ResumableObjectTransfers(storage, sessions, async () => true, () => now);
  const data = new TextEncoder().encode("expired-data");
  const session = await service.start({
    workerId: "worker-clean", jobId: "job-clean", objectKey: "jobs/job-clean/expired.bin",
    totalBytes: data.byteLength, expectedSha256: hash(data), partSizeBytes: 5 * 1024 * 1024, ttlMs: 60_000,
  });
  now.setTime(now.getTime() + 61_000);
  await assert.rejects(service.cleanupExpired({ workerId: "worker-clean", jobId: "job-clean" }), /provider_abort_failed/);
  assert.equal((await sessions.get(session.id))?.status, "uploading");
});
