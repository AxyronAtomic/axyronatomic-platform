import { randomUUID } from "node:crypto";
import type { PgPool } from "@axyron/db";
import { actionForMessageType } from "../communication/protocol.ts";
import {
  claimPgIdempotentRequest, consumePgProtocolNonce, executePgIdempotentEffect,
  failPgIdempotentRequest,
} from "./postgres-idempotency.ts";

export interface PgWorkerReportEnvelope {
  workerSessionId: string;
  requestId: string;
  nonce: string;
  type: string;
  jobId?: string;
  payload: unknown;
}

const transitions: Record<string, readonly string[]> = {
  queued: ["assigned", "canceled", "failed"],
  assigned: ["assigned", "running", "checkpointing", "paused", "recoverable", "canceled", "failed"],
  running: ["running", "checkpointing", "paused", "recoverable", "completed", "failed", "canceled"],
  checkpointing: ["checkpointing", "running", "paused", "recoverable", "completed", "failed", "canceled"],
  paused: ["paused", "assigned", "running", "canceled", "failed"],
  recoverable: ["recoverable", "assigned", "running", "canceled", "failed"],
  completed: ["completed"], failed: ["failed"], canceled: ["canceled"],
};

function targetStatus(type: string) {
  return type === "job.complete" ? "completed"
    : type === "job.fail" ? "failed"
    : type === "job.accept" || type === "job.report" ? "running"
    : type === "job.cancel" ? "canceled" : null;
}

