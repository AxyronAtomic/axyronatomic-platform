import { randomUUID, createHash } from "node:crypto";
import type { ObjectStorageProvider } from "../storage/contracts.ts";
import type { TrainingCheckpointManifest } from "../types.ts";
import { verifyStoredCheckpoint } from "./integrity.ts";

function isSafeCheckpointObjectKey(value: string): boolean {
  const manifestSuffixBytes = Buffer.byteLength(".checkpoint.json", "utf8");
  return typeof value === "string" && value.length > 0 &&
    Buffer.byteLength(value, "utf8") + manifestSuffixBytes <= 1024 &&
    !value.startsWith("/") && !value.includes("\\") &&
    !/[\x00-\x1f\x7f]/.test(value) &&
    value.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

export interface CheckpointUploadInput {
  jobId: string;
  checkpointId?: string;
  step?: number;
  objectKey: string;
  bytes: Uint8Array;
  partSizeBytes?: number;
  multipartThresholdBytes?: number;
  now?: Date;
}

/**
 * Persist a checkpoint through the configured object-storage provider.
 * Small checkpoints use a single PUT; larger checkpoints use verified multipart
 * upload and publish a manifest only after the object is complete.
 */
export async function uploadTrainingCheckpoint(
  storage: ObjectStorageProvider,
  input: CheckpointUploadInput,
): Promise<TrainingCheckpointManifest> {
  if (typeof input.jobId !== "string" || !input.jobId.trim() || input.jobId.length > 256 ||
      (input.checkpointId !== undefined &&
        (typeof input.checkpointId !== "string" || !input.checkpointId.trim() || input.checkpointId.length > 256)) ||
      !isSafeCheckpointObjectKey(input.objectKey) ||
      !(input.bytes instanceof Uint8Array) || input.bytes.byteLength === 0 ||
      (input.now !== undefined && (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime())))) {
    throw new Error("checkpoint_upload_input_invalid");
  }
  if (input.step !== undefined && (!Number.isSafeInteger(input.step) || input.step < 0)) {
    throw new Error("checkpoint_step_invalid");
  }

  const partSize = input.partSizeBytes ?? 8 * 1024 * 1024;
  const threshold = input.multipartThresholdBytes ?? partSize;
  if (!Number.isSafeInteger(partSize) || partSize < 5 * 1024 * 1024 || partSize > 5 * 1024 * 1024 * 1024) {
    throw new Error("checkpoint_part_size_invalid");
  }
  if (!Number.isSafeInteger(threshold) || threshold < 1) {
    throw new Error("checkpoint_multipart_threshold_invalid");
  }

  if (Math.ceil(input.bytes.byteLength / partSize) > 10_000) {
    throw new Error("checkpoint_part_count_invalid");
  }

  const digest = createHash("sha256").update(input.bytes).digest("hex");
  const checkpointId = input.checkpointId ?? randomUUID();
  const createdAt = (input.now ?? new Date()).toISOString();
  let parts: TrainingCheckpointManifest["parts"];

  if (input.bytes.byteLength < threshold) {
    await storage.put({
      key: input.objectKey,
      bytes: input.bytes,
      sha256: digest,
      contentType: "application/octet-stream",
      meta: { "checkpoint-id": checkpointId, "job-id": input.jobId },
    });
  } else {
    const upload = await storage.initMultipart(input.objectKey, {
      "checkpoint-id": checkpointId,
      "job-id": input.jobId,
      "checkpoint-sha256": digest,
    });
    const uploaded: NonNullable<TrainingCheckpointManifest["parts"]> = [];
    const providerParts: Array<{ partNumber: number; sha256: string }> = [];

    try {
    for (let offset = 0, index = 0; offset < input.bytes.byteLength; offset += partSize, index++) {
      const chunk = input.bytes.slice(offset, Math.min(input.bytes.byteLength, offset + partSize));
      const partSha = createHash("sha256").update(chunk).digest("hex");
      const partNumber = index + 1;
      const result = await storage.putPart({
        uploadId: upload.uploadId,
        key: input.objectKey,
        part: { partNumber, offset, bytes: chunk, sha256: partSha },
      });
      if (result.sha256 !== partSha || result.bytes !== chunk.byteLength) {
        throw new Error("checkpoint_part_verification_failed");
      }
      uploaded.push({ index, sha256: partSha, bytes: chunk.byteLength });
      providerParts.push({ partNumber, sha256: partSha });
    }

    const completed = await storage.completeMultipart({
      uploadId: upload.uploadId,
      key: input.objectKey,
      parts: providerParts,
    });
    if (completed.sha256 !== digest || completed.bytes !== input.bytes.byteLength) {
      throw new Error("checkpoint_multipart_completion_mismatch");
    }
    parts = uploaded;
    } catch (error) {
      // Best-effort cleanup prevents failed training attempts from accumulating
      // billable, incomplete multipart uploads in durable object storage.
      if (storage.abortMultipart) {
        try { await storage.abortMultipart({ uploadId: upload.uploadId, key: input.objectKey }); }
        catch { /* Preserve the original upload/verification failure. */ }
      }
      throw error;
    }
  }

  const manifest: TrainingCheckpointManifest = {
    checkpointId,
    jobId: input.jobId,
    ...(input.step === undefined ? {} : { step: input.step }),
    objectKey: input.objectKey,
    sha256: digest,
    bytes: input.bytes.byteLength,
    createdAt,
    ...(parts ? { parts } : {}),
    resumable: true,
  };

  const verified = await verifyStoredCheckpoint(storage, manifest);
  if (!verified.ok) throw new Error(`checkpoint_persistence_verification_failed:${verified.reason}`);

  // Persist the trusted recovery metadata beside the object so another worker or
  // runtime can discover and validate the checkpoint after process loss.
  const manifestKey = `${input.objectKey}.checkpoint.json`;
  const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest));
  await storage.put({
    key: manifestKey,
    bytes: manifestBytes,
    contentType: "application/json",
    meta: { "checkpoint-id": checkpointId, "job-id": input.jobId },
  });
  const storedManifest = await storage.get(manifestKey);
  if (!storedManifest || createHash("sha256").update(storedManifest).digest("hex") !== createHash("sha256").update(manifestBytes).digest("hex")) {
    throw new Error("checkpoint_manifest_persistence_failed");
  }
  return manifest;
}

