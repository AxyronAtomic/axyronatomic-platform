import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { protocolIdempotency } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import type { BridgeProtocolEnvelope } from "../types.ts";
import { payloadHash } from "./protocol.ts";

export type IdempotencyClaim =
  | { kind: "fresh" }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict" }
  | { kind: "processing" };

function keyHash(workerSessionId: string, requestId: string) {
  return createHash("sha256").update(`${workerSessionId}:${requestId}`).digest("hex");
}

export function claimIdempotentRequest(db: AppDb, env: BridgeProtocolEnvelope, ttlMs = 24 * 3600_000): IdempotencyClaim {
  const workerSessionId = env.workerSessionId; const requestId = env.requestId; const nonce = env.nonce;
  const pHash = payloadHash(env.payload);
  const existing = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId))).get();
  if (existing) {
    if (existing.payloadHash !== pHash || existing.nonce !== nonce || existing.messageType !== env.type) return { kind: "conflict" };
    if (existing.status === "processing") return { kind: "processing" };
    return { kind: "replay", status: existing.responseStatus, body: JSON.parse(existing.responseJson) };
  }
  const now = new Date();
  try {
    db.insert(protocolIdempotency).values({
      id: keyHash(workerSessionId, requestId), workerSessionId, requestId, nonce, messageType: env.type,
      payloadHash: pHash, responseStatus: 202, responseJson: JSON.stringify({ ok: false, status: "processing" }),
      status: "processing", createdAt: now, expiresAt: new Date(now.getTime() + ttlMs),
    }).run();
    return { kind: "fresh" };
  } catch {
    const again = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId))).get();
    if (!again) return { kind: "processing" };
    if (again.payloadHash !== pHash || again.nonce !== nonce || again.messageType !== env.type) return { kind: "conflict" };
    if (again.status === "processing") return { kind: "processing" };
    return { kind: "replay", status: again.responseStatus, body: JSON.parse(again.responseJson) };
  }
}

export function completeIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, status: number, body: unknown) {
  db.update(protocolIdempotency).set({ status: "completed", responseStatus: status, responseJson: JSON.stringify(body) })
    .where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId))).run();
}

export function consumeProtocolNonce(db: AppDb, workerSessionId: string, nonce: string, requestId: string) {
  // Backward-compat wrapper: nonce uniqueness enforced by protocol_idempotency records in new flow.
  // Kept for tests/legacy callers; returns false only on obvious bad input.
  if (!workerSessionId || !nonce || !requestId) return false;
  const existing = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.nonce, nonce))).get();
  if (existing && existing.requestId !== requestId) return false;
  return true;
}
