import type { PgPool } from "@axyron/db";

export interface PgWorkerSession {
  id: string;
  status: string;
  readiness: string;
  tokenHash: string | null;
  tokenExpiresAt: Date | string | null;
  tokenRevokedAt: Date | string | null;
}

/** Read a worker session from the authoritative PostgreSQL runtime. */
export async function getPgWorkerSession(pool: PgPool, id: string): Promise<PgWorkerSession | null> {
  const result = await pool.query(
    'SELECT id, status, readiness, token_hash AS "tokenHash", token_expires_at AS "tokenExpiresAt", token_revoked_at AS "tokenRevokedAt" FROM worker_sessions WHERE id=$1',
    [id],
  );
  return (result.rows[0] as PgWorkerSession | undefined) ?? null;
}

/** Conditional heartbeat: revocation/expiry wins over concurrent worker activity. */
export async function heartbeatPgWorker(pool: PgPool, id: string, metrics?: unknown): Promise<void> {
  const now = new Date();
  const result = await pool.query(
    `UPDATE worker_sessions
       SET status='active', readiness='connected', last_heartbeat_at=$2,
           last_metrics_json=CASE WHEN $3::jsonb IS NULL THEN last_metrics_json ELSE $3::jsonb END, updated_at=$2
     WHERE id=$1 AND token_hash IS NOT NULL AND token_revoked_at IS NULL
       AND status IN ('registered','active','stale','disconnected')
       AND (token_expires_at IS NULL OR token_expires_at > $2)`,
    [id, now, metrics === undefined ? null : JSON.stringify(metrics)],
  );
  if (result.rowCount !== 1) throw new Error("worker_not_authorized");
}

/** Returns only a currently authorized, non-terminal job for this active worker. */
export async function pollPgAuthorizedJob(pool: PgPool, workerSessionId: string) {
  const now = new Date();
  const worker = await pool.query(
    `SELECT id FROM worker_sessions
      WHERE id=$1 AND status='active' AND token_hash IS NOT NULL
        AND token_revoked_at IS NULL AND (token_expires_at IS NULL OR token_expires_at > $2)`,
    [workerSessionId, now],
  );
  if (worker.rowCount !== 1) throw new Error("worker_not_authorized");

  const result = await pool.query(
    `SELECT a.id AS authorization_id, j.id, j.status, j.config_json, j.metrics_json, j.experiment_id
       FROM job_authorizations a
       JOIN training_jobs j ON j.id=a.job_id
      WHERE a.worker_session_id=$1 AND a.revoked_at IS NULL AND a.expires_at > $2
        AND (a.actions_json ? 'poll' OR a.actions_json ? 'report')
        AND (j.worker_session_id IS NULL OR j.worker_session_id=$1)
        AND j.status IN ('queued','assigned','running','checkpointing','recoverable','paused')
      ORDER BY a.created_at DESC, a.id
      LIMIT 1`,
    [workerSessionId, now],
  );
  const row = result.rows[0];
  if (!row) return null;
  const parseJson = (value: unknown, fallback: unknown) => {
    if (value == null) return fallback;
    if (typeof value === "string") return JSON.parse(value);
    return value;
  };
  return {
    authorizationId: row.authorization_id,
    job: {
      id: row.id,
      status: row.status,
      config: parseJson(row.config_json, {}),
      metrics: parseJson(row.metrics_json, {}),
      experimentId: row.experiment_id,
    },
  };
}
