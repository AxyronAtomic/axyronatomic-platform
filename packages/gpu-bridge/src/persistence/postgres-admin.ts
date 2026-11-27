import { randomUUID } from "node:crypto";
import type { NativeModelConfig } from "../types.ts";
import { validateNativeModelConfig } from "../experiments/config.ts";
import { validateAllowedActions } from "../communication/protocol.ts";
import { validateTtlMinutes } from "../controller/portable.ts";

type PgPoolLike = {
  connect(): Promise<{
    query(sql: string, values?: unknown[]): Promise<{ rowCount: number | null; rows: any[] }>;
    release(): void;
  }>;
};

/** Creates a worker session and its audit event atomically in PostgreSQL. */
export async function createPgWorker(
  pool: PgPoolLike,
  actorUserId: string,
  input: { provider: string; label: string; capabilities?: string[] },
) {
  // Keep the public admin provider value aligned with the GPU.ai integration.
  const allowed = ["gpu.ai", "onlinegpu", "colab", "kaggle", "runpod_training", "local", "other"];
  if (typeof input.provider !== "string" || !allowed.includes(input.provider)) throw new Error("worker_provider_invalid");
  if (typeof input.label !== "string" || !input.label.trim() || input.label.length > 160) throw new Error("worker_label_invalid");
  if (input.capabilities !== undefined && (!Array.isArray(input.capabilities) || input.capabilities.length > 64 || input.capabilities.some((v) => typeof v !== "string" || v.length > 96))) {
    throw new Error("worker_capabilities_invalid");
  }

  const client = await pool.connect();
  const id = randomUUID();
  const now = new Date();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO worker_sessions
        (id, provider, label, status, readiness, capabilities_json, created_at, updated_at)
       VALUES ($1,$2,$3,'pending','simulated',$4::jsonb,$5,$5)`,
      [id, input.provider.trim(), input.label.trim(), JSON.stringify(input.capabilities ?? []), now],
    );
    await client.query(
      `INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, meta_json, created_at)
       VALUES ($1,$2,'gpu_bridge.worker_created','worker_session',$3,$4::jsonb,$5)`,
      [randomUUID(), actorUserId, id, JSON.stringify({ provider: input.provider.trim() }), now],
    );
    await client.query("COMMIT");
    return { id };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/** Registers a worker with a pre-hashed token; raw credentials never enter PostgreSQL. */
export async function registerPgWorkerSession(
  pool: PgPoolLike,
  id: string,
  hardware: unknown,
  tokenHash: string,
  tokenTtlHours = 24,
) {
  if (!Number.isInteger(tokenTtlHours) || tokenTtlHours < 1 || tokenTtlHours > 168) throw new Error("invalid_token_ttl");
  if (typeof tokenHash !== "string" || !/^[a-f0-9]{64}$/i.test(tokenHash)) throw new Error("worker_token_hash_invalid");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + tokenTtlHours * 3_600_000);
  const result = await pool.connect();
  try {
    const updated = await result.query(
      `UPDATE worker_sessions
       SET status='registered', readiness='prepared', hardware_json=$2::jsonb,
           token_hash=$3, token_expires_at=$4, token_revoked_at=NULL,
           last_heartbeat_at=$5, updated_at=$5
       WHERE id=$1 AND status <> 'revoked'`,
      [id, JSON.stringify(hardware ?? {}), tokenHash, expiresAt, now],
    );
    if (updated.rowCount !== 1) throw new Error("worker_not_found_or_revoked");
    return { expiresAt };
  } finally {
    result.release();
  }
}


/** Revokes a worker and every outstanding job authorization atomically. */
export async function revokePgWorkerSession(pool: PgPoolLike, actorUserId: string, workerSessionId: string) {
  const client = await pool.connect();
  const now = new Date();
  try {
    await client.query("BEGIN");
    const worker = await client.query(
      "SELECT id FROM worker_sessions WHERE id=$1 FOR UPDATE",
      [workerSessionId],
    );
    if (worker.rowCount !== 1) throw new Error("worker_not_found");
    await client.query(
      `UPDATE worker_sessions
       SET status='revoked', token_revoked_at=$2, updated_at=$2
       WHERE id=$1`,
      [workerSessionId, now],
    );
    await client.query(
      `UPDATE job_authorizations SET revoked_at=$2
       WHERE worker_session_id=$1 AND revoked_at IS NULL`,
      [workerSessionId, now],
    );
    await client.query(
      `INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, created_at)
       VALUES ($1,$2,'gpu_bridge.worker_revoked','worker_session',$3,$4)`,
      [randomUUID(), actorUserId, workerSessionId, now],
    );
    await client.query("COMMIT");
    return { ok: true };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/** Rotates a worker credential once and revokes all prior job authorizations. */
export async function rotatePgWorkerSessionToken(
  pool: PgPoolLike,
  actorUserId: string,
  workerSessionId: string,
  ttlHours = 24,
) {
  if (!Number.isInteger(ttlHours) || ttlHours < 1 || ttlHours > 168) throw new Error("invalid_token_ttl");
  const { generateWorkerToken, hashWorkerToken } = await import("../communication/auth.ts");
  const token = generateWorkerToken();
  const tokenHash = hashWorkerToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlHours * 3_600_000);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const worker = await client.query(
      "SELECT id, status, token_revoked_at FROM worker_sessions WHERE id=$1 FOR UPDATE",
      [workerSessionId],
    );
    if (worker.rowCount !== 1 || worker.rows[0].status === "revoked" || worker.rows[0].token_revoked_at) {
      throw new Error("worker_not_authorized");
    }
    await client.query(
      `UPDATE worker_sessions
       SET token_hash=$2, token_expires_at=$3, token_revoked_at=NULL,
           token_rotated_at=$4, updated_at=$4
       WHERE id=$1`,
      [workerSessionId, tokenHash, expiresAt, now],
    );
    await client.query(
      `UPDATE job_authorizations SET revoked_at=$2
       WHERE worker_session_id=$1 AND revoked_at IS NULL`,
      [workerSessionId, now],
    );
    await client.query(
      `INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, created_at)
       VALUES ($1,$2,'gpu_bridge.worker_token_rotated','worker_session',$3,$4)`,
      [randomUUID(), actorUserId, workerSessionId, now],
    );
    await client.query("COMMIT");
    return { token, expiresAt };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}


/** Authorizes one worker for one non-terminal job, with a conditional assignment claim. */
export async function authorizePgJobForWorker(
  pool: PgPoolLike,
  actorUserId: string,
  jobId: string,
  workerSessionId: string,
  ttlMinutes = 120,
  actions = ["poll", "heartbeat", "report", "checkpoint", "complete", "fail", "cancel", "accept"],
) {
  validateTtlMinutes(ttlMinutes);
  const safeActions = validateAllowedActions(actions);
  const client = await pool.connect();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMinutes * 60_000);
  const authorizationId = randomUUID();
  try {
    await client.query("BEGIN");
    const worker = await client.query(
      `SELECT id,status,token_hash,token_expires_at,token_revoked_at
         FROM worker_sessions WHERE id=$1 FOR UPDATE`,
      [workerSessionId],
    );
    const w = worker.rows[0];
    if (!w || !["registered", "active"].includes(w.status) || !w.token_hash || w.token_revoked_at) throw new Error("worker_not_authorized");
    if (w.token_expires_at && new Date(w.token_expires_at).getTime() <= now.getTime()) throw new Error("worker_token_expired");
    const jobResult = await client.query(
      "SELECT id,status,worker_session_id FROM training_jobs WHERE id=$1 FOR UPDATE",
      [jobId],
    );
    const job = jobResult.rows[0];
    if (!job) throw new Error("job_not_found");
    if (["completed", "failed", "canceled"].includes(job.status)) throw new Error("job_not_authorizable");
    if (job.worker_session_id && job.worker_session_id !== workerSessionId) throw new Error("job_already_assigned");
    const nextStatus = job.status === "queued" ? "assigned" : job.status;
    const claimed = await client.query(
      `UPDATE training_jobs SET worker_session_id=$2,status=$3,updated_at=$4
        WHERE id=$1 AND status=$5 AND (worker_session_id IS NULL OR worker_session_id=$2)`,
      [jobId, workerSessionId, nextStatus, now, job.status],
    );
    if (claimed.rowCount !== 1) throw new Error("job_claim_conflict");
    const existing = await client.query(
      `SELECT id FROM job_authorizations
        WHERE job_id=$1 AND worker_session_id=$2 AND revoked_at IS NULL AND expires_at > $3
        LIMIT 1 FOR UPDATE`,
      [jobId, workerSessionId, now],
    );
    if (existing.rowCount) throw new Error("job_authorization_already_active");
    await client.query(
      `INSERT INTO job_authorizations(id,job_id,worker_session_id,actions_json,expires_at,created_at)
       VALUES($1,$2,$3,$4::jsonb,$5,$6)`,
      [authorizationId, jobId, workerSessionId, JSON.stringify(safeActions), expiresAt, now],
    );
    await client.query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
       VALUES($1,$2,'gpu_bridge.job_authorized','training_job',$3,$4::jsonb,$5)`,
      [randomUUID(), actorUserId, jobId, JSON.stringify({ workerSessionId }), now],
    );
    await client.query("COMMIT");
    return { id: authorizationId, expiresAt };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

