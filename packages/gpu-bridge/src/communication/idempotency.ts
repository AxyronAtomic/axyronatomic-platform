import { randomUUID } from "node:crypto";
import { and, eq, lt, or, isNull } from "drizzle-orm";
import { protocolIdempotency } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import { canonicalize } from "./canonical.ts";
import { sha256HexPortable } from "./hash.ts";

/**
 * Durable idempotency with explicit processing lease + owner fencing token (SQLite dev implementation).
 * - lease_expires_at: processing owner lease; only current owner may complete/fail.
 * - record_expires_at: retention/cleanup window; independent from lease.
 * - Distributed PostgreSQL multi-instance atomicity NOT validated here. PG path must use transactional
 *   claim (INSERT/UPDATE ... WHERE owner/lease conditions / FOR UPDATE SKIP LOCKED) and same semantics.
 */
export type IdemClaim =
  | { kind: "fresh"; ownerToken: string }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict"; reason: "idempotency_payload_conflict" | "idempotency_key_mismatch" | "idempotency_nonce_conflict" }
  | { kind: "processing"; retryable: boolean };

export interface IdempotencyEnv { workerSessionId: string; requestId: string; nonce: string; type: string; payload: unknown }
export interface IdempotencyPolicy { requireIdempotencyKey?: boolean; ttlMs?: number; leaseMs?: number }

const DEFAULT_TTL_MS = 24 * 3600_000;
const DEFAULT_LEASE_MS = 60_000;
const TERMINAL_ERROR_TTL_MS = 10 * 60_000;

export async function canonicalPayloadHash(payload: unknown): Promise<string> {
  return sha256HexPortable(canonicalize(payload ?? null));
}

/** Worker protocol policy: Idempotency-Key header is required for mutating/report operations and MUST equal requestId. */
export function validateIdempotencyKeyPolicy(idempotencyKey: string | undefined, requestId: string, required = true): { ok: true } | { ok: false; reason: "idempotency_key_required" | "idempotency_key_mismatch" } {
  if (!idempotencyKey) return required ? { ok: false, reason: "idempotency_key_required" } : { ok: true };
  if (idempotencyKey !== requestId) return { ok: false, reason: "idempotency_key_mismatch" };
  return { ok: true };
}

function ownerToken() { return randomUUID(); }
function leaseExpiry(now: number, leaseMs: number) { return new Date(now + leaseMs); }
function recordExpiry(now: number, ttlMs: number) { return new Date(now + ttlMs); }

