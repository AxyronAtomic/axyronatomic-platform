import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ObjectPut, ObjectStore } from "./objects.ts";

/** Portable local adapter for dev/tests only. NOT production VPS-disk authority; swap with cloud ObjectStore adapter. */
export class LocalFsObjectStore implements ObjectStore {
  constructor(private rootDir: string) {}
  private safeKey(key: string) {
    if (!key || key.includes("..") || key.startsWith("/") || key.includes("\0")) throw new Error("invalid_object_key");
    return path.join(this.rootDir, key);
  }
  async put(input: ObjectPut) {
    const fp = this.safeKey(input.key); await fs.mkdir(path.dirname(fp), { recursive: true });
    const sha = createHash("sha256").update(input.bytes).digest("hex");
    if (input.sha256 && input.sha256 !== sha) throw new Error("object_sha_mismatch");
    await fs.writeFile(fp, input.bytes);
    await fs.writeFile(fp + ".meta.json", JSON.stringify({ sha256: sha, bytes: input.bytes.byteLength, contentType: input.contentType || "application/octet-stream", meta: input.meta || {} }));
    return { key: input.key, sha256: sha, bytes: input.bytes.byteLength };
  }
  async get(key: string) { try { return new Uint8Array(await fs.readFile(this.safeKey(key))); } catch { return null; } }
  async head(key: string) { try { const m = JSON.parse(await fs.readFile(this.safeKey(key) + ".meta.json", "utf8")); return { key, sha256: m.sha256, bytes: m.bytes }; } catch { return null; } }
}

export interface TransferReceipt { objectKey: string; sha256: string; bytes: number; receivedAt: string }
export async function uploadWithResume(store: ObjectStore, key: string, bytes: Uint8Array, expectedSha?: string) {
  // Simple single-object put with hash verification; chunk manifests handled by transfer/checkpoints. Cloud multipart adapter can replace internals.
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (expectedSha && expectedSha !== sha) throw new Error("resume_hash_mismatch");
  const put = await store.put({ key, bytes, sha256: sha });
  return { ...put, receipt: { objectKey: key, sha256: put.sha256, bytes: put.bytes, receivedAt: new Date().toISOString() } satisfies TransferReceipt };
}
