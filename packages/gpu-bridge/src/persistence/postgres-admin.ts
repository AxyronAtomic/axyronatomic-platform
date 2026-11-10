import { randomUUID } from "node:crypto";
import type { NativeModelConfig } from "../types.ts";
import { validateNativeModelConfig } from "../experiments/config.ts";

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
  if (typeof input.provider !== "string" || !input.provider.trim() || input.provider.length > 64) throw new Error("worker_provider_invalid");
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


/** Updates administrative worker liveness only while its credential remains valid. */
export async function heartbeatPgWorker(pool: PgPoolLike, workerSessionId: string, metrics?: unknown) {
  const client = await pool.connect();
  const now = new Date();
  try {
    const updated = await client.query(
      `UPDATE worker_sessions
       SET status='active', readiness='connected', last_heartbeat_at=$2,
           last_metrics_json=CASE WHEN $3::jsonb IS NULL THEN last_metrics_json ELSE $3::jsonb END,
           updated_at=$2
       WHERE id=$1 AND token_hash IS NOT NULL AND token_revoked_at IS NULL
         AND (token_expires_at IS NULL OR token_expires_at > $2)
         AND status IN ('registered','active','stale','disconnected')`,
      [workerSessionId, now, metrics === undefined ? null : JSON.stringify(metrics)],
    );
    if (updated.rowCount !== 1) throw new Error("worker_not_authorized");
    return { ok: true };
  } finally {
    client.release();
  }
}


/** Creates a validated experiment and audit event in one PostgreSQL transaction. */
export async function createPgExperiment(
  pool: PgPoolLike,
  actorUserId: string,
  input: { name: string; modelConfig: NativeModelConfig; notes?: string },
) {
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 160) throw new Error("experiment_name_invalid");
  const issues = validateNativeModelConfig(input.modelConfig);
  if (issues.length) throw new Error(`invalid_model_config:${issues.join(",")}`);
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > 4000)) throw new Error("experiment_notes_invalid");
  const client = await pool.connect();
  const id = randomUUID();
  const now = new Date();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO training_experiments
       (id,name,status,model_config_json,notes,created_by,created_at,updated_at)
       VALUES ($1,$2,'draft',$3::jsonb,$4,$5,$6,$6)`,
      [id, input.name.trim(), JSON.stringify(input.modelConfig), input.notes ?? null, actorUserId, now],
    );
    await client.query(
      `INSERT INTO audit_log (id,actor_user_id,action,target_type,target_id,created_at)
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

/** Queues a job from the persisted experiment configuration, atomically with its audit event. */
export async function createPgTrainingJob(pool: PgPoolLike, actorUserId: string, experimentId: string) {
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
    const config = experiment.rows[0].model_config_json;
    await client.query(
      `INSERT INTO training_jobs
       (id,experiment_id,status,config_json,metrics_json,created_by,created_at,updated_at)
       VALUES ($1,$2,'queued',$3::jsonb,'{}'::jsonb,$4,$5,$5)`,
      [id, experimentId, JSON.stringify(config), actorUserId, now],
    );
    await client.query(
      `INSERT INTO audit_log (id,actor_user_id,action,target_type,target_id,created_at)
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
