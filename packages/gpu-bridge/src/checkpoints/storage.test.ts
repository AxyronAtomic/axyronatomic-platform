import test from "node:test";
import assert from "node:assert/strict";
import { MockCloudObjectStorage } from "../storage/contracts.ts";
import { readTrainingCheckpointManifest, restoreTrainingCheckpoint, uploadTrainingCheckpoint } from "./storage.ts";

test("uploads and restores a small checkpoint with SHA-256 verification", async () => {
  const storage = new MockCloudObjectStorage();
  const bytes = new TextEncoder().encode("atomic-checkpoint");
  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-123",
    checkpointId: "checkpoint-123",
    objectKey: "jobs/job-xyz/checkpoints/index.bin",
    step: 10,
    bytes,
    now: new Date("2026-11-09T12:00:00.000Z"),
  });

  assert.equal(manifest.jobId, "job-123");
  assert.equal(manifest.step, 10);
  assert.equal(manifest.bytes, bytes.byteLength);
  assert.equal(manifest.resumable, true);
  assert.deepEqual(await readTrainingCheckpointManifest(storage, manifest.objectKey), manifest);
  assert.deepEqual(await restoreTrainingCheckpoint(storage, manifest), bytes);
});

test("uses multipart storage for large checkpoints and records part hashes", async () => {
  const storage = new MockCloudObjectStorage();
  const bytes = new Uint8Array(5 * 1024 * 1024 + 17);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;

  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-large",
    objectKey: "jobs/job-large/checkpoints/latest.bin",
    bytes,
    partSizeBytes: 5 * 1024 * 1024,
    multipartThresholdBytes: 1,
  });

  assert.equal(manifest.parts?.length, 2);
  assert.equal(manifest.parts?.[0].bytes, 5 * 1024 * 1024);
  assert.equal(manifest.parts?.[1].bytes, 17);
  assert.deepEqual(await restoreTrainingCheckpoint(storage, manifest), bytes);
});

test("rejects invalid checkpoint metadata and chunk sizing", async () => {
  const storage = new MockCloudObjectStorage();
  await assert.rejects(
    uploadTrainingCheckpoint(storage, {
      jobId: "",
      objectKey: "checkpoints/a.bin",
      bytes: new Uint8Array([1]),
    }),
    /checkpoint_upload_input_invalid/,
  );
  await assert.rejects(
    uploadTrainingCheckpoint(storage, {
      jobId: "job-123",
      objectKey: "checkpoints/a.bin",
      bytes: new Uint8Array([1]),
      partSizeBytes: 1024,
    }),
    /checkpoint_part_size_invalid/,
  );
});

test("returns null for an unknown persisted checkpoint manifest", async () => {
  const storage = new MockCloudObjectStorage();
  assert.equal(await readTrainingCheckpointManifest(storage, "jobs/missing/checkpoint.bin"), null);
});

test("rejects a checkpoint whose stored bytes were modified after manifest creation", async () => {
  const storage = new MockCloudObjectStorage();
  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-tamper",
    objectKey: "jobs/job-tamper/checkpoints/step-1.bin",
    bytes: new TextEncoder().encode("original-checkpoint"),
  });
  await storage.put({ key: manifest.objectKey, bytes: new TextEncoder().encode("tampered-checkpoint") });
  await assert.rejects(restoreTrainingCheckpoint(storage, manifest), /checkpoint_restore_verification_failed/);
});

test("rejects unsafe keys when reading or restoring checkpoint manifests", async () => {
  class TrackingStorage extends MockCloudObjectStorage {
    touched = false;
    override async get(key: string) {
      this.touched = true;
      return await super.get(key);
    }
    override async head(key: string) {
      this.touched = true;
      return await super.head(key);
    }
  }
  const storage = new TrackingStorage();
  await assert.rejects(
    readTrainingCheckpointManifest(storage, "../escape.bin"),
    /checkpoint_object_key_invalid/,
  );
  await assert.rejects(
    restoreTrainingCheckpoint(storage, {
      checkpointId: "checkpoint-unsafe",
      jobId: "job-unsafe",
      objectKey: "../escape.bin",
      sha256: "0".repeat(64),
      bytes: 1,
      createdAt: new Date().toISOString(),
      resumable: true,
    }),
    /checkpoint_restore_input_invalid/,
  );
  assert.equal(storage.touched, false);
});

test("rejects malformed persisted checkpoint manifests", async () => {
  const storage = new MockCloudObjectStorage();
  await storage.put({
    key: "jobs/bad/checkpoint.bin.checkpoint.json",
    bytes: new TextEncoder().encode(JSON.stringify({ jobId: "bad", sha256: "invalid" })),
  });
  await assert.rejects(
    readTrainingCheckpointManifest(storage, "jobs/bad/checkpoint.bin"),
    /checkpoint_manifest_invalid/,
  );
});


test("rejects checkpoint manifests with duplicate or incomplete multipart coverage", async () => {
  const storage = new MockCloudObjectStorage();
  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-manifest-parts",
    objectKey: "jobs/job-manifest-parts/checkpoints/step-3.bin",
    bytes: new Uint8Array(5 * 1024 * 1024 + 9),
    partSizeBytes: 5 * 1024 * 1024,
    multipartThresholdBytes: 1,
  });
  const malformed = {
    ...manifest,
    parts: [
      ...(manifest.parts || []),
      { ...(manifest.parts?.[0] || { index: 0, sha256: "a".repeat(64), bytes: 1 }), index: 0 },
    ],
  };
  await storage.put({
    key: `${manifest.objectKey}.checkpoint.json`,
    bytes: new TextEncoder().encode(JSON.stringify(malformed)),
  });
  await assert.rejects(
    readTrainingCheckpointManifest(storage, manifest.objectKey),
    /checkpoint_manifest_invalid/,
  );
});

