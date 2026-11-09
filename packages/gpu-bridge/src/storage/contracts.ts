import type { ObjectStore } from "./objects.ts";
export interface PartUpload { partNumber: number; offset: number; bytes: Uint8Array; sha256: string }
export interface MultipartUpload { uploadId: string; key: string; parts: Array<{ partNumber: number; sha256: string; bytes: number; etag?: string }> }
export interface ObjectStorageProvider extends ObjectStore {
  initMultipart(key: string, meta?: Record<string,string>): Promise<{ uploadId: string; key: string }>;
  abortMultipart?(input: { uploadId: string; key: string }): Promise<void>;
  putPart(input: { uploadId: string; key: string; part: PartUpload }): Promise<{ partNumber: number; sha256: string; bytes: number }>;
  completeMultipart(input: { uploadId: string; key: string; parts: Array<{ partNumber: number; sha256: string }> }): Promise<{ key: string; sha256: string; bytes: number; manifestKey: string }>;
  getManifest(manifestKey: string): Promise<unknown | null>;
}
/**
 * Object storage contract:
 * - MockCloudObjectStorage is an in-memory test adapter only.
 * - S3CompatibleObjectStorage implements signed requests, SHA-256 metadata and multipart verification.
 * - A real provider account, credentials, worker/job authorization, lifecycle cleanup and provider integration
 *   tests are still required before production use.
 */
export class MockCloudObjectStorage implements ObjectStorageProvider {
  private objects = new Map<string, Uint8Array>();
  private metas = new Map<string, any>();
  private uploads = new Map<string, { key: string; parts: Map<number, Uint8Array> }>();
  async put(input: { key: string; bytes: Uint8Array; sha256?: string }) { const { sha256Hex } = await import("../checkpoints/integrity.ts"); const sha = sha256Hex(input.bytes); if (input.sha256 && input.sha256 !== sha) throw new Error("object_sha_mismatch"); this.objects.set(input.key, input.bytes); this.metas.set(input.key, { sha256: sha, bytes: input.bytes.byteLength }); return { key: input.key, sha256: sha, bytes: input.bytes.byteLength }; }
  async get(key: string) { return this.objects.get(key) ?? null; }
  async head(key: string) { const m = this.metas.get(key); return m ? { key, ...m } : null; }
  async initMultipart(key: string) { const uploadId = `up_${Date.now()}_${Math.random().toString(16).slice(2)}`; this.uploads.set(uploadId, { key, parts: new Map() }); return { uploadId, key }; }
  async abortMultipart(input: { uploadId: string; key: string }) {
    const upload = this.uploads.get(input.uploadId);
    if (!upload || upload.key !== input.key) return;
    this.uploads.delete(input.uploadId);
  }
  async putPart(input: { uploadId: string; key: string; part: PartUpload }) {
    const up = this.uploads.get(input.uploadId); if (!up || up.key !== input.key) throw new Error("upload_not_found");
    const { sha256Hex } = await import("../checkpoints/integrity.ts"); const sha = sha256Hex(input.part.bytes);
    if (sha !== input.part.sha256) throw new Error("part_sha_mismatch");
    up.parts.set(input.part.partNumber, input.part.bytes);
    return { partNumber: input.part.partNumber, sha256: sha, bytes: input.part.bytes.byteLength };
  }
  async completeMultipart(input: { uploadId: string; key: string; parts: Array<{ partNumber: number; sha256: string }> }) {
    const up = this.uploads.get(input.uploadId); if (!up) throw new Error("upload_not_found");
    const ordered = [...input.parts].sort((a,b)=>a.partNumber-b.partNumber);
    const bufs = ordered.map(p => { const b = up.parts.get(p.partNumber); if (!b) throw new Error("missing_part"); return b; });
    const total = bufs.reduce((n,b)=>n+b.byteLength,0); const joined = new Uint8Array(total); let off=0; for (const b of bufs){ joined.set(b, off); off+=b.byteLength; }
    const put = await this.put({ key: input.key, bytes: joined });
    const manifestKey = `${input.key}.manifest.json`;
    await this.put({ key: manifestKey, bytes: new TextEncoder().encode(JSON.stringify({ key: input.key, sha256: put.sha256, bytes: put.bytes, parts: ordered })) });
    this.uploads.delete(input.uploadId);
    return { key: input.key, sha256: put.sha256, bytes: put.bytes, manifestKey };
  }
  async getManifest(manifestKey: string) { const b = await this.get(manifestKey); return b ? JSON.parse(new TextDecoder().decode(b)) : null; }
}
