import { randomUUID } from "node:crypto";
import type { PgPool } from "@axyron/db";
import { canonicalize } from "../communication/canonical.ts";
import { sha256HexPortable } from "../communication/hash.ts";

export type PgIdemClaim =
  | { kind: "fresh"; ownerToken: string; recovered?: boolean }
  | { kind: "replay"; status: number; body: unknown }
  | { kind: "conflict"; reason: "idempotency_payload_conflict" | "idempotency_nonce_conflict" | "idempotency_key_required" | "idempotency_key_mismatch" }
  | { kind: "processing"; retryable: true };

export interface PgIdempotencyInput {
  workerSessionId: string;
  requestId: string;
  nonce: string;
  type: string;
  payload: unknown;
  idempotencyKey?: string;
}
export interface PgIdempotencyPolicy { requireIdempotencyKey?: boolean; ttlMs?: number; leaseMs?: number }

const DEFAULT_TTL_MS = 24 * 60 * 60_000;
const DEFAULT_LEASE_MS = 60_000;
const TERMINAL_ERROR_TTL_MS = 10 * 60_000;

function validInput(input: PgIdempotencyInput, required: boolean) {
  if (!input.idempotencyKey) return !required ? null : "idempotency_key_required" as const;
  if (input.idempotencyKey !== input.requestId) return "idempotency_key_mismatch" as const;
  return null;
}

/**
 * PostgreSQL implementation of the GPU Bridge idempotency state machine.
 * Every ownership transition is protected by a database transaction and row lock.
 * This module is a persistence primitive; route/controller integration is a separate gate.
 */