export async function claimIdempotentRequest(db: AppDb, env: IdempotencyEnv & { idempotencyKey?: string }, opts: IdempotencyPolicy = {}): Promise<IdemClaim> {
  const required = opts.requireIdempotencyKey ?? true;
  const keyCheck = validateIdempotencyKeyPolicy(env.idempotencyKey, env.requestId, required);
  if (!keyCheck.ok) return { kind: "conflict", reason: keyCheck.reason === "idempotency_key_mismatch" ? "idempotency_key_mismatch" : "idempotency_key_mismatch" };
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS; const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS; const nowMs = Date.now(); const now = new Date(nowMs);
  const pHash = await canonicalPayloadHash(env.payload);
  // Cleanup expired retained completed/failed records only (never delete active processing by lease here except by lease recovery rules).
  try { db.delete(protocolIdempotency).where(and(or(eq(protocolIdempotency.status, "completed" as any), eq(protocolIdempotency.status, "failed" as any)), lt(protocolIdempotency.recordExpiresAt as any, now))).run(); } catch {}
  const row = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).get();
  if (row) {
    // Nonce reuse across different requestId is rejected by unique index; same request must keep same identity.
    if (row.nonce !== env.nonce) return { kind: "conflict", reason: "idempotency_nonce_conflict" };
    if (row.payloadHash !== pHash || row.messageType !== env.type) return { kind: "conflict", reason: "idempotency_payload_conflict" };
    if (row.status === "completed" || row.status === "failed") return { kind: "replay", status: row.responseStatus, body: safeJson(row.responseJson) };
    const leaseMsLeft = row.leaseExpiresAt ? row.leaseExpiresAt.getTime() - nowMs : -1;
    if (row.status === "processing" && leaseMsLeft > 0) return { kind: "processing", retryable: true };
    if (row.status === "processing" && leaseMsLeft <= 0) {
      // Conservative recovery: acquire new owner only if still expired processing for same identity. SQLite serializes in process; PG must use conditional update/fencing.
      const newOwner = ownerToken();
      const updated = db.update(protocolIdempotency).set({ ownerToken: newOwner, leaseExpiresAt: leaseExpiry(nowMs, leaseMs), recordExpiresAt: recordExpiry(nowMs, ttlMs), status: "processing" as any, updatedAt: now } as any)
        .where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId), eq(protocolIdempotency.status, "processing" as any), lt(protocolIdempotency.leaseExpiresAt as any, now))).run();
      if ((updated as any)?.changes > 0) return { kind: "fresh", ownerToken: newOwner };
      return { kind: "processing", retryable: true };
    }
  }
  const newOwner = ownerToken();
  try {
    db.insert(protocolIdempotency).values({
      id: randomUUID(), workerSessionId: env.workerSessionId, requestId: env.requestId, nonce: env.nonce,
      messageType: env.type, payloadHash: pHash, responseStatus: 202, responseJson: JSON.stringify({ ok: false, status: "processing" }),
      status: "processing" as any, ownerToken: newOwner, leaseExpiresAt: leaseExpiry(nowMs, leaseMs), recordExpiresAt: recordExpiry(nowMs, ttlMs),
      createdAt: now, updatedAt: now, expiresAt: recordExpiry(nowMs, ttlMs) as any, // legacy compat
    } as any).run();
    return { kind: "fresh", ownerToken: newOwner };
  } catch {
    const again = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).get();
    if (!again) return { kind: "processing", retryable: true };
    if (again.nonce !== env.nonce) return { kind: "conflict", reason: "idempotency_nonce_conflict" };
    if (again.payloadHash !== pHash || again.messageType !== env.type) return { kind: "conflict", reason: "idempotency_payload_conflict" };
    if (again.status === "completed" || again.status === "failed") return { kind: "replay", status: again.responseStatus, body: safeJson(again.responseJson) };
    return { kind: "processing", retryable: true };
  }
}

function safeJson(s: string) { try { return JSON.parse(s); } catch { return { ok: false, error: "corrupt_idempotent_response" }; } }

export function completeIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, ownerTokenValue: string, status: number, body: unknown, ttlMs = DEFAULT_TTL_MS) {
  const now = new Date();
  db.update(protocolIdempotency).set({ status: "completed" as any, responseStatus: status, responseJson: JSON.stringify(body), ownerToken: null as any, leaseExpiresAt: null as any, recordExpiresAt: new Date(Date.now() + ttlMs), expiresAt: new Date(Date.now() + ttlMs) as any, updatedAt: now } as any)
    .where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId), eq(protocolIdempotency.ownerToken as any, ownerTokenValue), eq(protocolIdempotency.status, "processing" as any))).run();
}

export function failIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, ownerTokenValue: string, status: number, body: unknown, ttlMs = TERMINAL_ERROR_TTL_MS) {
  const now = new Date();
  db.update(protocolIdempotency).set({ status: "failed" as any, responseStatus: status, responseJson: JSON.stringify(body), ownerToken: null as any, leaseExpiresAt: null as any, recordExpiresAt: new Date(Date.now() + ttlMs), expiresAt: new Date(Date.now() + ttlMs) as any, updatedAt: now, lastError: typeof body === "object" && body && "error" in (body as any) ? String((body as any).error).slice(0, 200) : null } as any)
    .where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId), eq(protocolIdempotency.ownerToken as any, ownerTokenValue), eq(protocolIdempotency.status, "processing" as any))).run();
}

export function abandonIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, ownerTokenValue: string) {
  // Used only when authorization fails before mutation and we want to avoid poisoning the key for a later legitimate caller.
  // Safe only for owner; leaves no terminal response but releases processing row so same identity can be retried if appropriate by caller policy.
  const now = new Date();
  db.delete(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId), eq(protocolIdempotency.ownerToken as any, ownerTokenValue), eq(protocolIdempotency.status, "processing" as any))).run();
  void now;
}

// Compatibility export name kept; prefer claimIdempotentRequest/complete/fail.
export function consumeProtocolNonce(db: any, workerSessionId: string, nonce: string, requestId: string) {
  if (!workerSessionId || !nonce || !requestId) return false;
  const existing = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.nonce, nonce))).get();
  if (existing && existing.requestId !== requestId) return false;
  return true;
}
