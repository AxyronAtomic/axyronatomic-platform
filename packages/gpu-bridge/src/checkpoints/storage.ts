import { randomUUID, createHash } from "node:crypto";
import type { ObjectStorageProvider } from "../storage/contracts.ts";
import type { TrainingCheckpointManifest } from "../types.ts";
import { verifyStoredCheckpoint } from "./checkpoints.ts";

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
  if (!input.jobId || !input.objectKey || input.bytes.byteLength === 0) {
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
  return manifest;
}

/** Restore only after both object size and SHA-256 match the trusted manifest. */
export async function restoreTrainingCheckpoint(
  storage: ObjectStorageProvider,
  manifest: TrainingCheckpointManifest,
): Promise<Uint8Array> {
  const verified = await verifyStoredCheckpoint(storage, manifest);
  if (!verified.ok) throw new Error(`checkpoint_restore_verification_failed:${verified.reason}`);
  const bytes = await storage.get(manifest.objectKey);
  if (!bytes) throw new Error("checkpoint_restore_object_missing");
  return bytes;
}