export async function claimPgIdempotentRequest(
  pool: PgPool,
  input: PgIdempotencyInput,
  policy: PgIdempotencyPolicy = {},
): Promise<PgIdemClaim> {
  const keyError = validInput(input, policy.requireIdempotencyKey ?? true);
  if (keyError) return { kind: "conflict", reason: keyError };
  if (!input.workerSessionId || !input.requestId || !input.nonce || !input.type) {
    throw new Error("idempotency_input_invalid");
  }
  const ttlMs = policy.ttlMs ?? DEFAULT_TTL_MS;
  const leaseMs = policy.leaseMs ?? DEFAULT_LEASE_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000 || !Number.isSafeInteger(leaseMs) || leaseMs < 1_000) {
    throw new Error("idempotency_policy_invalid");
  }
  const payloadHash = await sha256HexPortable(canonicalize(input.payload ?? null));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const now = new Date();
    await client.query(
      "DELETE FROM protocol_idempotency WHERE status IN ('completed','failed') AND COALESCE(record_expires_at, expires_at) < $1",
      [now],
    );
    const selected = await client.query(
      "SELECT * FROM protocol_idempotency WHERE worker_session_id=$1 AND request_id=$2 FOR UPDATE",
      [input.workerSessionId, input.requestId],
    );
    const row = selected.rows[0];
    if (row) {
      if (row.nonce !== input.nonce) {
        await client.query("COMMIT");
        return { kind: "conflict", reason: "idempotency_nonce_conflict" };
      }
      if (row.payload_hash !== payloadHash || row.message_type !== input.type) {
        await client.query("COMMIT");
        return { kind: "conflict", reason: "idempotency_payload_conflict" };
      }
      if (row.status === "completed" || row.status === "failed") {
        await client.query("COMMIT");
        return { kind: "replay", status: Number(row.response_status), body: row.response_json };
      }
      const leaseExpiry = row.lease_expires_at ? new Date(row.lease_expires_at).getTime() : 0;
      if (row.status === "processing" && leaseExpiry > now.getTime()) {
        await client.query("COMMIT");
        return { kind: "processing", retryable: true };
      }
      if (row.status === "processing") {
        const ownerToken = randomUUID();
        const updated = await client.query(
          `UPDATE protocol_idempotency
             SET owner_token=$3, lease_expires_at=$4, record_expires_at=$5, expires_at=$5, updated_at=$6
           WHERE worker_session_id=$1 AND request_id=$2 AND status='processing'
             AND (lease_expires_at IS NULL OR lease_expires_at <= $6)`,
          [input.workerSessionId, input.requestId, ownerToken, new Date(now.getTime() + leaseMs), new Date(now.getTime() + ttlMs), now],
        );
        await client.query("COMMIT");
        return updated.rowCount === 1 ? { kind: "fresh", ownerToken, recovered: true } : { kind: "processing", retryable: true };
      }
    }

    const ownerToken = randomUUID();
    const inserted = await client.query(
      `INSERT INTO protocol_idempotency
       (id,worker_session_id,request_id,nonce,message_type,payload_hash,response_status,response_json,status,owner_token,lease_expires_at,record_expires_at,created_at,updated_at,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,202,$7::jsonb,'processing',$8,$9,$10,$11,$11,$10)
       ON CONFLICT DO NOTHING`,
      [randomUUID(), input.workerSessionId, input.requestId, input.nonce, input.type, payloadHash,
        JSON.stringify({ ok: false, status: "processing" }), ownerToken,
        new Date(now.getTime() + leaseMs), new Date(now.getTime() + ttlMs), now],
    );
    if (inserted.rowCount === 1) {
      await client.query("COMMIT");
      return { kind: "fresh", ownerToken, recovered: false };
    }
    const collision = await client.query(
      "SELECT request_id, nonce, payload_hash, message_type, status, response_status, response_json FROM protocol_idempotency WHERE worker_session_id=$1 AND (request_id=$2 OR nonce=$3) FOR UPDATE",
      [input.workerSessionId, input.requestId, input.nonce],
    );
    await client.query("COMMIT");
    const sameRequest = collision.rows.find(x => x.request_id === input.requestId);
    if (collision.rows.some(x => x.nonce === input.nonce && x.request_id !== input.requestId)) {
      return { kind: "conflict", reason: "idempotency_nonce_conflict" };
    }
    if (sameRequest && (sameRequest.payload_hash !== payloadHash || sameRequest.message_type !== input.type)) {
      return { kind: "conflict", reason: "idempotency_payload_conflict" };
    }
    if (sameRequest && ["completed", "failed"].includes(sameRequest.status)) {
      return { kind: "replay", status: Number(sameRequest.response_status), body: sameRequest.response_json };
    }
    return { kind: "processing", retryable: true };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Runs the database side effect and records the idempotent response in one PostgreSQL
 * transaction. The callback MUST perform database work through the supplied transaction
 * client only; external network/GPU calls cannot be made exactly-once by a DB transaction.
 * Holding the idempotency row lock prevents lease reclamation while the effect is running.
 */
