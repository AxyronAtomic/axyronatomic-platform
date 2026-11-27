import { randomUUID, createHash } from "node:crypto";
import type { ObjectStorageProvider } from "./contracts.ts";

export type TransferStatus = "uploading" | "completed" | "aborted";
export interface TransferPart { partNumber: number; sha256: string; bytes: number }
export interface TransferSession {
  id: string; workerId: string; jobId: string; objectKey: string; uploadId: string;
  totalBytes: number; expectedSha256: string; partSizeBytes: number; parts: TransferPart[];
  status: TransferStatus; createdAt: string; updatedAt: string; expiresAt: string;
  operation?: "complete" | "cleanup"; operationOwner?: string; operationExpiresAt?: string;
}
export interface ResumableTransferReceipt {
  transferId: string; workerId: string; jobId: string; objectKey: string;
  sha256: string; bytes: number; completedAt: string;
}
export interface TransferSessionRepository {
  create(session: TransferSession): Promise<void>;
  get(id: string): Promise<TransferSession | null>;
  update(session: TransferSession): Promise<void>;
  claimOperation?(input: { id: string; workerId: string; jobId: string; operation: "complete" | "cleanup"; now: string; leaseMs: number; owner: string }): Promise<TransferSession | null>;
  reclaimExpiredOperation?(input: { id: string; workerId: string; jobId: string; now: string; expectedOperation: "complete" | "cleanup" }): Promise<TransferSession | null>;
  /** Atomically upsert one part to avoid lost updates when workers upload parts concurrently. */
  recordPart?(input: { id: string; workerId: string; jobId: string; part: TransferPart; updatedAt: string }): Promise<void>;
  listExpired(before: string, workerId: string, jobId: string, limit: number): Promise<TransferSession[]>;
}
export type TransferAction = "upload" | "resume" | "complete" | "cleanup";
export type TransferAuthorizer = (input: { workerId: string; jobId: string; action: TransferAction }) => Promise<boolean>;
export interface ResumableTransfersOptions {
  /**
   * Server-side namespace every worker-supplied objectKey must live under.
   * Default: `jobs/<jobId>/`. A worker can therefore never write, overwrite or
   * forge receipts/manifests for objects that belong to another job.
   */
  objectKeyPrefix?: (jobId: string) => string;
}
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const validHash = (value: string) => /^[a-f0-9]{64}$/.test(value);
const SAFE_JOB_ID = /^[A-Za-z0-9._:-]{1,128}$/;
// Keys the service writes itself. A worker must never be able to target them.
const RESERVED_KEY_SUFFIXES = [".receipt.json", ".manifest.json"];
const MAX_OBJECT_KEY_LENGTH = 1024;

