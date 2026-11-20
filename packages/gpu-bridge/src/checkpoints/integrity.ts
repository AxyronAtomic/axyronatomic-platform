import { createHash } from "node:crypto";
export function sha256Hex(buf: Buffer | Uint8Array | string) { return createHash("sha256").update(buf).digest("hex"); }
export function verifyCheckpoint(expectedSha256: string | undefined, actual: Buffer | Uint8Array | string) {
  if (!expectedSha256) return { ok: false, reason: "missing_expected_hash" as const };
  const actualHex = sha256Hex(actual);
  return actualHex === expectedSha256 ? { ok: true, actualHex } : { ok: false, reason: "hash_mismatch" as const, actualHex };
}


export interface StoredCheckpointDescriptor {
  objectKey: string;
  sha256: string;
  bytes: number;
}

/** Verify durable checkpoint bytes against the manifest, never against ETags. */
export async function verifyStoredCheckpoint(
  storage: { get(key: string): Promise<Uint8Array | null>; head(key: string): Promise<{ key: string; sha256?: string; bytes?: number } | null> },
  manifest: StoredCheckpointDescriptor,
): Promise<{ ok: true; actualHex: string } | { ok: false; reason: string }> {
  const objectKey = manifest.objectKey;
  const safeObjectKey = typeof objectKey === "string" && objectKey.length > 0 &&
    Buffer.byteLength(objectKey, "utf8") <= 1024 &&
    !objectKey.startsWith("/") && !objectKey.includes("\\") &&
    !/[\x00-\x1f\x7f]/.test(objectKey) &&
    objectKey.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  if (!safeObjectKey || !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
      !Number.isSafeInteger(manifest.bytes) || manifest.bytes < 1) {
    return { ok: false, reason: "manifest_invalid" };
  }
  const head = await storage.head(manifest.objectKey);
  if (!head) return { ok: false, reason: "object_missing" };
  if (head.bytes !== undefined && head.bytes !== manifest.bytes) {
    return { ok: false, reason: "size_mismatch" };
  }
  const bytes = await storage.get(manifest.objectKey);
  if (!bytes) return { ok: false, reason: "object_missing" };
  if (bytes.byteLength !== manifest.bytes) return { ok: false, reason: "size_mismatch" };
  const verified = verifyCheckpoint(manifest.sha256, bytes);
  if (!verified.ok) return { ok: false, reason: "hash_mismatch" };
  if (head.sha256 && head.sha256 !== manifest.sha256) {
    return { ok: false, reason: "storage_metadata_hash_mismatch" };
  }
  return { ok: true, actualHex: sha256Hex(bytes) };
}
