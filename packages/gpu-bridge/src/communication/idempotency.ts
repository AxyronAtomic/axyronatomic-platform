import { and, eq, lt } from "drizzle-orm";
import { protocolIdempotency } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import { canonicalize } from "./canonical.ts";

export type IdemClaim = { kind: "fresh" } | { kind: "replay"; status: number; body: unknown } | { kind: "conflict"; reason: string } | { kind: "processing" };

export function canonicalPayloadHash(payload: unknown) {
  // FNV-1a 64-bit style via BigInt for deterministic hash in Node/Web runtimes that support BigInt; used for equality checks, not crypto.
  const s = canonicalize(payload ?? null); let h = 14695981039346656037n;
  for (let i=0;i<s.length;i++) h = (h ^ BigInt(s.charCodeAt(i))) * 1099511628211n & ((1n<<64n)-1n);
  return h.toString(16).padStart(16, "0");
}

export function validateIdempotencyKey(idempotencyKey: string | undefined, requestId: string) {
  if (idempotencyKey && idempotencyKey !== requestId) return false;
  return true;
}

export function claimIdempotentRequest(db: AppDb, env: { workerSessionId: string; requestId: string; nonce: string; type: string; payload: unknown; idempotencyKey?: string }, opts: { ttlMs?: number; leaseMs?: number } = {}): IdemClaim {
  if (!validateIdempotencyKey(env.idempotencyKey, env.requestId)) return { kind: "conflict", reason: "idempotency_key_mismatch" };
  const ttlMs = opts.ttlMs ?? 24 * 3600_000; const leaseMs = opts.leaseMs ?? 60_000; const now = new Date();
  const pHash = canonicalPayloadHash(env.payload);
  // cleanup expired completed records only (safe)
  try { db.delete(protocolIdempotency).where(and(eq(protocolIdempotency.status, "completed" as any), lt(protocolIdempotency.expiresAt, now))).run(); } catch {}
  const existing = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).get();
  if (existing) {
    if (existing.payloadHash !== pHash || existing.nonce !== env.nonce || existing.messageType !== env.type) return { kind: "conflict", reason: "idempotency_payload_conflict" };
    if (existing.status === "completed") return { kind: "replay", status: existing.responseStatus, body: JSON.parse(existing.responseJson) };
    const leaseExpired = existing.expiresAt && existing.expiresAt < now;
    if (existing.status === "processing" && !leaseExpired) return { kind: "processing" };
    if (existing.status === "processing" && leaseExpired) {
      db.update(protocolIdempotency).set({ status: "processing" as any, expiresAt: new Date(now.getTime()+leaseMs), responseStatus: 202, responseJson: JSON.stringify({ ok:false,status:"processing_recovered" }) })
        .where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).run();
      return { kind: "fresh" };
    }
  }
  try {
    db.insert(protocolIdempotency).values({
      id: `${env.workerSessionId}:${env.requestId}`.slice(0,128), workerSessionId: env.workerSessionId, requestId: env.requestId, nonce: env.nonce,
      messageType: env.type, payloadHash: pHash, responseStatus: 202, responseJson: JSON.stringify({ ok:false,status:"processing" }),
      status: "processing" as any, createdAt: now, expiresAt: new Date(now.getTime()+leaseMs),
    }).run();
    return { kind: "fresh" };
  } catch {
    const again = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).get();
    if (!again) return { kind: "processing" };
    if (again.payloadHash !== pHash || again.nonce !== env.nonce || again.messageType !== env.type) return { kind: "conflict", reason: "idempotency_payload_conflict" };
    if (again.status === "completed") return { kind: "replay", status: again.responseStatus, body: JSON.parse(again.responseJson) };
    return { kind: "processing" };
  }
}

export function completeIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, status: number, body: unknown, ttlMs = 24*3600_000) {
  db.update(protocolIdempotency).set({ status: "completed" as any, responseStatus: status, responseJson: JSON.stringify(body), expiresAt: new Date(Date.now()+ttlMs) })
    .where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId))).run();
}

export function failIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, status: number, body: unknown, ttlMs = 10*60_000) {
  // Permanent errors should not remain processing; keep short TTL for retries/diagnosis.
  completeIdempotentRequest(db, workerSessionId, requestId, status, body, ttlMs);
}

export function consumeProtocolNonce(db: any, workerSessionId: string, nonce: string, requestId: string) {
  if (!workerSessionId || !nonce || !requestId) return false;
  const existing = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.nonce, nonce))).get();
  if (existing && existing.requestId !== requestId) return false;
  return true;
}
