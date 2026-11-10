import type { ObjectStore } from "../storage/objects.ts";
import type { TrainingCheckpointManifest } from "../types.ts";
import { sha256Hex } from "../checkpoints/integrity.ts";

export async function putCheckpointObject(store: ObjectStore, key: string, bytes: Uint8Array, expectedSha?: string) {
  const sha = sha256Hex(bytes);
  if (expectedSha && expectedSha !== sha) throw new Error("checkpoint_hash_mismatch");
  return store.put({ key, bytes, sha256: sha, contentType: "application/octet-stream" });
}

export async function verifyStoredCheckpointManifest(store: ObjectStore, manifest: TrainingCheckpointManifest) {
  const bytes = await store.get(manifest.objectKey);
  if (!bytes) return { ok: false, reason: "missing_object" as const };
  if (bytes.byteLength !== manifest.bytes) return { ok: false, reason: "size_mismatch" as const };
  const sha = sha256Hex(bytes);
  return sha === manifest.sha256 ? { ok: true, sha } : { ok: false, reason: "hash_mismatch" as const, sha };
}

export function resumableParts(totalBytes: number, partSize: number) {
  const parts: Array<{ index: number; start: number; end: number }> = [];
  for (let i = 0, start = 0; start < totalBytes; i++, start += partSize) parts.push({ index: i, start, end: Math.min(totalBytes, start + partSize) });
  return parts;
}