test("aborts an incomplete multipart upload when a part transfer fails", async () => {
  class FailingStorage extends MockCloudObjectStorage {
    aborted = false;
    override async putPart(): Promise<{ partNumber: number; sha256: string; bytes: number }> {
      throw new Error("simulated_part_transfer_failure");
    }
    override async abortMultipart(input: { uploadId: string; key: string }): Promise<void> {
      this.aborted = true;
      await super.abortMultipart(input);
    }
  }
  const storage = new FailingStorage();
  await assert.rejects(uploadTrainingCheckpoint(storage, {
    jobId: "job-failed-upload",
    objectKey: "jobs/job-failed-upload/checkpoints/step-1.bin",
    bytes: new Uint8Array(5 * 1024 * 1024 + 1),
    partSizeBytes: 5 * 1024 * 1024,
    multipartThresholdBytes: 1,
  }), /simulated_part_transfer_failure/);
  assert.equal(storage.aborted, true);
});


test("does not accept a persisted manifest when its checkpoint object is missing", async () => {
  const storage = new MockCloudObjectStorage();
  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-missing-object",
    objectKey: "jobs/job-missing-object/checkpoints/step-2.bin",
    bytes: new TextEncoder().encode("checkpoint-content"),
  });
  // Replace the object with a provider that can no longer retrieve it.
  const missingObjectStorage = {
    put: storage.put.bind(storage),
    get: async (key: string) => key === manifest.objectKey ? null : storage.get(key),
    head: storage.head.bind(storage),
    initMultipart: storage.initMultipart.bind(storage),
    putPart: storage.putPart.bind(storage),
    completeMultipart: storage.completeMultipart.bind(storage),
    abortMultipart: storage.abortMultipart.bind(storage),
    getManifest: storage.getManifest.bind(storage),
  };
  await assert.rejects(
    readTrainingCheckpointManifest(missingObjectStorage, manifest.objectKey),
    /checkpoint_manifest_object_verification_failed:object_missing/,
  );
});

test("rejects checkpoint manifests with gaps in multipart indexes", async () => {
  const storage = new MockCloudObjectStorage();
  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-manifest-gap",
    objectKey: "jobs/job-manifest-gap/checkpoints/step-4.bin",
    bytes: new Uint8Array(5 * 1024 * 1024 + 11),
    partSizeBytes: 5 * 1024 * 1024,
    multipartThresholdBytes: 1,
  });
  assert.equal(manifest.parts?.length, 2);
  const malformed = {
    ...manifest,
    parts: manifest.parts?.map((part, index) => ({ ...part, index: index === 1 ? 3 : 0 })),
  };
  await storage.put({
    key: `${manifest.objectKey}.checkpoint.json`,
    bytes: new TextEncoder().encode(JSON.stringify(malformed)),
  });
  await assert.rejects(
    readTrainingCheckpointManifest(storage, manifest.objectKey),
    /checkpoint_manifest_invalid/,
  );
});

test("rejects checkpoint manifests with inconsistent multipart chunk sizes", async () => {
  const storage = new MockCloudObjectStorage();
  const manifest = await uploadTrainingCheckpoint(storage, {
    jobId: "job-manifest-size",
    objectKey: "jobs/job-manifest-size/checkpoints/step-5.bin",
    bytes: new Uint8Array(5 * 1024 * 1024 + 13),
    partSizeBytes: 5 * 1024 * 1024,
    multipartThresholdBytes: 1,
  });
  assert.equal(manifest.parts?.length, 2);
  const malformed = {
    ...manifest,
    parts: manifest.parts?.map((part, index) => ({
      ...part,
      bytes: index === 0 ? part.bytes - 1 : part.bytes + 1,
    })),
  };
  await storage.put({
    key: `${manifest.objectKey}.checkpoint.json`,
    bytes: new TextEncoder().encode(JSON.stringify(malformed)),
  });
  await assert.rejects(
    readTrainingCheckpointManifest(storage, manifest.objectKey),
    /checkpoint_manifest_invalid/,
  );
});

test("rejects unsafe checkpoint object keys before touching storage", async () => {
  class TrackingStorage extends MockCloudObjectStorage {
    touched = false;
    override async put(input: Parameters<MockCloudObjectStorage["put"]>[0]): Promise<{ key: string; sha256: string; bytes: number }> {
      this.touched = true;
      return await super.put(input);
    }
  }
  const storage = new TrackingStorage();
  for (const objectKey of [
    "../escape.bin",
    "jobs/../escape.bin",
    "/absolute/checkpoint.bin",
    "jobs//checkpoint.bin",
    "jobs\\checkpoint.bin",
    "jobs/checkpoint\u0000.bin",
    "jobs/checkpoint\u007f.bin",
  ]) {
    await assert.rejects(uploadTrainingCheckpoint(storage, {
      jobId: "job-unsafe-key",
      objectKey,
      bytes: new Uint8Array([1]),
    }), /checkpoint_upload_input_invalid/);
  }
  assert.equal(storage.touched, false);
});
