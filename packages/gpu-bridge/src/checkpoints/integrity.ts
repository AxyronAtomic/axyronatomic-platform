import { createHash } from "node:crypto";
export function sha256Hex(buf: Buffer | Uint8Array | string) { return createHash("sha256").update(buf).digest("hex"); }
export function verifyCheckpoint(expectedSha256: string | undefined, actual: Buffer | Uint8Array | string) {
  if (!expectedSha256) return { ok: false, reason: "missing_expected_hash" as const };
  const actualHex = sha256Hex(actual);
  return actualHex === expectedSha256 ? { ok: true, actualHex } : { ok: false, reason: "hash_mismatch" as const, actualHex };
}