function hasValidCheckpointParts(parts: TrainingCheckpointManifest["parts"], totalBytes: number): boolean {
  if (parts === undefined) return true;
  if (!Array.isArray(parts) || parts.length === 0) return false;
  if (parts.length > 10_000) return false;
  const indices = new Set<number>();
  let total = 0;
  let expectedPartSize = 0;
  for (let position = 0; position < parts.length; position++) {
    const part = parts[position];
    if (!part || !Number.isSafeInteger(part.index) || part.index !== position ||
        indices.has(part.index) || !/^[a-f0-9]{64}$/.test(part.sha256) ||
        !Number.isSafeInteger(part.bytes) || part.bytes < 1) return false;
    if (position === 0) expectedPartSize = part.bytes;
    // S3-compatible multipart providers require every non-final part to be at
    // least 5 MiB and all non-final chunks to have the same size.
    if (position < parts.length - 1 &&
        (part.bytes < 5 * 1024 * 1024 || part.bytes !== expectedPartSize)) return false;
    if (position === parts.length - 1 && part.bytes > expectedPartSize) return false;
    indices.add(part.index);
    total += part.bytes;
    if (!Number.isSafeInteger(total) || total > totalBytes) return false;
  }
  return total === totalBytes;
}

/** Read and validate a persisted checkpoint manifest from object storage. */
export async function readTrainingCheckpointManifest(
  storage: ObjectStorageProvider,
  objectKey: string,
): Promise<TrainingCheckpointManifest | null> {
  if (!isSafeCheckpointObjectKey(objectKey)) throw new Error("checkpoint_object_key_invalid");
  const bytes = await storage.get(`${objectKey}.checkpoint.json`);
  if (!bytes) return null;
  let value: unknown;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("checkpoint_manifest_invalid_json"); }
  if (!value || typeof value !== "object") throw new Error("checkpoint_manifest_invalid");
  const manifest = value as TrainingCheckpointManifest;
  if (manifest.objectKey !== objectKey || typeof manifest.jobId !== "string" || !manifest.jobId.trim() ||
      typeof manifest.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 1 ||
      typeof manifest.checkpointId !== "string" || !manifest.checkpointId.trim() || typeof manifest.createdAt !== "string" ||
      !Number.isFinite(Date.parse(manifest.createdAt)) || manifest.resumable !== true ||
      (manifest.step !== undefined && (!Number.isSafeInteger(manifest.step) || manifest.step < 0)) ||
      !hasValidCheckpointParts(manifest.parts, manifest.bytes)) {
    throw new Error("checkpoint_manifest_invalid");
  }
  const verified = await verifyStoredCheckpoint(storage, manifest);
  if (!verified.ok) throw new Error(`checkpoint_manifest_object_verification_failed:${verified.reason}`);
  return manifest;
}

/** Restore only after both object size and SHA-256 match the trusted manifest. */
export async function restoreTrainingCheckpoint(
  storage: ObjectStorageProvider,
  manifest: TrainingCheckpointManifest,
): Promise<Uint8Array> {
  if (!manifest || !isSafeCheckpointObjectKey(manifest.objectKey)) {
    throw new Error("checkpoint_restore_input_invalid");
  }
  const verified = await verifyStoredCheckpoint(storage, manifest);
  if (!verified.ok) throw new Error(`checkpoint_restore_verification_failed:${verified.reason}`);
  const bytes = await storage.get(manifest.objectKey);
  if (!bytes) throw new Error("checkpoint_restore_object_missing");
  return bytes;
}
