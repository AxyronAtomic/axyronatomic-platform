import { randomUUID } from "node:crypto";
import { and, eq, lt, lte, gt, or } from "drizzle-orm";
import { protocolIdempotency, protocolReplayNonces } from "@axyron/db";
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
  | { kind: "fresh"; ownerToken: string; recovered?: boolean }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict"; reason: "idempotency_payload_conflict" | "idempotency_key_mismatch" | "idempotency_key_required" | "idempotency_nonce_conflict" }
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

function getSqlite(db: AppDb): any { return (db as any)._sqlite ?? (db as any).sqlite ?? null; }
function asImmediateTx<T>(db: AppDb, fn: () => T): T {
  const sqlite = getSqlite(db);
  if (!sqlite?.transaction) {
    throw new Error("idempotency_atomic_transaction_unavailable");
  }
  return sqlite.transaction(fn).immediate();
}

export async function claimIdempotentRequest(db: AppDb, env: IdempotencyEnv & { idempotencyKey?: string }, opts: IdempotencyPolicy = {}): Promise<IdemClaim> {
  const required = opts.requireIdempotencyKey ?? true;
  const keyCheck = validateIdempotencyKeyPolicy(env.idempotencyKey, env.requestId, required);
  if (!keyCheck.ok) return { kind: "conflict", reason: keyCheck.reason };
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS; const leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS; const nowMs = Date.now(); const now = new Date(nowMs);
  const pHash = await canonicalPayloadHash(env.payload);
  return asImmediateTx(db, () => {
    try { db.delete(protocolIdempotency).where(and(or(eq(protocolIdempotency.status, "completed" as any), eq(protocolIdempotency.status, "failed" as any)), lt(protocolIdempotency.recordExpiresAt as any, now))).run(); } catch {}
    const row = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).get();
    if (row) {
      if (row.nonce !== env.nonce) return { kind: "conflict", reason: "idempotency_nonce_conflict" } as IdemClaim;
      if (row.payloadHash !== pHash || row.messageType !== env.type) return { kind: "conflict", reason: "idempotency_payload_conflict" } as IdemClaim;
      if (row.status === "completed" || row.status === "failed") return { kind: "replay", status: row.responseStatus, body: safeJson(row.responseJson) } as IdemClaim;
      const leaseMsLeft = row.leaseExpiresAt ? row.leaseExpiresAt.getTime() - nowMs : -1;
      if (row.status === "processing" && leaseMsLeft > 0) return { kind: "processing", retryable: true } as IdemClaim;
      if (row.status === "processing" && leaseMsLeft <= 0) {
        const newOwner = ownerToken();
        const updated = db.update(protocolIdempotency).set({ ownerToken: newOwner, leaseExpiresAt: leaseExpiry(nowMs, leaseMs), recordExpiresAt: recordExpiry(nowMs, ttlMs), status: "processing" as any, updatedAt: now } as any)
          .where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId), eq(protocolIdempotency.status, "processing" as any), lte(protocolIdempotency.leaseExpiresAt as any, now))).run();
        return didChangeRows(updated)
          ? { kind: "fresh", ownerToken: newOwner, recovered: true } as IdemClaim
          : { kind: "processing", retryable: true } as IdemClaim;
      }
    }
    const newOwner = ownerToken();
    try {
      db.insert(protocolIdempotency).values({
        id: randomUUID(), workerSessionId: env.workerSessionId, requestId: env.requestId, nonce: env.nonce,
        messageType: env.type, payloadHash: pHash, responseStatus: 202, responseJson: JSON.stringify({ ok: false, status: "processing" }),
        status: "processing" as any, ownerToken: newOwner, leaseExpiresAt: leaseExpiry(nowMs, leaseMs), recordExpiresAt: recordExpiry(nowMs, ttlMs),
        createdAt: now, updatedAt: now, expiresAt: recordExpiry(nowMs, ttlMs) as any,
      } as any).run();
      return { kind: "fresh", ownerToken: newOwner, recovered: false } as IdemClaim;
    } catch {
      const nonceOwner = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.nonce, env.nonce))).get();
      if (nonceOwner && nonceOwner.requestId !== env.requestId) {
        return { kind: "conflict", reason: "idempotency_nonce_conflict" } as IdemClaim;
      }
      const again = db.select().from(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, env.workerSessionId), eq(protocolIdempotency.requestId, env.requestId))).get();
      if (!again) return { kind: "processing", retryable: true } as IdemClaim;
      if (again.nonce !== env.nonce) return { kind: "conflict", reason: "idempotency_nonce_conflict" } as IdemClaim;
      if (again.payloadHash !== pHash || again.messageType !== env.type) return { kind: "conflict", reason: "idempotency_payload_conflict" } as IdemClaim;
      if (again.status === "completed" || again.status === "failed") return { kind: "replay", status: again.responseStatus, body: safeJson(again.responseJson) } as IdemClaim;
      return { kind: "processing", retryable: true } as IdemClaim;
    }
  });
}

function safeJson(s: string) { try { return JSON.parse(s); } catch { return { ok: false, error: "corrupt_idempotent_response" }; } }

function didChangeRows(result: unknown): boolean {
  const outcome = result as { changes?: number; rowCount?: number } | null;
  return (outcome?.changes ?? outcome?.rowCount ?? 0) > 0;
}

/**
 * Executes SQLite report effects and stores the terminal idempotent response
 * under one BEGIN IMMEDIATE transaction. The callback must be synchronous and
 * must perform only database work on this SQLite connection.
 *
 * Nested controller/nonce transactions use SQLite savepoints; if the lease
 * check or terminal response update fails, the entire outer transaction rolls
 * back, including checkpoint/job mutations and nonce consumption.
 */