/** Portable orchestration; durable repository implementations must be transactional. */
export class ResumableObjectTransfers {
  private readonly keyPrefix: (jobId: string) => string;
  constructor(
    private readonly storage: ObjectStorageProvider,
    private readonly sessions: TransferSessionRepository,
    private readonly authorize: TransferAuthorizer,
    private readonly now: () => Date = () => new Date(),
    options: ResumableTransfersOptions = {},
  ) {
    this.keyPrefix = options.objectKeyPrefix ?? ((jobId: string) => `jobs/${jobId}/`);
  }
  private async assertAuthorized(workerId: string, jobId: string, action: TransferAction) {
    if (!workerId || !jobId || !(await this.authorize({ workerId, jobId, action }))) throw new Error("transfer_forbidden");
  }
  private assertOwner(session: TransferSession, workerId: string, jobId: string) {
    if (session.workerId !== workerId || session.jobId !== jobId) throw new Error("transfer_forbidden");
    if (session.status !== "uploading") throw new Error("transfer_not_uploading");
    if (Date.parse(session.expiresAt) <= this.now().getTime()) throw new Error("transfer_expired");
  }
  private assertObjectKeyAllowed(jobId: string, objectKey: string) {
    if (!SAFE_JOB_ID.test(jobId)) throw new Error("transfer_object_key_invalid");
    const prefix = this.keyPrefix(jobId);
    if (objectKey.length > MAX_OBJECT_KEY_LENGTH || !objectKey.startsWith(prefix) || objectKey.length === prefix.length ||
      RESERVED_KEY_SUFFIXES.some(suffix => objectKey.toLowerCase().endsWith(suffix))) {
      throw new Error("transfer_object_key_invalid");
    }
  }
  private partsComplete(session: TransferSession) {
    const expectedParts = Math.ceil(session.totalBytes / session.partSizeBytes);
    return session.parts.length === expectedParts && session.parts.every((part, i) => part.partNumber === i + 1);
  }
  async start(input: {
    workerId: string; jobId: string; objectKey: string; totalBytes: number;
    expectedSha256: string; partSizeBytes: number; ttlMs?: number;
  }): Promise<TransferSession> {
    await this.assertAuthorized(input.workerId, input.jobId, "upload");
    if (!input.objectKey || input.objectKey.startsWith("/") || input.objectKey.includes("\\") ||
      /[\x00-\x1f\x7f]/.test(input.objectKey) ||
      input.objectKey.split("/").some(part => !part || part === "." || part === "..") ||
      !Number.isSafeInteger(input.totalBytes) || input.totalBytes < 1 ||
      !validHash(input.expectedSha256) || !Number.isSafeInteger(input.partSizeBytes) ||
      input.partSizeBytes < 5 * 1024 * 1024 || input.partSizeBytes > 5 * 1024 * 1024 * 1024 ||
      Math.ceil(input.totalBytes / input.partSizeBytes) > 10_000) {
      throw new Error("transfer_input_invalid");
    }
    this.assertObjectKeyAllowed(input.jobId, input.objectKey);
    const ttl = input.ttlMs ?? 24 * 60 * 60 * 1000;
    if (!Number.isSafeInteger(ttl) || ttl < 60_000 || ttl > 7 * 24 * 60 * 60 * 1000) throw new Error("transfer_ttl_invalid");
    const createdAt = this.now();
    const id = randomUUID();
    const remote = await this.storage.initMultipart(input.objectKey, {
      "transfer-id": id, "job-id": input.jobId, "worker-id": input.workerId,
      "expected-sha256": input.expectedSha256,
    });
    const session: TransferSession = {
      id, workerId: input.workerId, jobId: input.jobId, objectKey: input.objectKey,
      uploadId: remote.uploadId, totalBytes: input.totalBytes, expectedSha256: input.expectedSha256,
      partSizeBytes: input.partSizeBytes, parts: [], status: "uploading",
      createdAt: createdAt.toISOString(), updatedAt: createdAt.toISOString(),
      expiresAt: new Date(createdAt.getTime() + ttl).toISOString(),
    };
    try { await this.sessions.create(session); }
    catch (error) {
      if (this.storage.abortMultipart) {
        try { await this.storage.abortMultipart({ uploadId: remote.uploadId, key: input.objectKey }); } catch { /* preserve original error */ }
      }
      throw error;
    }
    return session;
  }
  async resumePart(input: { transferId: string; workerId: string; jobId: string; partNumber: number; bytes: Uint8Array }): Promise<TransferSession> {
    await this.assertAuthorized(input.workerId, input.jobId, "resume");
    const session = await this.sessions.get(input.transferId);
    if (!session) throw new Error("transfer_not_found");
    this.assertOwner(session, input.workerId, input.jobId);
    // A complete/cleanup operation owns the part list. Accepting a part now could
    // replace bytes after the part list was frozen and force a failed completion.
    if (session.operation && session.operationExpiresAt && Date.parse(session.operationExpiresAt) > this.now().getTime()) {
      throw new Error("transfer_operation_in_progress");
    }
    const count = Math.ceil(session.totalBytes / session.partSizeBytes);
    if (!Number.isInteger(input.partNumber) || input.partNumber < 1 || input.partNumber > count || input.partNumber > 10_000) {
      throw new Error("transfer_part_number_invalid");
    }
    const offset = (input.partNumber - 1) * session.partSizeBytes;
    const expectedBytes = Math.min(session.partSizeBytes, session.totalBytes - offset);
    if (input.bytes.byteLength !== expectedBytes) throw new Error("transfer_part_size_invalid");
    const digest = sha256(input.bytes);
    const result = await this.storage.putPart({
      uploadId: session.uploadId, key: session.objectKey,
      part: { partNumber: input.partNumber, offset, bytes: input.bytes, sha256: digest },
    });
    if (result.sha256 !== digest || result.bytes !== expectedBytes) throw new Error("transfer_part_verification_failed");
    const part = { partNumber: input.partNumber, sha256: digest, bytes: expectedBytes };
    session.updatedAt = this.now().toISOString();
    if (this.sessions.recordPart) {
      await this.sessions.recordPart({
        id: session.id, workerId: session.workerId, jobId: session.jobId, part, updatedAt: session.updatedAt,
      });
      const latest = await this.sessions.get(session.id);
      if (!latest) throw new Error("transfer_session_not_found");
      return latest;
    }
    const index = session.parts.findIndex(existing => existing.partNumber === input.partNumber);
    if (index >= 0) session.parts[index] = part; else session.parts.push(part);
    session.parts.sort((a, b) => a.partNumber - b.partNumber);
    await this.sessions.update(session);
    return session;
  }
  private async reconcileCompletedSession(session: TransferSession): Promise<ResumableTransferReceipt | null> {
    const receiptKey = `${session.objectKey}.receipt.json`;
    const existing = await this.storage.get(receiptKey).catch(() => null);
    if (existing) {
      try {
        const receipt = JSON.parse(new TextDecoder().decode(existing)) as ResumableTransferReceipt;
        const receiptMatchesSession =
          receipt.transferId === session.id && receipt.workerId === session.workerId && receipt.jobId === session.jobId &&
          receipt.objectKey === session.objectKey && receipt.sha256 === session.expectedSha256 &&
          receipt.bytes === session.totalBytes && Number.isFinite(Date.parse(receipt.completedAt));
        if (receiptMatchesSession) {
          // A durable receipt is only evidence when the referenced object still
          // matches it. Do not turn a stale/tampered receipt into a completed
          // transfer without re-validating the committed bytes.
          const object = await this.storage.get(session.objectKey).catch(() => null);
          if (object && object.byteLength === receipt.bytes && sha256(object) === receipt.sha256) {
            return receipt;
          }
        }
      } catch {}
    }
    const object = await this.storage.get(session.objectKey).catch(() => null);
    if (!object || object.byteLength !== session.totalBytes || sha256(object) !== session.expectedSha256) return null;
    const receipt: ResumableTransferReceipt = {
      transferId: session.id, workerId: session.workerId, jobId: session.jobId,
      objectKey: session.objectKey, sha256: session.expectedSha256, bytes: session.totalBytes,
      completedAt: this.now().toISOString(),
    };
    const receiptBytes = new TextEncoder().encode(JSON.stringify(receipt));
    await this.storage.put({ key: receiptKey, bytes: receiptBytes, contentType: "application/json" });
    const persisted = await this.storage.get(receiptKey);
    if (!persisted || sha256(persisted) !== sha256(receiptBytes)) throw new Error("transfer_receipt_persistence_failed");
    return receipt;
  }
  async complete(input: { transferId: string; workerId: string; jobId: string }): Promise<ResumableTransferReceipt> {
    await this.assertAuthorized(input.workerId, input.jobId, "complete");
    let session = await this.sessions.get(input.transferId);
    if (!session) throw new Error("transfer_not_found");
    // Ownership first: never reveal state or return receipts of another worker/job.
    if (session.workerId !== input.workerId || session.jobId !== input.jobId) throw new Error("transfer_forbidden");
    if (session.status === "completed") {
      const reconciled = await this.reconcileCompletedSession(session);
      if (reconciled) return reconciled;
      throw new Error("transfer_completed_receipt_missing");
    }
    if (session.status !== "uploading" || session.operation === "cleanup") throw new Error("transfer_completion_conflict");
    // Check completeness BEFORE claiming the operation lease. Claiming first would
    // lock the session for the whole lease even though nothing can be completed yet.
    if (!this.partsComplete(session)) throw new Error("transfer_parts_incomplete");
    const owner = randomUUID();
    if (this.sessions.claimOperation) {
      const claimed = await this.sessions.claimOperation({
        id: input.transferId, workerId: input.workerId, jobId: input.jobId, operation: "complete",
        now: this.now().toISOString(), leaseMs: 10 * 60_000, owner,
      });
      if (!claimed) throw new Error("transfer_completion_conflict");
      session = claimed;
    } else {
      this.assertOwner(session, input.workerId, input.jobId);
    }
    if (!this.partsComplete(session)) throw new Error("transfer_parts_incomplete");
    let completed: { key: string; sha256: string; bytes: number; manifestKey: string };
    try {
      completed = await this.storage.completeMultipart({
        uploadId: session.uploadId, key: session.objectKey,
        parts: session.parts.map(part => ({ partNumber: part.partNumber, sha256: part.sha256 })),
      });
    } catch (completionError) {
      // A worker/process may lose the response after the provider committed the multipart object.
      // Recover idempotently from the committed bytes instead of treating that as a permanent failure.
      const alreadyCommitted = await this.storage.get(session.objectKey).catch(() => null);
      if (!alreadyCommitted || alreadyCommitted.byteLength !== session.totalBytes ||
        sha256(alreadyCommitted) !== session.expectedSha256) throw completionError;
      completed = {
        key: session.objectKey, sha256: session.expectedSha256, bytes: alreadyCommitted.byteLength,
        manifestKey: `${session.objectKey}.manifest.json`,
      };
    }
    // Do not trust provider completion metadata alone: read the committed object
    // back and verify the actual bytes before issuing a durable receipt.
    if (completed.bytes !== session.totalBytes || completed.sha256 !== session.expectedSha256) {
      throw new Error("transfer_final_integrity_mismatch");
    }
    const committedObject = await this.storage.get(session.objectKey);
    if (!committedObject || committedObject.byteLength !== session.totalBytes ||
      sha256(committedObject) !== session.expectedSha256) {
      throw new Error("transfer_committed_object_integrity_mismatch");
    }
    const receipt: ResumableTransferReceipt = {
      transferId: session.id, workerId: session.workerId, jobId: session.jobId,
      objectKey: session.objectKey, sha256: completed.sha256, bytes: completed.bytes,
      completedAt: this.now().toISOString(),
    };
    const receiptKey = `${session.objectKey}.receipt.json`;
    const receiptBytes = new TextEncoder().encode(JSON.stringify(receipt));
    await this.storage.put({ key: receiptKey, bytes: receiptBytes, contentType: "application/json" });
    const persisted = await this.storage.get(receiptKey);
    if (!persisted || sha256(persisted) !== sha256(receiptBytes)) throw new Error("transfer_receipt_persistence_failed");
    // Preserve the operation owner through the terminal CAS. The repository
    // checks this owner against the durable fence before clearing it; erasing it
    // here would silently turn a fenced completion into an unfenced write.
    session.status = "completed"; session.updatedAt = receipt.completedAt;
    await this.sessions.update(session);
    return receipt;
  }
  async cleanupExpired(input: { workerId: string; jobId: string; limit?: number }): Promise<number> {
    await this.assertAuthorized(input.workerId, input.jobId, "cleanup");
    const limit = input.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("transfer_cleanup_limit_invalid");
    const expired = await this.sessions.listExpired(this.now().toISOString(), input.workerId, input.jobId, limit);
    let cleaned = 0;
    for (let session of expired) {
      if (session.workerId !== input.workerId || session.jobId !== input.jobId ||
        session.status !== "uploading" || Date.parse(session.expiresAt) > this.now().getTime()) continue;

      // An expired operation lease is recoverable. Reclaim it atomically before
      // touching the provider; an active owner remains fenced out.
      if (session.operation) {
        const operationExpiresAt = session.operationExpiresAt ? Date.parse(session.operationExpiresAt) : Number.NaN;
        if (!Number.isFinite(operationExpiresAt) || operationExpiresAt > this.now().getTime()) continue;
        if (this.sessions.reclaimExpiredOperation) {
          const reclaimed = await this.sessions.reclaimExpiredOperation({
            id: session.id, workerId: input.workerId, jobId: input.jobId,
            now: this.now().toISOString(), expectedOperation: session.operation,
          });
          if (!reclaimed) continue;
          session = reclaimed;
        } else {
          continue;
        }
      }

      // If the provider committed the object but the DB terminal write was lost,
      // reconcile it before aborting the expired multipart session.
      const reconciled = await this.reconcileCompletedSession(session);
      if (reconciled) {
        session.status = "completed";
        session.updatedAt = reconciled.completedAt;
        // A reclaimed operation has no owner, so the repository performs the
        // terminal transition without an owner predicate. An active owner is
        // never allowed to reach this branch because reclaim is conditional.
        await this.sessions.update(session);
        cleaned++;
        continue;
      }
      if (!this.storage.abortMultipart) throw new Error("transfer_abort_unsupported");
      const owner = randomUUID();
      if (this.sessions.claimOperation) {
        const claimed = await this.sessions.claimOperation({
          id: session.id, workerId: input.workerId, jobId: input.jobId, operation: "cleanup",
          now: this.now().toISOString(), leaseMs: 10 * 60_000, owner,
        });
        if (!claimed) continue;
        session = claimed;
      }
      await this.storage.abortMultipart({ uploadId: session.uploadId, key: session.objectKey });
      // Preserve the cleanup owner through the terminal CAS so a competing
      // completion/recovery operation cannot overwrite this fenced session.
      session.status = "aborted"; session.updatedAt = this.now().toISOString();
      await this.sessions.update(session);
      cleaned++;
    }
    return cleaned;
  }
}
export async function verifyTransferReceipt(
  storage: ObjectStorageProvider, receiptKey: string,
): Promise<{ ok: true; receipt: ResumableTransferReceipt } | { ok: false; reason: string }> {
  const raw = await storage.get(receiptKey);
  if (!raw) return { ok: false, reason: "receipt_missing" };
  let receipt: ResumableTransferReceipt;
  try { receipt = JSON.parse(new TextDecoder().decode(raw)) as ResumableTransferReceipt; }
  catch { return { ok: false, reason: "receipt_invalid_json" }; }
  if (!receipt || typeof receipt !== "object" || !receipt.transferId || !receipt.workerId || !receipt.jobId ||
    !receipt.objectKey || !validHash(receipt.sha256) || !Number.isSafeInteger(receipt.bytes) ||
    receipt.bytes < 1 || !Number.isFinite(Date.parse(receipt.completedAt))) return { ok: false, reason: "receipt_invalid" };
  // The receipt must live exactly next to the object it vouches for. Without this a
  // receipt written anywhere else could "prove" an arbitrary object.
  if (receiptKey !== `${receipt.objectKey}.receipt.json`) return { ok: false, reason: "receipt_key_mismatch" };
  const object = await storage.get(receipt.objectKey);
  if (!object) return { ok: false, reason: "object_missing" };
  if (object.byteLength !== receipt.bytes) return { ok: false, reason: "size_mismatch" };
  if (sha256(object) !== receipt.sha256) return { ok: false, reason: "hash_mismatch" };
  return { ok: true, receipt };
}
