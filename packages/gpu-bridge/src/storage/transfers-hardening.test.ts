import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ResumableObjectTransfers, verifyTransferReceipt, type TransferSession } from "./transfers.ts";

const MIB = 1024 * 1024;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function fakeStorage() {
  const objects = new Map<string, Uint8Array>();
  const parts = new Map<string, Map<number, Uint8Array>>();
  return {
    objects,
    initMultipart: async (_key: string) => ({ uploadId: "up-1" }),
    putPart: async (i: { uploadId: string; key: string; part: { partNumber: number; bytes: Uint8Array; sha256: string } }) => {
      const m = parts.get(i.uploadId) ?? new Map<number, Uint8Array>();
      m.set(i.part.partNumber, i.part.bytes); parts.set(i.uploadId, m);
      return { sha256: sha(i.part.bytes), bytes: i.part.bytes.byteLength };
    },
    completeMultipart: async (i: { uploadId: string; key: string; parts: { partNumber: number }[] }) => {
      const m = parts.get(i.uploadId)!;
      const chunks = i.parts.map(p => m.get(p.partNumber)!);
      const all = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
      let off = 0; for (const c of chunks) { all.set(c, off); off += c.byteLength; }
      objects.set(i.key, all);
      return { key: i.key, sha256: sha(all), bytes: all.byteLength, manifestKey: `${i.key}.manifest.json` };
    },
    abortMultipart: async () => {},
    get: async (key: string) => objects.get(key) ?? null,
    put: async (i: { key: string; bytes: Uint8Array }) => { objects.set(i.key, i.bytes); },
  } as any;
}

function fakeRepo() {
  const rows = new Map<string, TransferSession>();
  let claims = 0;
  return {
    get claimCalls() { return claims; },
    create: async (s: TransferSession) => { rows.set(s.id, structuredClone(s)); },
    get: async (id: string) => { const s = rows.get(id); return s ? structuredClone(s) : null; },
    update: async (s: TransferSession) => { rows.set(s.id, structuredClone(s)); },
    claimOperation: async (i: { id: string; operation: "complete" | "cleanup"; now: string; leaseMs: number; owner: string }) => {
      claims += 1;
      const s = rows.get(i.id)!;
      s.operation = i.operation; s.operationOwner = i.owner;
      s.operationExpiresAt = new Date(Date.parse(i.now) + i.leaseMs).toISOString();
      return structuredClone(s);
    },
    listExpired: async () => [],
  } as any;
}

const data = new Uint8Array(5 * MIB).fill(7);
const base = { workerId: "w1", jobId: "job-1", totalBytes: data.byteLength, expectedSha256: sha(data), partSizeBytes: 5 * MIB };
const allow = async () => true;

test("object keys are bound to the job namespace and cannot target service-owned keys", async () => {
  const svc = new ResumableObjectTransfers(fakeStorage(), fakeRepo(), allow);
  for (const key of ["jobs/other-job/model.bin", "model.bin", "jobs/job-1/", "jobs/job-1/x.receipt.json", "jobs/job-1/x.MANIFEST.JSON", "jobs/job-1/../job-2/x", "/jobs/job-1/x"]) {
    await assert.rejects(svc.start({ ...base, objectKey: key }), /transfer_(object_key|input)_invalid/, key);
  }
  const ok = await svc.start({ ...base, objectKey: "jobs/job-1/model.bin" });
  assert.equal(ok.objectKey, "jobs/job-1/model.bin");
});

test("job ids that could escape the namespace are rejected", async () => {
  const svc = new ResumableObjectTransfers(fakeStorage(), fakeRepo(), allow);
  await assert.rejects(svc.start({ ...base, jobId: "a/../b", objectKey: "jobs/a/../b/x" }), /transfer_(object_key|input)_invalid/);
});

test("complete with missing parts fails before claiming the operation lease", async () => {
  const repo = fakeRepo();
  const svc = new ResumableObjectTransfers(fakeStorage(), repo, allow);
  const s = await svc.start({ ...base, objectKey: "jobs/job-1/model.bin" });
  await assert.rejects(svc.complete({ transferId: s.id, workerId: "w1", jobId: "job-1" }), /transfer_parts_incomplete/);
  assert.equal(repo.claimCalls, 0);
});

test("parts cannot be uploaded while a complete/cleanup operation lease is active", async () => {
  const repo = fakeRepo();
  const svc = new ResumableObjectTransfers(fakeStorage(), repo, allow);
  const s = await svc.start({ ...base, objectKey: "jobs/job-1/model.bin" });
  const row = (await repo.get(s.id))!;
  row.operation = "complete"; row.operationOwner = "o1"; row.operationExpiresAt = new Date(Date.now() + 60_000).toISOString();
  await repo.update(row);
  await assert.rejects(svc.resumePart({ transferId: s.id, workerId: "w1", jobId: "job-1", partNumber: 1, bytes: data }), /transfer_operation_in_progress/);
});

test("a different worker cannot read the receipt of a completed transfer", async () => {
  const storage = fakeStorage();
  const svc = new ResumableObjectTransfers(storage, fakeRepo(), allow);
  const s = await svc.start({ ...base, objectKey: "jobs/job-1/model.bin" });
  await svc.resumePart({ transferId: s.id, workerId: "w1", jobId: "job-1", partNumber: 1, bytes: data });
  const receipt = await svc.complete({ transferId: s.id, workerId: "w1", jobId: "job-1" });
  assert.equal(receipt.sha256, sha(data));
  await assert.rejects(svc.complete({ transferId: s.id, workerId: "w2", jobId: "job-1" }), /transfer_forbidden/);
  // Duplicate complete by the owner is idempotent.
  const again = await svc.complete({ transferId: s.id, workerId: "w1", jobId: "job-1" });
  assert.equal(again.transferId, s.id);
  assert.deepEqual((await verifyTransferReceipt(storage, "jobs/job-1/model.bin.receipt.json")).ok, true);
});

test("a receipt stored under a different key is not accepted as proof", async () => {
  const storage = fakeStorage();
  const svc = new ResumableObjectTransfers(storage, fakeRepo(), allow);
  const s = await svc.start({ ...base, objectKey: "jobs/job-1/model.bin" });
  await svc.resumePart({ transferId: s.id, workerId: "w1", jobId: "job-1", partNumber: 1, bytes: data });
  await svc.complete({ transferId: s.id, workerId: "w1", jobId: "job-1" });
  storage.objects.set("elsewhere/receipt.json", storage.objects.get("jobs/job-1/model.bin.receipt.json"));
  const r = await verifyTransferReceipt(storage, "elsewhere/receipt.json");
  assert.deepEqual(r, { ok: false, reason: "receipt_key_mismatch" });
});