export async function executePgIdempotentEffect<T>(
  pool: PgPool,
  workerSessionId: string,
  requestId: string,
  ownerToken: string,
  operation: (client: any) => Promise<T>,
  responseFor: (value: T) => { status: number; body: unknown },
  ttlMs = DEFAULT_TTL_MS,
): Promise<{ committed: true; value: T } | { committed: false }> {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000) throw new Error("idempotency_policy_invalid");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const now = new Date();
    const selected = await client.query(
      "SELECT status, owner_token, lease_expires_at FROM protocol_idempotency WHERE worker_session_id=$1 AND request_id=$2 FOR UPDATE",
      [workerSessionId, requestId],
    );
    const row = selected.rows[0];
    if (!row || row.status !== "processing" || row.owner_token !== ownerToken ||
        !row.lease_expires_at || new Date(row.lease_expires_at).getTime() <= now.getTime()) {
      await client.query("ROLLBACK");
      return { committed: false };
    }
    const value = await operation(client);
    const response = responseFor(value);
    const completedAt = new Date();
    const updated = await client.query(
      `UPDATE protocol_idempotency
         SET status='completed', response_status=$5, response_json=$6::jsonb,
             owner_token=NULL, lease_expires_at=NULL, record_expires_at=$7,
             expires_at=$7, updated_at=$4
       WHERE worker_session_id=$1 AND request_id=$2 AND owner_token=$3
         AND status='processing' AND lease_expires_at > $4`,
      [workerSessionId, requestId, ownerToken, completedAt, response.status,
        JSON.stringify(response.body), new Date(completedAt.getTime() + ttlMs)],
    );
    if (updated.rowCount !== 1) throw new Error("idempotency_lease_lost");
    await client.query("COMMIT");
    return { committed: true, value };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function completePgIdempotentRequest(
  pool: PgPool, workerSessionId: string, requestId: string, ownerToken: string,
  status: number, body: unknown, ttlMs = DEFAULT_TTL_MS,
): Promise<boolean> {
  const now = new Date();
  const result = await pool.query(
    `UPDATE protocol_idempotency
       SET status='completed', response_status=$5, response_json=$6::jsonb,
           owner_token=NULL, lease_expires_at=NULL, record_expires_at=$7, expires_at=$7, updated_at=$4
     WHERE worker_session_id=$1 AND request_id=$2 AND owner_token=$3
       AND status='processing' AND lease_expires_at > $4`,
    [workerSessionId, requestId, ownerToken, now, status, JSON.stringify(body), new Date(now.getTime() + ttlMs)],
  );
  return result.rowCount === 1;
}

export async function failPgIdempotentRequest(
  pool: PgPool, workerSessionId: string, requestId: string, ownerToken: string,
  status: number, body: unknown, ttlMs = TERMINAL_ERROR_TTL_MS,
): Promise<boolean> {
  const now = new Date();
  const error = body && typeof body === "object" && "error" in body ? String((body as any).error).slice(0, 200) : null;
  const result = await pool.query(
    `UPDATE protocol_idempotency
       SET status='failed', response_status=$5, response_json=$6::jsonb, last_error=$7,
           owner_token=NULL, lease_expires_at=NULL, record_expires_at=$8, expires_at=$8, updated_at=$4
     WHERE worker_session_id=$1 AND request_id=$2 AND owner_token=$3
       AND status='processing' AND lease_expires_at > $4`,
    [workerSessionId, requestId, ownerToken, now, status, JSON.stringify(body), error, new Date(now.getTime() + ttlMs)],
  );
  return result.rowCount === 1;
}

export async function consumePgProtocolNonce(
  pool: PgPool, workerSessionId: string, nonce: string, requestId: string, retentionMs = 10 * 60_000,
  allowSameRequestRetry = false,
): Promise<boolean> {
  if (!workerSessionId || !nonce || !requestId || !Number.isSafeInteger(retentionMs) || retentionMs < 60_000 || retentionMs > 24 * 60 * 60_000) return false;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const now = new Date();
    await client.query("DELETE FROM protocol_replay_nonces WHERE expires_at < $1", [now]);
    const inserted = await client.query(
      `INSERT INTO protocol_replay_nonces(id,worker_session_id,nonce,request_id,expires_at,created_at)
       VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(worker_session_id,nonce) DO NOTHING`,
      [randomUUID(), workerSessionId, nonce, requestId, new Date(now.getTime() + retentionMs), now],
    );
    if (inserted.rowCount === 1) {
      await client.query("COMMIT");
      return true;
    }
    const existing = await client.query(
      "SELECT request_id, expires_at FROM protocol_replay_nonces WHERE worker_session_id=$1 AND nonce=$2 FOR UPDATE",
      [workerSessionId, nonce],
    );
    const row = existing.rows[0];
    const accepted = allowSameRequestRetry && !!row && row.request_id === requestId && new Date(row.expires_at).getTime() > now.getTime();
    await client.query("COMMIT");
    return accepted;
  } catch (error) {
    // A replay is a domain result (false); a database/transaction failure is not.
    // Propagate infrastructure failures so callers return a retryable server error
    // instead of misclassifying an unavailable PostgreSQL instance as a replay.
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