export function executeSqliteIdempotentEffect<T>(
  db: AppDb,
  workerSessionId: string,
  requestId: string,
  ownerTokenValue: string,
  operation: () => { status: number; body: unknown; value: T },
  ttlMs = DEFAULT_TTL_MS,
): { committed: true; status: number; body: unknown; value: T } | { committed: false } {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000) throw new Error("idempotency_policy_invalid");
  return asImmediateTx(db, () => {
    const now = new Date();
    const row = db.select().from(protocolIdempotency).where(and(
      eq(protocolIdempotency.workerSessionId, workerSessionId),
      eq(protocolIdempotency.requestId, requestId),
    )).get();
    if (!row || row.status !== "processing" || row.ownerToken !== ownerTokenValue ||
        !row.leaseExpiresAt || row.leaseExpiresAt <= now) return { committed: false } as const;

    const outcome = operation();
    const completedAt = new Date();
    const expiresAt = new Date(completedAt.getTime() + ttlMs);
    const updated = db.update(protocolIdempotency).set({
      status: "completed" as any,
      responseStatus: outcome.status,
      responseJson: JSON.stringify(outcome.body),
      ownerToken: null as any,
      leaseExpiresAt: null as any,
      recordExpiresAt: expiresAt,
      expiresAt: expiresAt as any,
      updatedAt: completedAt,
    } as any).where(and(
      eq(protocolIdempotency.workerSessionId, workerSessionId),
      eq(protocolIdempotency.requestId, requestId),
      eq(protocolIdempotency.ownerToken as any, ownerTokenValue),
      eq(protocolIdempotency.status, "processing" as any),
      gt(protocolIdempotency.leaseExpiresAt as any, completedAt),
    )).run();
    if (!didChangeRows(updated)) throw new Error("idempotency_lease_lost");
    return { committed: true, ...outcome } as const;
  });
}

/**
 * Returns true only when this owner successfully committed the terminal response.
 * A false result means the lease expired, ownership changed, or the row was already terminal.
 */
export function completeIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, ownerTokenValue: string, status: number, body: unknown, ttlMs = DEFAULT_TTL_MS): boolean {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  const result = db.update(protocolIdempotency).set({ status: "completed" as any, responseStatus: status, responseJson: JSON.stringify(body), ownerToken: null as any, leaseExpiresAt: null as any, recordExpiresAt: expiresAt, expiresAt: expiresAt as any, updatedAt: now } as any)
    .where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId), eq(protocolIdempotency.ownerToken as any, ownerTokenValue), eq(protocolIdempotency.status, "processing" as any), gt(protocolIdempotency.leaseExpiresAt as any, now))).run();
  return didChangeRows(result);
}

/** Returns true only when the current, unexpired owner successfully records the failure. */
export function failIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, ownerTokenValue: string, status: number, body: unknown, ttlMs = TERMINAL_ERROR_TTL_MS): boolean {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);
  const result = db.update(protocolIdempotency).set({ status: "failed" as any, responseStatus: status, responseJson: JSON.stringify(body), ownerToken: null as any, leaseExpiresAt: null as any, recordExpiresAt: expiresAt, expiresAt: expiresAt as any, updatedAt: now, lastError: typeof body === "object" && body && "error" in (body as any) ? String((body as any).error).slice(0, 200) : null } as any)
    .where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId), eq(protocolIdempotency.ownerToken as any, ownerTokenValue), eq(protocolIdempotency.status, "processing" as any), gt(protocolIdempotency.leaseExpiresAt as any, now))).run();
  return didChangeRows(result);
}

/**
 * Releases an idempotency claim only while its lease is still valid.
 * An expired owner must not delete a claim that may be reclaimed by another worker.
 */
export function abandonIdempotentRequest(db: AppDb, workerSessionId: string, requestId: string, ownerTokenValue: string): boolean {
  const now = new Date();
  const result = db.delete(protocolIdempotency).where(and(eq(protocolIdempotency.workerSessionId, workerSessionId), eq(protocolIdempotency.requestId, requestId), eq(protocolIdempotency.ownerToken as any, ownerTokenValue), eq(protocolIdempotency.status, "processing" as any), gt(protocolIdempotency.leaseExpiresAt as any, now))).run();
  return didChangeRows(result);
}

// Compatibility export backed by a separate durable nonce table so replay protection
// does not collide with the request/response idempotency lifecycle.
export function consumeProtocolNonce(db: any, workerSessionId: string, nonce: string, requestId: string, retentionMs = 10 * 60_000, allowSameRequestRetry = false) {
  if (!workerSessionId || !nonce || !requestId || !Number.isSafeInteger(retentionMs) || retentionMs < 60_000 || retentionMs > 24 * 60 * 60_000) return false;
  const now = new Date();
  try {
    return db.transaction((tx: any) => {
      tx.delete(protocolReplayNonces).where(lt(protocolReplayNonces.expiresAt, now)).run();
      const existing = tx.select().from(protocolReplayNonces).where(and(
        eq(protocolReplayNonces.workerSessionId, workerSessionId),
        eq(protocolReplayNonces.nonce, nonce),
      )).get();
      // The same request may reclaim an expired processing lease; a different
      // request must never reuse this worker nonce during the retention window.
      if (existing) return allowSameRequestRetry && existing.requestId === requestId;
      tx.insert(protocolReplayNonces).values({
        id: randomUUID(), workerSessionId, nonce, requestId,
        expiresAt: new Date(now.getTime() + retentionMs), createdAt: now,
      }).run();
      return true;
    });
  } catch {
    // Unique nonce collision or storage error: fail closed.
    return false;
  }
}
