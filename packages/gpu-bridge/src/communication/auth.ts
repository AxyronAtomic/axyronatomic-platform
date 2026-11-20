import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
export function generateWorkerToken() { return randomBytes(32).toString("hex"); }
export function hashWorkerToken(token: string) { return createHash("sha256").update(token).digest("hex"); }
export function verifyWorkerToken(token: string, hashHex: string) {
  const a = Buffer.from(hashWorkerToken(token));
  const b = Buffer.from(hashHex);
  return a.length === b.length && timingSafeEqual(a, b);
}