export async function processPgWorkerReport(
  pool: PgPool,
  env: PgWorkerReportEnvelope,
  idempotencyKey: string | undefined,
): Promise<{ kind: "response"; status: number; body: unknown } | { kind: "conflict"; reason: string } | { kind: "processing" }> {
  const claim = await claimPgIdempotentRequest(pool, {
    workerSessionId: env.workerSessionId, requestId: env.requestId, nonce: env.nonce,
    type: env.type, payload: env.payload, idempotencyKey,
  }, { requireIdempotencyKey: true });

  if (claim.kind === "replay") return { kind: "response", status: claim.status, body: claim.body };
  if (claim.kind === "conflict") return { kind: "conflict", reason: claim.reason };
  if (claim.kind === "processing") return { kind: "processing" };

  const ownerToken = claim.ownerToken;
  try {
    // Durable replay nonce is independent of response-retention cleanup.
    if (!await consumePgProtocolNonce(pool, env.workerSessionId, env.nonce, env.requestId, undefined, claim.recovered === true)) {
      const body = { ok: false, error: "replay_detected", requestId: env.requestId };
      await failPgIdempotentRequest(pool, env.workerSessionId, env.requestId, ownerToken, 409, body);
      return { kind: "response", status: 409, body };
    }

    const committed = await executePgIdempotentEffect(
      pool, env.workerSessionId, env.requestId, ownerToken,
      async (client) => {
        const now = new Date();
        const worker = await client.query(
          `SELECT id FROM worker_sessions WHERE id=$1 AND status IN ('registered','active')
             AND token_hash IS NOT NULL AND token_revoked_at IS NULL
             AND (token_expires_at IS NULL OR token_expires_at > $2) FOR UPDATE`,
          [env.workerSessionId, now],
        );
        if (worker.rowCount !== 1) throw new Error("worker_not_authorized");

        if (!env.jobId) return { accepted: true };
        const action = actionForMessageType(env.type as any);
        const auth = await client.query(
          `SELECT id, actions_json FROM job_authorizations
             WHERE worker_session_id=$1 AND job_id=$2 AND revoked_at IS NULL AND expires_at > $3
             ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
          [env.workerSessionId, env.jobId, now],
        );
        if (auth.rowCount !== 1) throw new Error("job_authorization_missing_or_expired");
        const actions = auth.rows[0].actions_json;
        const allowed = Array.isArray(actions) ? actions : JSON.parse(actions);
        if (!allowed.includes(action)) throw new Error("action_not_authorized");

        const jobResult = await client.query(
          "SELECT id, status, worker_session_id FROM training_jobs WHERE id=$1 FOR UPDATE",
          [env.jobId],
        );
        const job = jobResult.rows[0];
        if (!job) throw new Error("job_not_found");
        if (job.worker_session_id && job.worker_session_id !== env.workerSessionId) throw new Error("job_not_assigned_to_worker");

        if (env.type === "job.checkpoint") {
          const p = env.payload;
          if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("checkpoint_payload_invalid");
          const checkpoint = p as Record<string, unknown>;
          if (checkpoint.step !== undefined && (!Number.isSafeInteger(checkpoint.step) || Number(checkpoint.step) < 0)) throw new Error("checkpoint_step_invalid");
          if (checkpoint.uri !== undefined && (typeof checkpoint.uri !== "string" || checkpoint.uri.length < 1 || checkpoint.uri.length > 2048 || /[\0\r\n]/.test(checkpoint.uri))) throw new Error("checkpoint_uri_invalid");
          if (checkpoint.sha256 !== undefined && (typeof checkpoint.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(checkpoint.sha256))) throw new Error("checkpoint_hash_invalid");
          if (checkpoint.bytes !== undefined && (!Number.isSafeInteger(checkpoint.bytes) || Number(checkpoint.bytes) < 1 || Number(checkpoint.bytes) > 1024*1024*1024*64)) throw new Error("checkpoint_size_invalid");
          if (!transitions[job.status]?.includes("checkpointing")) throw new Error("invalid_job_transition");
          const checkpointId = randomUUID();
          await client.query(
            `INSERT INTO training_checkpoints(id,job_id,step,uri,sha256,bytes,verified,transferred,meta_json,created_at)
             VALUES($1,$2,$3,$4,$5,$6,false,false,$7::jsonb,$8)`,
            [checkpointId, env.jobId, checkpoint.step ?? null, checkpoint.uri ?? null, checkpoint.sha256 ?? null, checkpoint.bytes ?? null,
              checkpoint.meta === undefined ? null : JSON.stringify(checkpoint.meta), now],
          );
          const changed = await client.query(
            `UPDATE training_jobs SET status='checkpointing', worker_session_id=COALESCE(worker_session_id,$5),
                  last_checkpoint_id=$3, updated_at=$4
              WHERE id=$1 AND status=$2 AND (worker_session_id IS NULL OR worker_session_id=$5)`,
            [env.jobId, job.status, checkpointId, now, env.workerSessionId],
          );
          if (changed.rowCount !== 1) throw new Error("job_checkpoint_conflict");
        } else {
          const next = targetStatus(env.type);
          if (next) {
            if (!transitions[job.status]?.includes(next)) throw new Error("invalid_job_transition");
            const payload = env.payload && typeof env.payload === "object" ? env.payload as any : {};
            const changed = await client.query(
              `UPDATE training_jobs SET status=$3, metrics_json=$4::jsonb, error=$5, updated_at=$6
                WHERE id=$1 AND status=$2 AND (worker_session_id IS NULL OR worker_session_id=$7)`,
              [env.jobId, job.status, next, JSON.stringify(env.payload ?? {}), typeof payload.error === "string" ? payload.error : null, now, env.workerSessionId],
            );
            if (changed.rowCount !== 1) throw new Error("job_status_conflict");
          }
        }
        return { accepted: true };
      },
      () => ({ status: 200, body: { ok: true, accepted: true, requestId: env.requestId, idempotent: true } }),
    );
    if (!committed.committed) return { kind: "processing" };
    return { kind: "response", status: 200, body: { ok: true, accepted: true, requestId: env.requestId, idempotent: true } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = /not_found/.test(message) ? 404
      : /expired/.test(message) ? 410
      : /invalid_|job_id_required/.test(message) ? 400
      : /not_authorized|not_assigned|action_not_authorized|worker_/.test(message) ? 403
      : /conflict|lease_lost/.test(message) ? 409 : 503;
    if (status < 500) {
      try {
        await failPgIdempotentRequest(pool, env.workerSessionId, env.requestId, ownerToken, status, { ok: false, error: message });
      } catch { /* preserve original error; a failed DB must remain retryable */ }
    }
    throw error;
  }
}