const PG_JOB_TRANSITIONS: Record<string, readonly string[]> = {
  queued: ["assigned", "canceled", "failed"],
  assigned: ["assigned", "running", "checkpointing", "paused", "recoverable", "canceled", "failed"],
  running: ["running", "checkpointing", "paused", "recoverable", "completed", "failed", "canceled"],
  checkpointing: ["checkpointing", "running", "paused", "recoverable", "completed", "failed", "canceled"],
  paused: ["paused", "assigned", "running", "canceled", "failed"],
  recoverable: ["recoverable", "assigned", "running", "canceled", "failed"],
  completed: ["completed"], failed: ["failed"], canceled: ["canceled"],
};

/** Admin status mutation with transition validation and compare-and-set semantics. */
export async function updatePgJobStatus(
  pool: PgPoolLike,
  jobId: string,
  status: string,
  patch: { metrics?: unknown; error?: string } = {},
) {
  const client = await pool.connect();
  const now = new Date();
  try {
    await client.query("BEGIN");
    const current = await client.query("SELECT id,status FROM training_jobs WHERE id=$1 FOR UPDATE", [jobId]);
    const job = current.rows[0];
    if (!job) throw new Error("job_not_found");
    if (!PG_JOB_TRANSITIONS[job.status]?.includes(status)) throw new Error("invalid_job_transition");
    const updated = await client.query(
      `UPDATE training_jobs SET status=$3,
         metrics_json=CASE WHEN $4::jsonb IS NULL THEN metrics_json ELSE $4::jsonb END,
         error=CASE WHEN $5::text IS NULL THEN error ELSE $5 END,updated_at=$6 WHERE id=$1 AND status=$2`,
      [jobId, job.status, status, patch.metrics === undefined ? null : JSON.stringify(patch.metrics), patch.error ?? null, now],
    );
    if (updated.rowCount !== 1) throw new Error("job_status_conflict");
    await client.query("COMMIT");
    return { ok: true, status };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}


/** Records a checkpoint and advances its job atomically after checking worker authorization. */
export async function recordPgCheckpoint(
  pool: PgPoolLike,
  actorUserId: string,
  input: {
    jobId: string; workerSessionId: string; step?: number; uri?: string;
    sha256?: string; bytes?: number; meta?: unknown;
  },
) {
  if (input.step !== undefined && (!Number.isSafeInteger(input.step) || input.step < 0)) throw new Error("checkpoint_step_invalid");
  if (input.uri !== undefined && (typeof input.uri !== "string" || input.uri.length < 1 || input.uri.length > 2048 || /[\\0\\r\\n]/.test(input.uri))) throw new Error("checkpoint_uri_invalid");
  if (input.sha256 !== undefined && (typeof input.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.sha256))) throw new Error("checkpoint_hash_invalid");
  if (input.bytes !== undefined && (!Number.isSafeInteger(input.bytes) || input.bytes < 1 || input.bytes > 1024 * 1024 * 1024 * 64)) throw new Error("checkpoint_size_invalid");
  const client = await pool.connect();
  const now = new Date();
  const checkpointId = randomUUID();
  try {
    await client.query("BEGIN");
    const workerResult = await client.query(
      `SELECT id,status,token_hash,token_expires_at,token_revoked_at
         FROM worker_sessions WHERE id=$1 FOR UPDATE`,
      [input.workerSessionId],
    );
    const worker = workerResult.rows[0];
    if (!worker || !["registered", "active"].includes(worker.status) || !worker.token_hash || worker.token_revoked_at) throw new Error("worker_not_authorized");
    if (worker.token_expires_at && new Date(worker.token_expires_at).getTime() <= now.getTime()) throw new Error("worker_token_expired");
    const jobResult = await client.query(
      "SELECT id,status,worker_session_id FROM training_jobs WHERE id=$1 FOR UPDATE",
      [input.jobId],
    );
    const job = jobResult.rows[0];
    if (!job) throw new Error("job_not_found");
    if (job.worker_session_id !== input.workerSessionId) throw new Error("job_not_assigned_to_worker");
    if (!PG_JOB_TRANSITIONS[job.status]?.includes("checkpointing")) throw new Error("invalid_job_transition");
    const authorization = await client.query(
      `SELECT actions_json FROM job_authorizations
        WHERE job_id=$1 AND worker_session_id=$2 AND revoked_at IS NULL AND expires_at > $3
        ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [input.jobId, input.workerSessionId, now],
    );
    if (authorization.rowCount !== 1) throw new Error("job_authorization_missing_or_expired");
    const actions = Array.isArray(authorization.rows[0].actions_json)
      ? authorization.rows[0].actions_json : JSON.parse(authorization.rows[0].actions_json);
    if (!actions.includes("checkpoint")) throw new Error("action_not_authorized");
    await client.query(
      `INSERT INTO training_checkpoints
       (id,job_id,step,uri,sha256,bytes,verified,transferred,meta_json,created_at)
       VALUES($1,$2,$3,$4,$5,$6,false,false,$7::jsonb,$8)`,
      [checkpointId, input.jobId, input.step ?? null, input.uri ?? null, input.sha256 ?? null,
        input.bytes ?? null, input.meta === undefined ? null : JSON.stringify(input.meta), now],
    );
    const changed = await client.query(
      `UPDATE training_jobs SET status='checkpointing',last_checkpoint_id=$3,updated_at=$4
        WHERE id=$1 AND status=$2 AND worker_session_id=$5`,
      [input.jobId, job.status, checkpointId, now, input.workerSessionId],
    );
    if (changed.rowCount !== 1) throw new Error("job_checkpoint_conflict");
    await client.query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
       VALUES($1,$2,'gpu_bridge.checkpoint_recorded','training_checkpoint',$3,$4::jsonb,$5)`,
      [randomUUID(), actorUserId, checkpointId, JSON.stringify({ jobId: input.jobId, workerSessionId: input.workerSessionId }), now],
    );
    await client.query("COMMIT");
    return { id: checkpointId };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/** Creates a validated training experiment and its audit event atomically in PostgreSQL. */
export async function createPgExperiment(
  pool: PgPoolLike,
  actorUserId: string,
  input: { name: string; modelConfig: NativeModelConfig; notes?: string },
) {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 160) throw new Error("experiment_name_invalid");
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 4000)) throw new Error("experiment_notes_invalid");
  const issues = validateNativeModelConfig(input.modelConfig);
  if (issues.length) throw new Error(`invalid_model_config:${issues.join(",")}`);
  const client = await pool.connect();
  const id = randomUUID();
  const now = new Date();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO training_experiments
        (id, name, status, model_config_json, notes, created_by, created_at, updated_at)
       VALUES ($1,$2,'draft',$3::jsonb,$4,$5,$6,$6)`,
      [id, input.name.trim(), JSON.stringify(input.modelConfig), input.notes ?? null, actorUserId, now],
    );
    await client.query(
      `INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, created_at)
       VALUES ($1,$2,'gpu_bridge.experiment_created','training_experiment',$3,$4)`,
      [randomUUID(), actorUserId, id, now],
    );
    await client.query("COMMIT");
    return { id };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/** Queues a job from an existing experiment, preserving its validated model configuration. */
export async function createPgTrainingJob(pool: PgPoolLike, actorUserId: string, experimentId: string) {
  if (typeof experimentId !== "string" || !experimentId.trim()) throw new Error("experiment_id_invalid");
  const client = await pool.connect();
  const id = randomUUID();
  const now = new Date();
  try {
    await client.query("BEGIN");
    const experiment = await client.query(
      "SELECT id, model_config_json FROM training_experiments WHERE id=$1 FOR SHARE",
      [experimentId],
    );
    if (experiment.rowCount !== 1) throw new Error("experiment_not_found");
    await client.query(
      `INSERT INTO training_jobs
        (id, experiment_id, status, config_json, metrics_json, created_by, created_at, updated_at)
       VALUES ($1,$2,'queued',$3::jsonb,'{}'::jsonb,$4,$5,$5)`,
      [id, experimentId, (typeof experiment.rows[0].model_config_json === "string" ? experiment.rows[0].model_config_json : JSON.stringify(experiment.rows[0].model_config_json)), actorUserId, now],
    );
    await client.query(
      `INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, created_at)
       VALUES ($1,$2,'gpu_bridge.job_queued','training_job',$3,$4)`,
      [randomUUID(), actorUserId, id, now],
    );
    await client.query("COMMIT");
    return { id };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}
