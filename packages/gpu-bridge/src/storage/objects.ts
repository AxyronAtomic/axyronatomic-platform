import { createHash } from "node:crypto";
export interface ObjectPut { key: string; bytes: Uint8Array; sha256?: string; contentType?: string; meta?: Record<string,string> }
export interface ObjectStore { put(input: ObjectPut): Promise<{ key: string; sha256: string; bytes: number }>; get(key: string): Promise<Uint8Array | null>; head(key: string): Promise<{ key: string; sha256?: string; bytes?: number } | null>; }
export class InMemoryObjectStore implements ObjectStore {
  private m = new Map<string, { bytes: Uint8Array; sha256: string }>();
  async put(input: ObjectPut) { const sha = createHash("sha256").update(input.bytes).digest("hex"); if (input.sha256 && input.sha256 !== sha) throw new Error("object_sha_mismatch"); this.m.set(input.key, { bytes: input.bytes, sha256: sha }); return { key: input.key, sha256: sha, bytes: input.bytes.byteLength }; }
  async get(key: string) { return this.m.get(key)?.bytes ?? null; }
  async head(key: string) { const v = this.m.get(key); return v ? { key, sha256: v.sha256, bytes: v.bytes.byteLength } : null; }
}
